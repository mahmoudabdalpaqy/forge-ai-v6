// The gate must never skip silently. When a reply carries file blocks and the gate did not run, the page has to say
// so and name the reason: the benchmark runs showed replies that wrote vpn/socks5.py while the log carried no gate
// line at all, so a person could not tell a bad answer from a check that never happened.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SYS = 'You are Forge. '.repeat(8);

function loadApp9(reply) {
  const ctx = { console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync('core/forge-bus.js', 'utf8'), ctx);
  const store = new Map();
  ctx.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k), key: i => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  vm.runInNewContext(fs.readFileSync('core/forge-storage.js', 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync('core/forge-state.js', 'utf8'), ctx);
  ctx.files = { 'old.js': 'const a=1;' };
  ctx.SYS = SYS;
  ctx.UNSAFE_KEYS = new Set(['.env', 'secret.key']);
  ctx.sanitizeFilesMap = m => ({ ...m });
  ctx.parseFiles = () => [{ path: 'vpn/socks5.py', content: 'print(1)\n' }];
  ctx.LS = { getItem: () => 'on' };
  ctx.$ = () => ({ value: 'build' });
  ctx.log = [];
  ctx.add = (kind, text) => { ctx.log.push({ kind, text }); return { appendChild() {} }; };
  ctx.ask = async () => reply;
  vm.runInNewContext(fs.readFileSync('core/forge-ai-pipeline.js', 'utf8'), ctx);
  ctx.Forge.ai.pipeline.core('ask', ctx.ask);
  vm.runInNewContext(fs.readFileSync('app9.js', 'utf8'), ctx);
  return ctx;
}

const files = 'Here it is.\n```file:vpn/socks5.py\nprint(1)\n```\nRun it with python vpn/socks5.py';

test('gate: a stopped reply that carries files still gets one gate line naming why nothing was checked', async () => {
  const ctx = loadApp9({ ok: true, stopped: true, out: files });
  const r = await ctx.ask([{ role: 'system', content: SYS }, { role: 'user', content: 'write the socks5 server' }], {}, null);
  assert.ok(r && r.stopped, 'the reply is passed back unchanged');
  const gate = ctx.log.filter(x => /Gate/.test(x.text));
  assert.equal(gate.length, 1, 'exactly one gate line, got: ' + JSON.stringify(ctx.log));
  assert.ok(/not run/i.test(gate[0].text), 'the line says the gate did not run: ' + gate[0].text);
  assert.ok(/stopped/i.test(gate[0].text), 'the line names the reason: ' + gate[0].text);
});

test('gate: a reply with no file blocks adds no gate line (nothing to check)', async () => {
  const ctx = loadApp9({ ok: true, stopped: false, out: 'Just a sentence, no file blocks.' });
  ctx.parseFiles = () => [];
  await ctx.ask([{ role: 'system', content: SYS }, { role: 'user', content: 'hello' }], {}, null);
  assert.equal(ctx.log.filter(x => /Gate/.test(x.text)).length, 0, 'no gate line when there is nothing to gate');
});
test('gate: a file-carrying reply that is not the main chat turn still says the gate did not run', async () => {
  const ctx = loadApp9({ ok: true, stopped: false, out: files });
  await ctx.ask([{ role: 'system', content: 'some other prompt' }, { role: 'user', content: 'hi' }], {}, null);
  const gate = ctx.log.filter(x => /Gate/.test(x.text));
  assert.equal(gate.length, 1, 'one gate line, got: ' + JSON.stringify(ctx.log));
  assert.ok(/main chat turn/i.test(gate[0].text), 'the line names the reason: ' + gate[0].text);
});
