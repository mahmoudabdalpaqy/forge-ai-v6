// P7 slice 10(b) mutation table, judged by tests/tool-runtime/*.test.js only. Run: node scripts/mutations/p7-slice10b.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const EG = path.join(ROOT, 'packages/tool-runtime/egress.js');
const GR = path.join(ROOT, 'packages/tool-runtime/guarded-run.js');
const orig = { [EG]: fs.readFileSync(EG, 'utf8'), [GR]: fs.readFileSync(GR, 'utf8') };
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
const TESTS = ['tests/tool-runtime/egress.test.js', 'tests/tool-runtime/manifest.test.js', 'tests/tool-runtime/derivation.test.js'];

const M = [
  ['local-only no longer denies', EG, "if (mode === 'local-only') {", 'if (false) {'],
  ['a tool with no egress record may fetch', EG, 'if (!needs) {', 'if (false) {'],
  ['a host outside the record is allowed', EG, 'if (!host || !hosts.includes(host)) {', 'if (false) {'],
  ['the log records the record host, not the one contacted', EG, 'const attempt = { toolId, host, mode,', "const attempt = { toolId, host: hosts[0] || host, mode,"],
  ['a denial is not logged', EG, "log.push({ ...attempt, decision: 'denied', reason: 'host-not-in-record' });", ''],
  ['hostOf stops normalising case', EG, 'return new globalThis.URL(String(raw)).hostname;', 'return String(raw).split("/")[2] || "";'],
  ['an unknown mode reads as online', EG, "? value : 'local-only';", "? value : 'online-only';"],
  ['a throwing store reads as online', EG, "  } catch {\n    return 'local-only';", "  } catch {\n    return 'online-only';"],
  ['an unrecorded tool is run', GR, 'if (!record) {', 'if (false) {'],
  ['the wrapped fetch is not installed on the registry', GR, "if (typeof tools.configure === 'function') tools.configure({ fetch: toolFetch });", ''],
  ['a swallowed refusal loses the egress code', GR, "const code = deniedHere() ? 'E_TOOL_EGRESS_DENIED' : (result.code || 'E_TOOL_FAILED');", "const code = result.code || 'E_TOOL_FAILED';"],
  ['a thrown failure is not classed as a tool failure', GR, "'E_TOOL_FAILED',\n          error", "'E_MODEL_FAILED',\n          error"],
];

const out = [];
for (const [name, file, find, replace] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, src.replace(find, replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 90000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
