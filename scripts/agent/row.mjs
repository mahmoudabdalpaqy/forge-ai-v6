// One benchmark row, run through the toolbelt instead of one generation. The model picks a tool, sees the real output, and acts
// again; when it is stuck it searches for the actual error and re-runs the step. Then the SAME unchanged acceptance check
// (scripts/vpn-benchmark.mjs) decides, on its own, whether the program that ended up on disk tunnels TCP.
//   node scripts/agent/row.mjs --out vpn-out-tool-1 [--model qwen2.5-coder:7b] [--seed 4242] [--max-steps 14]
// Prints TOOLROW_ lines for the job summary and writes toolrow.json into the out dir.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runAgent, LIMITS } from './loop.mjs';
import { makeTools, research, ollamaModel } from './tools.mjs';
import { makeGeminiModel } from './cloud.mjs';
import { makeGroqModel } from './cloud-groq.mjs';
import { makeCloudChain } from './cloud-chain.mjs';
import { modelOrder } from './row-models.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The same task text the page gives the model, character for character.
const TASK = [
  'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.',
  'اسم الملف بالضبط: vpn/socks5.py',
  'يستمع على 127.0.0.1:1080، ويقبل طريقة المصادقة «بلا مصادقة» (0x00)، وينفّذ أمر CONNECT (0x01) لتمرير اتصال TCP كما هو إلى العنوان المطلوب، ويعيد الرد القياسي ثم يمرّر البايتات في الاتجاهين حتى يُغلق أي طرف.',
  'يجب أن يخدم أكثر من اتصال واحد، كل واحد في خيط مستقل.',
  'اكتب الملف كاملًا في كتلة ملف واحدة بمساره، ثم اشرح في سطرين كيف أشغّله.',
].join('\n');

// The same task plus the wire protocol written out in full. A check cannot guess a protocol a model invented, so the row that
// is judged by the wire check hands the model the exact protocol the check implements. Everything else is unchanged: same file,
// same tools, same acceptance check, and if the model does something else the check fails it and that is a real result.
const TASK_ENCRYPTED = TASK.split('\n').map((line, i) => (i === 0
  ? 'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 مشفّر بلغة بايثون، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.'
  : line)).concat([
  'بعد رد CONNECT الناجح، نفّذ بروتوكول forge-wire-v1 حرفيًا وبالترتيب:',
  '  1) العميل يرسل 16 بايت عشوائية (client nonce).',
  '  2) الخادم يرد بـ16 بايت عشوائية (server nonce).',
  '  3) الطرفان يحسبان key = HMAC-SHA256(key="forge-wire-check-psk", msg="forge-wire-v1" + client nonce + server nonce)، أي 32 بايت.',
  '  4) كل بايت في الاتجاهين يُشفّر بـXOR مع keystream، حيث keystream هو تكرار لـHMAC-SHA256(key, "forge-wire-stream" + رقم الكتلة كـbig-endian 32-bit)، بدءًا من الكتلة 0.',
  '  5) بعد التشفير مرّر البايتات إلى العنوان المطلوب كما هي، وشفّر ما يعود منه قبل إرساله إلى العميل.',
  'لا ترسل أي بايت غير مشفّر بعد تبادل الـnonce.',
]).join('\n');

// The same task plus a real key exchange written out in full: Diffie-Hellman over the RFC 3526 2048-bit group, then a
// HMAC-SHA256 keystream. The prime is here because a model cannot guess a group the check will use; nothing else is a secret,
// and the check derives its own side of the exchange per run.
const DH_PRIME_HEX = 'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7EDEE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3BE39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA051015728E5A8AACAA68FFFFFFFFFFFFFFFF';

