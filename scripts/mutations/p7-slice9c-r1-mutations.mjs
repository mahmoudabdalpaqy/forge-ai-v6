// P7 slice 9c r1 mutation table: judged by the COMMITTED tests only (tests/model/port-modes.test.js).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const ROOT = '/tmp/p7s9cr1';
const PORT = ROOT + '/core/forge-model-port.js';
const FALLBACK = ROOT + '/packages/model/fallback.js';
const TESTS = ['tests/model/port-modes.test.js'];
const origPort = fs.readFileSync(PORT, 'utf8');
const origFallback = fs.readFileSync(FALLBACK, 'utf8');
const restore = () => { fs.writeFileSync(PORT, origPort); fs.writeFileSync(FALLBACK, origFallback); };
process.on('exit', restore);

// [name, file, find, replace]
const M = [
  ['local-only builds the fallback anyway', 'port',
    "if (mode !== 'local-only' && typeof bundle.createFallback === 'function') {",
    "if (typeof bundle.createFallback === 'function') {"],
  ['local-only reads the key', 'port',
    "    var mode = 'local-only';",
    "    readSetting(KEY_NAME);\n    var mode = 'local-only';"],
  ['the key lands in status()', 'port',
    "state = { installed: true, reason: '', flag: FLAG, mode: mode, endpoints: gateway.endpoints.length, onlineCount: 0 };",
    "state = { installed: true, reason: '', flag: FLAG, mode: mode, endpoints: gateway.endpoints.length, onlineCount: 0, key: readSetting(KEY_NAME) };"],
  ['the key lands in the model:fallback payload', 'port',
    "Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model });",
    "Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model, key: readSetting(KEY_NAME) });"],
  ['onlineCount never moves', 'port',
    "          state.onlineCount += 1;",
    "          /* removed */"],
  ['the model:fallback event is never emitted', 'port',
    "        if (via && via.where === 'online') {",
    "        if (false) {"],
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
