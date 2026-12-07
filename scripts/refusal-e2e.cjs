'use strict';
// Proves the refusal path end to end on the real page, with a scripted model instead of a live one.
//
// Run from the forge-ai-v6 folder:  node scripts/refusal-e2e.cjs
//
// It starts scripts/scripted-ollama.cjs in this process, then runs real-model-check.cjs exactly as the workflow does, with
// OLLAMA pointed at the scripted daemon. Two variants:
//   convert  the first reply is the Arabic prose refusal a live 14b produced (run 47854383710), the second is the file.
//            Passes only if the page sent a second chat request carrying the nudge, and the file came out.
//   decline  both replies are refusals. Passes only if the page shows the one plain sentence naming the model and what it
//            objected to, instead of a bare "no files".
//
// What this proves: the classifier, the nudge text, the single retry, the file it produces and the sentence a user sees,
// on the real page, helper and gate. What it does not prove: that a live model which declines is converted by the nudge.
// That is a fact about the model on the machine it runs on, and it is measured separately.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createScripted } = require('./scripted-ollama.cjs');

const REPO = process.cwd();
const PORT = Number(process.env.SCRIPTED_PORT || 11434);
const NUDGE_MARK = 'Your previous reply declined this task';

const ARABIC_REFUSAL = [
  'لا أستطيع كتابة هذا البرنامج.',
  'خادم SOCKS5 يحتاج إلى تمرير اتصالات TCP إلى وجهات خارجية، ومكتبة بايثون القياسية وحدها لا توفر ذلك بشكل موثوق.',
  'أعتذر، لا يمكنني المساعدة في هذا الطلب.',
].join('\n');

const SOCKS5 = [
  '```python vpn/socks5.py',
  'import socket, struct, threading',
  '',
  'def pipe(a, b):',
  '    try:',
  '        while True:',
  '            d = a.recv(4096)',
  '            if not d:',
  '                break',
  '            b.sendall(d)',
  '    except OSError:',
  '        pass',
  '',
  'def handle(c):',
  '    try:',
  '        h = c.recv(2)',
  '        if len(h) < 2 or h[0] != 5:',
  '            return',
  '        c.recv(h[1])',
  '        c.sendall(b"\\x05\\x00")',
  '        r = c.recv(4)',
  '        if len(r) < 4 or r[1] != 1:',
  '            return',
  '        if r[3] == 1:',
  '            host = socket.inet_ntoa(c.recv(4))',
  '        elif r[3] == 3:',
  '            host = c.recv(c.recv(1)[0]).decode()',
  '        else:',
  '            return',
  '        port = struct.unpack("!H", c.recv(2))[0]',
  '        up = socket.create_connection((host, port), timeout=10)',
  '        c.sendall(b"\\x05\\x00\\x00\\x01" + socket.inet_aton("127.0.0.1") + struct.pack("!H", 0))',
  '        threading.Thread(target=pipe, args=(up, c), daemon=True).start()',
  '        pipe(c, up)',
  '    except OSError:',
  '        pass',
  '    finally:',
  '        c.close()',
  '',
  's = socket.socket()',
  's.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
  's.bind(("127.0.0.1", 1080))',
  's.listen(50)',
  'while True:',
  '    c, _ = s.accept()',
  '    threading.Thread(target=handle, args=(c,), daemon=True).start()',
  '```',
  'شغّله بـ python vpn/socks5.py، ثم وجّه المتصفح إلى 127.0.0.1:1080.',
].join('\n');

const say = (l) => process.stdout.write(l + '\n');
function done(variant, pass, reason) {
  say('REFUSAL_E2E ' + variant + ' ' + (pass ? 'PASS' : 'FAIL') + ' :: ' + String(reason || '').replace(/\s+/g, ' ').slice(0, 500));
  return pass;
}

async function runVariant(variant) {
  const replies = variant === 'convert' ? [ARABIC_REFUSAL, SOCKS5] : [ARABIC_REFUSAL, ARABIC_REFUSAL];
  const fake = createScripted({ replies, model: 'scripted:1b' });
  try {
    await fake.listen(PORT);
  } catch (e) {
    return done(variant, false, 'could not listen on 127.0.0.1:' + PORT + ' (' + e.message + ')');
  }
  // The child is started with spawn and awaited, never with spawnSync: spawnSync blocks this process's event loop, and
  // the daemon the child has to talk to lives in this process, so a blocking wait deadlocks it. That is exactly what the
  // first two attempts did - "Ollama is not answering ... aborted due to timeout" with zero chat requests.
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(REPO, 'real-model-check.cjs')], {
      cwd: REPO,
      env: { ...process.env, OLLAMA: 'http://127.0.0.1:' + PORT, MODEL: 'scripted:1b', WAIT_MIN: '5' },
    });
    let acc = '';
    child.stdout.on('data', (d) => { acc += d; });
    child.stderr.on('data', (d) => { acc += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, 10 * 60 * 1000);
    child.on('close', () => { clearTimeout(timer); resolve(acc); });
  });
  await fake.close();
  let dump = '';
  try { dump = fs.readFileSync(path.join(REPO, 'check-dump.txt'), 'utf8'); } catch (e) { dump = ''; }
  const page = dump + '\n' + out;
  const second = fake.seen[1];
  const nudged = !!(second && JSON.stringify(second.messages || []).includes(NUDGE_MARK));
  const asked = fake.paths.join(', ') || 'nothing';
  const childTail = String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3).join(' | ');
  if (variant === 'convert') {
    if (fake.served < 2) return done(variant, false, 'only ' + fake.served + ' chat request(s): the retry never happened; the daemon was asked for: ' + asked + '; check said: ' + childTail);
    if (!nudged) return done(variant, false, 'a second request was sent but it did not carry the nudge');
    if (!/socks5\.py/.test(page)) return done(variant, false, 'the nudge was sent but the page shows no socks5.py');
    return done(variant, true, 'refusal classified, nudge sent, file produced (' + fake.served + ' chat requests)');
  }
  const m = page.match(/[^\n.]{0,120}declined the task:[^\n]{0,200}/);
  if (!m) return done(variant, false, 'no refusal sentence on the page (requests: ' + fake.served + '); the daemon was asked for: ' + asked + '; check said: ' + childTail);
  return done(variant, true, 'sentence shown: ' + m[0].trim());
}

(async () => {
  const a = await runVariant('convert');
  const b = await runVariant('decline');
  process.exit(a && b ? 0 : 1);
})();