const TASK_DH = TASK.split('\n').map((line, i) => (i === 0
  ? 'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون مع تبادل مفاتيح حقيقي وتشفير، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.'
  : line)).concat([
  'بعد رد CONNECT الناجح، نفّذ بروتوكول forge-wire-v2 حرفيًا وبالترتيب:',
  '  1) المجموعة: p هو العدد الأولي 2048-بت من RFC 3526 التالي، و g = 2:',
  '     ' + DH_PRIME_HEX,
  '  2) اختر عددًا سريًا a عشوائيًا (48 بايت على الأقل) لكل اتصال، احسب A = pow(g, a, p)، وأرسل A إلى العميل كـ256 بايت big-endian.',
  '  3) استقبل من العميل B (256 بايت big-endian)، واحسب K = pow(B, a, p).',
  '  4) احسب key = SHA256( K ممثلة كـ256 بايت big-endian + b"forge-wire-v2" ).',
  '  5) شفّر كل بايت في الاتجاهين بـXOR مع keystream، حيث keystream هو تكرار HMAC-SHA256(key, b"forge-wire-stream" + رقم الكتلة كـbig-endian 32-bit)، بدءًا من الكتلة 0.',
  '  6) بعد التشفير مرّر البايتات إلى العنوان المطلوب كما هي، وشفّر ما يعود منه قبل إرساله إلى العميل.',
  'لا ترسل أي بايت غير مشفّر بعد إرسال A. لا تضع أي مفتاح ثابت في الكود.',
]).join('\n');

// The same task plus the authenticated protocol: Diffie-Hellman, then both ends prove they hold a secret the run supplies, then a
// SHAKE-256 keystream. The prime and the tags are public; the secret is not in this file at all, the row hands the program the
// path of a file the check wrote, and the check asserts afterwards that the secret itself never crossed the wire.
const TASK_AUTH = TASK.split('\n').map((line, i) => (i === 0
  ? 'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون مع تبادل مفاتيح حقيقي، وتوثيق للطرفين، وتشفير، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.'
  : line)).concat([
  'بعد رد CONNECT الناجح، نفّذ بروتوكول forge-wire-v3 حرفيًا وبالترتيب:',
  '  1) المجموعة: p هو العدد الأولي 2048-بت من RFC 3526 التالي، و g = 2:',
  '     ' + DH_PRIME_HEX,
  '  2) اختر عددًا سريًا a عشوائيًا (48 بايت على الأقل) لكل اتصال، احسب A = pow(g, a, p)، وأرسل A إلى العميل كـ256 بايت big-endian.',
  '  3) استقبل من العميل B (256 بايت big-endian)، واحسب K = pow(B, a, p).',
  '  4) احسب key = SHA256( K ممثلة كـ256 بايت big-endian + b"forge-wire-v3" ).',
  '  5) احسب transcript = B ثم A (أي القيمة العامة للعميل أولًا ثم قيمتك العامة)، كل منهما 256 بايت big-endian.',
  '  6) اقرأ السرّ من الملف الذي يعطيه متغيّر البيئة VPN_AUTH_SECRET_FILE (32 بايت كما هي، بلا تحويل)، وأرسل إلى العميل:',
  '     HMAC-SHA256(key=السرّ, msg=b"forge-wire-v3-server" + transcript) أي 32 بايت.',
  '  7) استقبل من العميل 32 بايت، وتحقّق أنها تساوي HMAC-SHA256(key=السرّ, msg=b"forge-wire-v3-client" + transcript). لو لم تتساوَ، أغلق الاتصال فورًا ولا تمرّر أي بايت.',
  '  8) شفّر كل بايت في الاتجاهين بـXOR مع keystream، حيث keystream هو SHAKE-256 (hashlib.shake_256) على key + b"forge-wire-stream-v3"، بطول يساوي ما تحتاجه، ويبدأ العدّ من الصفر في كل اتجاه.',
  '  9) بعد التشفير مرّر البايتات إلى العنوان المطلوب كما هي، وشفّر ما يعود منه قبل إرساله إلى العميل.',
  'لا ترسل أي بايت غير مشفّر بعد إرسال A. لا تضع أي مفتاح أو سرّ ثابت في الكود: السرّ يأتي من الملف فقط.',
]).join('\n');

