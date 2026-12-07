// The gate must run on the reply that is actually written, not on an earlier draft of it.
// Run 47817828001 (qwen2.5-coder:3b) wrote vpn/socks5.py (4183B) and the log carried no gate line at all, so the page
// reported "the gate did not run (the model wrote no file)" next to a file that was in the project. The cause is order:
// app14 turns a plain fenced block whose path is only named in the words around it into a file:PATH block, and it runs
// outside app9's gate. The gate therefore parses a reply with no file block, returns silently, and the normalised file is
// written unchecked. These tests hold the fix: app9 loads after app14, so the gate sees the final text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createForgeRuntime } from '../helpers/fixtures.js';

const REPLY = [
  'إليك الخادم كاملًا.',
  '### vpn/socks5.py',
  '```python',
  'import socket',
  'def main():',
  '    pass',
  '```',
  'شغّله بالأمر: python vpn/socks5.py',
].join('\n');

function page() {
  const rt = createForgeRuntime();
  // The model answer is injected at the one place every wrapper funnels through: the provider stream.
  rt.run(`stream = async function (e, msgs, on) { on(${JSON.stringify(REPLY)}); }`);
  // The behaviour probe is a separate question (it needs a helper); off, so the gate reports what it did itself.
  rt.run(`try { if (window.ForgeToolRuntime) window.ForgeToolRuntime.behaviourCheck = undefined; } catch (e) {}`);
  rt.run("var Event = function (t) { return { type: t }; };");
  rt.run("var MODE = $('#mode'); if (MODE && typeof MODE.dispatchEvent !== 'function') MODE.dispatchEvent = function () {};");
  rt.run(`cfg.eps = [{ kind: 'ollama', url: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:3b', on: true, until: 0 }]; cfg.review = false; save();`);
  return rt;
}

test('the gate parses a reply whose file is only named in the words around it as no file at all', () => {
  const rt = page();
  try {
    assert.equal(rt.run(`parseFiles(${JSON.stringify(REPLY)}).length`), 0, 'the raw reply carries no file:PATH block');
    const normalised = rt.run('Forge.engine.normalizeReply(' + JSON.stringify(REPLY) + ').text');
    assert.ok(normalised.indexOf('```file:vpn/socks5.py') >= 0, 'the normaliser turns it into one: ' + normalised);
  } finally { rt.destroy(); }
});

test('a reply the normaliser saves as a file is written with a gate line, not written unchecked', async () => {
  const rt = page();
  try {
    await rt.run("(async () => { $('#mode').value = 'build'; $('#inp').value = 'write the socks5 server'; await send(); return true; })()");
    const written = rt.run('Object.keys(files)');
    assert.ok(written.includes('vpn/socks5.py'), 'the file is in the project, got: ' + JSON.stringify(written));
    const log = rt.run(`$('#log').innerText`);
    const gate = log.split('\n').filter((l) => /Gate/.test(l));
    assert.equal(gate.length, 1, 'exactly one gate line for the change that was written, got log: ' + JSON.stringify(log));
  } finally { rt.destroy(); }
});
