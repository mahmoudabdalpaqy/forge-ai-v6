// P7 slice 10(a) mutation table, judged by the committed tests only.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Derived from this file's own location: the table runs on a fresh extract with no absolute paths.
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const MANIFEST = ROOT + '/packages/tool-runtime/manifest.js';
const GEN = ROOT + '/packages/tool-runtime/records.generated.js';
const orig = { [MANIFEST]: fs.readFileSync(MANIFEST, 'utf8'), [GEN]: fs.readFileSync(GEN, 'utf8') };
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
// A killed table must not leave the tree mutated: the same restore runs on the signals a timeout or a closed terminal sends.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { restore(); } catch {} process.exit(130); });
const TESTS = ['tests/tool-runtime/manifest.test.js', 'tests/tool-runtime/derivation.test.js'];

const M = [
  ['a lowered risk is accepted', MANIFEST, 'if (recordRisk < builtinRisk) {', 'if (false) {'],
  ['a widened capability is accepted', MANIFEST, 'if (widened.length) {', 'if (false) {'],
  ['an added host is accepted', MANIFEST, 'if (extra.length) {', 'if (false) {'],
  ['a duplicate id is accepted', MANIFEST, "if (seen.has(id)) { refused.push(refusal('E_TOOL_ID_DUPLICATE'", "if (false) { refused.push(refusal('E_TOOL_ID_DUPLICATE'"],
  ['the description cap is dropped', MANIFEST, 'if (r.description.length > MAX_DESCRIPTION_CHARS) return refusal', 'if (false) return refusal'],
  ['an unknown capability is accepted', MANIFEST, 'if (!CAPABILITIES.includes(c)) return refusal', 'if (false) return refusal'],
  ['an unknown arg type is accepted', MANIFEST, "if (typeof args[k] !== 'string' || !/^(string|number|boolean|object|array)(\\[\\])?$/.test(args[k])) {", 'if (false) {'],
  ['an unknown risk is accepted', MANIFEST, 'if (!Object.prototype.hasOwnProperty.call(RISK_ORDER, text(r.risk))) return refusal', 'if (false) return refusal'],
  ['a malformed host is accepted', MANIFEST, "if (typeof h !== 'string' || !/^[a-z0-9.-]+$/.test(h)) return refusal", 'if (false) return refusal'],
  ['egress with no host is accepted', MANIFEST, 'if (egress.needs === true && (!Array.isArray(egress.hosts) || egress.hosts.length === 0)) {', 'if (false) {'],
  ['the tier no longer grants files and shell', MANIFEST, "if (text(d.tier) === 'desktop' || text(d.tier) === 'pc' || text(d.tier) === 'helper') capabilities.push('shell', 'files');", '/* dropped */'],
  ['hosts are no longer read from the tool source', MANIFEST, '  const hosts = hostsInSource(d.run);', '  const hosts = [];'],
  ['the check function no longer contributes hosts', MANIFEST, '  const extraHosts = hostsInSource(d.check).filter((h) => !hosts.includes(h));', '  const extraHosts = [];'],
  ['the generated table drifts from the registry', GEN, '"id": "cargo.build",', '"id": "cargo.buildx",'],
  ['hosts are read from any http literal again', MANIFEST, "const re = /['\"`]https?:\\/\\/([A-Za-z0-9.-]+)/g;", "const re = /https?:\\/\\/([A-Za-z0-9.-]+)/g;"],
  ['host extraction ignores the call boundary', MANIFEST, "for (const span of networkCallSpans(src)) {", "for (const span of [src]) {"],
  ['a new id may name any host', MANIFEST, "if (!builtin) {", "if (false) {"],
  ['needs:false with hosts is accepted', MANIFEST, "if (egress.needs === false && Array.isArray(egress.hosts) && egress.hosts.length > 0) {", "if (false) {"],
  ['getJson is no longer a network call', MANIFEST, "['fetch', 'getJson', 'getText']", "['fetch', 'getText']"],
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
for (const [n, s] of out) if (s !== 'killed') console.log(`  ${s}: ${n}`);