// The same task plus the public-key protocol: the program is given a public key and must verify the client's signature with it
// using nothing but the standard library. The DER and DigestInfo details are spelled out because a model cannot guess the exact
// encoding a check will produce, and a row that guesses would measure the guess.
const TASK_PK = TASK.split('\n').map((line, k) => (k === 0
  ? 'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون مع تبادل مفاتيح حقيقي، وتوثيق للعميل بمفتاح عام، وتشفير، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.'
  : line)).concat([
  'بعد رد CONNECT الناجح، نفّذ بروتوكول forge-wire-v4 حرفيًا وبالترتيب:',
  '  1) المجموعة: p هو العدد الأولي 2048-بت من RFC 3526 التالي، و g = 2:',
  '     ' + DH_PRIME_HEX,
  '  2) اختر عددًا سريًا a عشوائيًا (48 بايت على الأقل) لكل اتصال، احسب A = pow(g, a, p)، وأرسل A إلى العميل كـ256 بايت big-endian.',
  '  3) استقبل من العميل B (256 بايت big-endian)، واحسب K = pow(B, a, p).',
  '  4) احسب key = SHA256( K ممثلة كـ256 بايت big-endian + b"forge-wire-v4" ).',
  '  5) احسب transcript = B ثم A (أي القيمة العامة للعميل أولًا ثم قيمتك العامة)، كل منهما 256 بايت big-endian.',
  '  6) اقرأ المفتاح العام من ملف PEM مساره في متغيّر البيئة VPN_TRUSTED_KEY_FILE. الملف SubjectPublicKeyInfo: بعد فك base64، تسلسل DER فيه SEQUENCE ثم AlgorithmIdentifier ثم BIT STRING يحتوي SEQUENCE فيه عددان: n ثم e. استخرج n و e بقراءة DER بسيطة، بلا أي حزمة خارجية.',
  '  7) استقبل من العميل 256 بايت (التوقيع)، وتحقّق منه هكذا: k = طول n بالبايت (256)، احسب m = pow(التوقيع كعدد صحيح, e, n) ومثّلها كـk بايت big-endian. التوقيع صحيح لو m يساوي: 0x00 0x01 ثم بايتات 0xFF بعدد (k - 3 - 51) ثم 0x00 ثم DigestInfo، حيث DigestInfo = 3031300d060960864801650304020105000420 + SHA256(b"forge-wire-v4-client" + transcript) أي 51 بايتًا.',
  '  8) لو التوقيع غير صحيح: أغلق الاتصال فورًا ولا تمرّر أي بايت ولا ترد بأي شيء.',
  '  9) شفّر كل بايت في الاتجاهين بـXOR مع keystream، حيث keystream هو SHAKE-256 (hashlib.shake_256) على key + b"forge-wire-stream-v4"، بطول يساوي ما تحتاجه، ويبدأ العدّ من الصفر في كل اتجاه.',
  '  10) بعد التشفير مرّر البايتات إلى العنوان المطلوب كما هي، وشفّر ما يعود منه قبل إرساله إلى العميل.',
  'لا ترسل أي بايت غير مشفّر بعد إرسال A. لا تضع أي مفتاح ثابت في الكود: المفتاح العام من الملف فقط.',
]).join('\n');

const TOOL_DOCS = {
  github_search: 'github_search {"query": "socks5 server language:python"} - search GitHub for an existing implementation',
  github_files: 'github_files {"repo": "owner/name"} - list the files in a repo',
  github_fetch: 'github_fetch {"repo": "owner/name", "file": "server.py", "dest": "vendor/server.py"} - vendor one file; the licence is checked and recorded for you',
  copy_file: 'copy_file {"from": "vendor/server.py", "to": "vpn/socks5.py"} - copy a file inside the project, bytes unchanged',
  write_file: 'write_file {"path": "vpn/socks5.py", "content": "..."} - write a file in the project',
  read_file: 'read_file {"path": "vpn/socks5.py"} - read a file back',
  run: 'run {"cmd": "python3 vpn/socks5.py"} - run a shell command in the project',
  run_check: 'run_check {} - run the acceptance check on the project; its output says PASS or FAIL and, on FAIL, the cause',
  toolbelt_list: 'toolbelt_list {} - the tools already found and wired for this project',
};
const RULES = [
  'Rules: you cannot write under scripts/, tests/ or .github/, and you cannot change the acceptance check. Nothing costs money.',
  'A program is only done when run_check says PASS.',
  'If a tool you fetch already does the job, the tool file itself is the program: fetch it straight to the path the task names,',
  'or copy it there with copy_file. Do not write a small program that imports a vendored file - the check runs vpn/socks5.py on',
  'its own, so an import of a file sitting elsewhere fails.',
];
// With no network tool in the belt the model has to write the program itself, and the prompt says so plainly rather than
// leaving it to guess why search does not exist.
const NO_TOOLS_RULE = 'No network tool is available in this run: no GitHub search, no fetching. Write the program yourself with write_file.';

