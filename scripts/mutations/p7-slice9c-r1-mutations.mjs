// P7 slice 9c r1 mutation table: judged by the COMMITTED tests only (tests/model/port-modes.test.js).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const PORT = ROOT + '/core/forge-model-port.js';
const FALLBACK = ROOT + '/packages/model/fallback.js';
// The port's behaviour is covered across three files now; judging only port-modes made every survivor look like a gap.
const TESTS = ['tests/model/port-modes.test.js', 'tests/model/port-corpus.test.js', 'tests/model/port-ui.test.js'];
const origPort = fs.readFileSync(PORT, 'utf8');
const origFallback = fs.readFileSync(FALLBACK, 'utf8');
const restore = () => { fs.writeFileSync(PORT, origPort); fs.writeFileSync(FALLBACK, origFallback); };
process.on('exit', restore);
// A killed table must not leave the tree mutated: the same restore runs on the signals a timeout or a closed terminal sends.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { restore(); } catch {} process.exit(130); });

// [name, file, find, replace]
const M = [
  ['local-only builds the fallback anyway', 'port',
    "    if (mode !== 'local-only') {",
    "    if (true) {"],
  ['local-only reads the key', 'port',
    "    var mode = 'local-only';",
    "    readSetting(KEY_NAME);\n    var mode = 'local-only';"],
  ['the key lands in status()', 'port',
    "state = { installed: true, reason: downgrade, flag: FLAG, mode: mode, endpoints: gateway.endpoints.length, onlineCount: 0, onlineFailures: 0, noticeSent: false };",
    "state = { installed: true, reason: '', flag: FLAG, mode: mode, endpoints: gateway.endpoints.length, onlineCount: 0, key: readSetting(KEY_NAME) };"],
  ['the key lands in the model:fallback payload', 'port',
    "Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model });",
    "Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model, key: readSetting(KEY_NAME) });"],
  ['onlineCount never moves', 'port',
    "          state.onlineCount += 1;",
    "          /* removed */"],
  ['the model:fallback event is never emitted', 'port',
    "if (result && result.state === 'served' && via && via.where === 'online') {",
    "if (false) {"],
  ['an unknown mode means fallback-online (real readMode)', 'fallback',
    "  return MODES.includes(value) ? /** @type {any} */ (value) : 'local-only';",
    "  return MODES.includes(value) ? /** @type {any} */ (value) : 'fallback-online';"],
];

const out = [];
for (const [name, key, find, replace] of M) {
  const file = key === 'port' ? PORT : FALLBACK;
  const orig = key === 'port' ? origPort : origFallback;
  if (!orig.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, orig.replace(find, replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 60000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