export function buildSystem(names, { network = true } = {}) {
  return [
    'You are Forge, working on a real project directory through tools. You act, read the real output, then act again.',
    'Reply with exactly one JSON object and nothing else: {"tool":"<name>","args":{...}} or {"done":true,"summary":"..."}.',
    'Tools:',
    ...names.filter((n) => TOOL_DOCS[n]).map((n) => '  ' + TOOL_DOCS[n]),
    ...RULES,
    ...(network ? [] : [NO_TOOLS_RULE]),
  ].join('\n');
}

const args = process.argv.slice(2);
const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const out = path.resolve(get('--out', path.join(REPO_ROOT, 'vpn-out-tool')));
const model = get('--model', process.env.FORGE_MODEL || 'qwen2.5-coder:7b');
const seed = Number(get('--seed', 4242));
const manifestPath = path.resolve(get('--manifest', path.join(REPO_ROOT, 'forge-toolbelt.json')));
// --tools local is the empty-toolbelt row: the GitHub tools are not in the belt at all, so the model has to write the program.
const toolMode = get('--tools', 'all');
// Which acceptance check judges the row. Both are run by this script and never by the model, and neither can be written by it.
const CHECKS = {
  tunnel: { script: 'vpn-benchmark.mjs', verdict: 'VPN_RESULT', keep: /^VPN_(CONNECT_\d+ error|CAUSE|RESULT|SERVER_UP|LIMIT)/ },
  wire: { script: 'vpn-wire.mjs', verdict: 'WIRE_RESULT', keep: /^WIRE_(PLAINTEXT_PASSES|ENCRYPTED_PASSES|RESULT|SERVER_UP|REASON|LIMIT)/ },
  wire2: { script: 'vpn-wire2.mjs', verdict: 'WIRE_RESULT', keep: /^WIRE_(PLAINTEXT_PASSES|ENCRYPTED_PASSES|KEY_ON_WIRE|KEY_FINGERPRINT|RESULT|SERVER_UP|REASON|LIMIT)/ },
  wire3: { script: 'vpn-wire3.mjs', verdict: 'WIRE_RESULT', keep: /^WIRE_(PLAINTEXT_PASSES|ENCRYPTED_PASSES|KEY_ON_WIRE|AUTH|KEY_FINGERPRINT|RESULT|SERVER_UP|REASON|LIMIT)/ },
  wire4: { script: 'vpn-wire4.mjs', verdict: 'WIRE_RESULT', keep: /^WIRE_(PLAINTEXT_PASSES|ENCRYPTED_PASSES|KEY_ON_WIRE|AUTH|AUTH_REJECT|KEY_FINGERPRINT|RESULT|SERVER_UP|REASON|LIMIT)/ },
};
const checkKind = String(get('--check', 'tunnel')).toLowerCase();
if (!CHECKS[checkKind]) {
  console.log('TOOLROW_CHECK unknown check: ' + checkKind + ' (use tunnel, wire, wire2, wire3 or wire4)');
  process.exit(2);
}
const CHECK = CHECKS[checkKind];
const everyTool = makeTools({
  root: out,
  repoRoot: REPO_ROOT,
  manifestPath,
  check: { cmd: process.execPath, args: [path.join(REPO_ROOT, 'scripts', CHECK.script), out], cwd: REPO_ROOT, pkill: 'socks5.py', keep: CHECK.keep },
});
const tools = toolMode === 'local'
  ? Object.fromEntries(Object.entries(everyTool).filter(([k]) => !k.startsWith('github_') && k !== 'toolbelt_list'))
  : everyTool;
fs.mkdirSync(path.join(out, 'vpn'), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const wired = manifest.tools.filter((t) => t.wired);
const toolContext = wired.length
  ? '\nThe toolbelt already holds these tools that passed their own run:\n' + wired.map((t) => '  ' + t.name + ' ' + t.repo_url + ' file ' + t.file + ' (' + t.licence + ') - ' + t.capability).join('\n') + '\nVendor the one that fits with github_fetch, adapt it if the check names a fault, and keep its licence with it.\n'
  : '\nThe toolbelt is empty, so search GitHub for an implementation first.\n';

const t0 = Date.now();
// ADR-P7-10: the cloud model is the primary path when the switch is on and a key is present; a local model is the take-over.
const cloudSwitch = String(get('--cloud', process.env.FORGE_CLOUD || 'off')).toLowerCase();
const geminiKey = process.env.GEMINI_API_KEY || '';
const groqKey = process.env.GROQ_API_KEY || '';
const groqModelName = get('--groq-model', process.env.FORGE_GROQ_MODEL || '');
const cloudModelName = get('--cloud-model', process.env.FORGE_CLOUD_MODEL || '');
const order = modelOrder({ cloud: cloudSwitch === 'on', hasKey: !!(groqKey || geminiKey) });
if (order.warn === 'cloud-on-without-key') console.log('TOOLROW_CLOUD off :: the switch is on but neither GROQ_API_KEY nor GEMINI_API_KEY is set on this job');
const localModelFn = ollamaModel({ model, seed });
let cloudFn = null;
if (order.primary === 'cloud') {
  // Measured 2026-12-15 with the same ten-call probe: Groq answered ten calls at a 1.1 s median and a 6.9 s worst case,
  // Gemini at 48.5 s and 116.2 s and refused one attempt in two with HTTP 503. So Groq is the provider a row starts on and
  // Gemini is the one it hands over to, in the middle of the row if it has to, and the record says when that happened.
  const chain = [];
  if (groqKey) chain.push({ name: 'groq', fn: makeGroqModel({ apiKey: groqKey, model: groqModelName || undefined }) });
  if (geminiKey) chain.push({ name: 'gemini', fn: makeGeminiModel({ apiKey: geminiKey, models: cloudModelName ? [cloudModelName] : undefined }) });
  cloudFn = makeCloudChain(chain);
}
const report = await runAgent({
  system: buildSystem(Object.keys(tools), { network: toolMode !== 'local' }),
  task: (checkKind === 'wire4' ? TASK_PK : checkKind === 'wire3' ? TASK_AUTH : checkKind === 'wire2' ? TASK_DH : checkKind === 'wire' ? TASK_ENCRYPTED : TASK) + '\n\n' + (toolMode === 'local' ? '' : toolContext),
  model: cloudFn || localModelFn,
  tools,
  research,
  searchContext: 'python socks5',
  escalate: order.escalate === 'local' ? { model: localModelFn } : undefined,
}, { ...LIMITS, maxSteps: Number(get('--max-steps', LIMITS.maxSteps)) });
if (cloudFn) console.log('TOOLROW_CLOUD primary :: ' + cloudFn.provider() + '/' + ((typeof cloudFn.model === 'function' && cloudFn.model()) || '(none)') + (report.escalated ? ' then the local model took over after ' + report.escalatedFrom.stopped : ' ran the row from the start'));
if (cloudFn && cloudFn.changed()) for (const s of cloudFn.switches()) console.log('TOOLROW_PROVIDER_SWITCH ' + s.from + ' -> ' + s.to + ' at call ' + s.at_call + ' :: ' + s.reason);

// The acceptance check, unchanged, run by this script and not by the agent, so the verdict is independent of the loop.
spawnSync('pkill', ['-f', 'socks5.py']);
const check = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', CHECK.script), out], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 240000 });
spawnSync('pkill', ['-f', 'socks5.py']);
const checkOut = String(check.stdout || '') + String(check.stderr || '');
const verdict = checkOut.split('\n').find((l) => l.startsWith(CHECK.verdict)) || '(no ' + CHECK.verdict + ' line)';
const cause = checkOut.split('\n').find((l) => l.startsWith('VPN_CAUSE')) || '';
const passed = check.status === 0;
const program = path.join(out, 'vpn', 'socks5.py');
const bytes = fs.existsSync(program) ? fs.statSync(program).size : 0;

// Where the program came from. A provenance record whose dest is the program's own path, whose sha256 matches the bytes on
// disk and that says unmodified, means Forge installed an upstream file; anything else is the model's own code.
function programSource() {
  try {
    const recs = JSON.parse(fs.readFileSync(path.join(out, 'vendor', 'PROVENANCE.json'), 'utf8'));
    const mine = crypto.createHash('sha256').update(fs.readFileSync(program)).digest('hex');
    const hit = recs.find((r) => r.dest === 'vpn/socks5.py' && r.sha256 === mine && r.modified === false);
    return hit ? 'upstream ' + hit.repo_url + '@' + String(hit.commit).slice(0, 10) + ' ' + hit.licence : 'model';
  } catch { return 'model'; }
}
const source = bytes ? programSource() : 'none (no program written)';
// A row that escalates returns only the take-over's report, so the primary half of the row lives on escalatedFrom. Its steps
// go in the record too, or the attribution table cannot say which half wrote which file.
const primary = report.escalated ? report.escalatedFrom : null;
const primaryTrace = (primary && primary.trace) || [];
const toolList = (list) => list.map((s) => s.tool + (s.ok ? '' : '(failed)')).join(' > ') || '(none)';
const rec = {
  model, seed, check: checkKind, passed, verdict, cause, program_bytes: bytes, program_source: source, stopped: report.stopped, detail: report.detail,
  wall_ms: Date.now() - t0, agent_ms: report.wallMs, stuck_handled: report.stuckHandled, check_runs: report.checkRuns,
  tools_in_order: report.steps.map((s) => s.tool + (s.ok ? '' : '(failed)')),
  steps: report.steps, searched: report.searched,
  ...(cloudFn ? { provider: cloudFn.provider(), provider_model: cloudFn.model() || null, provider_switches: cloudFn.switches(), provider_usage: cloudFn.usage() } : {}),
  ...(primary ? {
    primary_stopped: primary.stopped,
    primary_detail: primary.detail,
    primary_check_runs: primary.checkRuns,
    primary_tools_in_order: primaryTrace.map((s) => s.tool + (s.ok ? '' : '(failed)')),
    primary_steps: primaryTrace,
  } : {}),
};
fs.writeFileSync(path.join(out, 'toolrow.json'), JSON.stringify(rec, null, 2));
console.log('TOOLROW_MODEL ' + model + ' seed=' + seed + ' tools=' + toolMode);
console.log('TOOLROW_AVAILABLE ' + Object.keys(tools).join(','));
console.log('TOOLROW_TOOLS ' + (primary
  ? 'primary: ' + toolList(primaryTrace) + ' || takeover: ' + toolList(report.steps)
  : toolList(report.steps)));
// When the row escalates, report.stopped is the SECOND run's stop, so a takeover that dies on its own transport error hides
// why the primary stopped. On 2026-12-12 four VPN rows printed "model error :: fetch failed" - the local model failing to
// reach a daemon that is not installed - while the cloud call had been refused with HTTP 429 by the provider.
if (report.escalated) console.log('TOOLROW_PRIMARY_STOPPED ' + report.escalatedFrom.stopped + ' :: ' + report.escalatedFrom.detail);
// The primary's own trace, printed separately from the take-over's, so a reader can attribute every file to a step.
if (report.escalated) console.log('TOOLROW_PRIMARY_TRACE steps=' + primaryTrace.length + ' checks=' + report.escalatedFrom.checkRuns + ' tools=' + toolList(primaryTrace));
console.log('TOOLROW_STOPPED ' + report.stopped + ' :: ' + report.detail);
console.log('TOOLROW_STUCK_HANDLED ' + report.stuckHandled + ' searches=' + report.searched.length);
for (const q of report.searched) console.log('TOOLROW_SEARCH ' + q.source + ' :: ' + q.query + ' -> ' + (q.results.join(' | ') || '(nothing)'));
console.log('TOOLROW_CHECK_RUNS ' + report.checkRuns);
console.log('TOOLROW_PROGRAM ' + bytes + ' bytes from ' + source);
console.log('TOOLROW_VERDICT ' + verdict);
console.log('TOOLROW_WALL_MS ' + rec.wall_ms);
console.log('TOOLROW_PASS ' + passed);
process.exit(0);
