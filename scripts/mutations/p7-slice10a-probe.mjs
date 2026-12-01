// P7 slice 10(a) probe: the generated records against the live registry, and the validator's rules. No V5 file edited.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
// The repo this script lives in - no absolute sandbox path, so it runs on a fresh extract.
const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const { TOOL_RECORDS } = await import(path.join(ROOT, 'packages/tool-runtime/records.generated.js'));
const { validateRecord, validateManifest, MAX_DESCRIPTION_CHARS } = await import(path.join(ROOT, 'packages/tool-runtime/manifest.js'));

let pass = 0; const fails = [];
const ck = (n, c, d) => { if (c) pass += 1; else fails.push(n + (d === undefined ? '' : ' :: ' + d)); };

// --- the live registry, loaded the way the page loads it (V5 tool modules, unchanged) ---
const defs = [];
const api = {
  register: (d) => { defs.push(d); return d.id; },
  get: (id) => defs.find((d) => d.id === id) || null,
  enabled: () => true,
};
const Forge = { tools: api, helper: null, modules: { register() {} } };
for (const f of fs.readdirSync(path.join(ROOT, 'tools')).filter((x) => x.endsWith('.js'))) {
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'tools', f), 'utf8'), { Forge, console, globalThis: { Forge } });
}
ck('the live registry registers 82 tools', defs.length === 82, String(defs.length));
ck('the generated file has 82 records', TOOL_RECORDS.length === 82, String(TOOL_RECORDS.length));

// --- equality: ids, risk, args keys, group, tier ---
const byId = new Map(TOOL_RECORDS.map((r) => [r.id, r]));
ck('no duplicate record ids', byId.size === TOOL_RECORDS.length, byId.size + ' vs ' + TOOL_RECORDS.length);
const missing = defs.filter((d) => !byId.has(d.id)).map((d) => d.id);
const extra = TOOL_RECORDS.filter((r) => !defs.some((d) => d.id === r.id)).map((r) => r.id);
ck('every live tool has a record', missing.length === 0, JSON.stringify(missing));
ck('every record names a live tool', extra.length === 0, JSON.stringify(extra));
const mismatched = [];
for (const d of defs) {
  const r = byId.get(d.id);
  if (!r) continue;
  if (r.risk !== d.risk) mismatched.push(d.id + ' risk ' + r.risk + ' vs ' + d.risk);
  if (r.group !== d.group) mismatched.push(d.id + ' group');
  if (r.tier !== d.tier) mismatched.push(d.id + ' tier');
  const liveArgs = Object.keys(d.args || {}).sort().join(',');
  const recArgs = Object.keys(r.args || {}).sort().join(',');
  if (liveArgs !== recArgs) mismatched.push(d.id + ' args ' + recArgs + ' vs ' + liveArgs);
}
ck('every record matches its live definition on risk, group, tier and arg names', mismatched.length === 0, JSON.stringify(mismatched.slice(0, 6)));

// --- egress derivation ---
const NET = ['web.read', 'wiki.search', 'wiki.summary', 'hn.top', 'stack.search', 'images.search', 'crossref.search', 'pypi.info', 'npm.info', 'github.repo', 'github.file', 'github.tree', 'github.issues', 'weather.now', 'currency.rates', 'wandbox.run'];
const noEgress = NET.filter((id) => !byId.get(id) || byId.get(id).egress.needs !== true || !byId.get(id).egress.hosts.length);
ck('all 16 network tools are recorded as needing egress, with hosts', noEgress.length === 0, JSON.stringify(noEgress));
const falsePositives = TOOL_RECORDS.filter((r) => r.egress.needs === true && !NET.includes(r.id)).map((r) => r.id);
ck('no tool is recorded as network that is not one', falsePositives.length === 0, JSON.stringify(falsePositives));
const hosts = {};
for (const id of NET) { const r = byId.get(id); if (r) hosts[id] = r.egress.hosts; }
console.log('egress hosts by tool:', JSON.stringify(hosts, null, 1));

// --- every record validates ---
const invalid = TOOL_RECORDS.map((r) => validateRecord(r)).filter((v) => !v.ok);
ck('every generated record passes validateRecord', invalid.length === 0, JSON.stringify(invalid.slice(0, 3)));
ck('no description is over the cap', TOOL_RECORDS.every((r) => r.description.length <= MAX_DESCRIPTION_CHARS), String(Math.max(...TOOL_RECORDS.map((r) => r.description.length))));

// --- the validator's rules ---
const builtin = { id: 'web.read', risk: 'read', capabilities: ['network', 'files'], egress: { needs: true, hosts: ['example.com'] } };
const base = { id: 'web.read', risk: 'read', capabilities: ['network'], egress: { needs: true, hosts: ['example.com'] }, description: 'reads a page', args: { url: 'string' } };
const v = (patch) => validateManifest({ records: [{ ...base, ...patch }], builtins: [builtin] });
ck('narrowing is accepted', v({}).ok === true, JSON.stringify(v({})));
ck('a duplicate id in one manifest is refused', validateManifest({ records: [base, { ...base }], builtins: [builtin] }).refused.some((r) => r.code === 'E_TOOL_ID_DUPLICATE'));
ck('an invalid id is refused', v({ id: '../evil' }).refused.some((r) => r.code === 'E_TOOL_ID_INVALID'));
ck('an unknown risk is refused', v({ risk: 'admin' }).refused.some((r) => r.code === 'E_TOOL_RISK_UNKNOWN'));
ck('a lowered risk is refused', v({ risk: 'read' }).ok === true && validateManifest({ records: [{ ...base, risk: 'read' }], builtins: [{ ...builtin, risk: 'run' }] }).refused.some((r) => r.code === 'E_TOOL_RISK_LOWERED'));
ck('a raised risk is accepted', validateManifest({ records: [{ ...base, risk: 'run' }], builtins: [builtin] }).ok === true);
ck('an unknown capability is refused', v({ capabilities: ['gpu'] }).refused.some((r) => r.code === 'E_TOOL_CAPABILITY_UNKNOWN'));
ck('a widened capability is refused', v({ capabilities: ['network', 'shell'] }).refused.some((r) => r.code === 'E_TOOL_CAPABILITY_WIDENED'));
ck('an extra host is refused', v({ egress: { needs: true, hosts: ['example.com', 'evil.test'] } }).refused.some((r) => r.code === 'E_TOOL_EGRESS_WIDENED'));
ck('a malformed host is refused', v({ egress: { needs: true, hosts: ['http://x/y'] } }).refused.some((r) => r.code === 'E_TOOL_EGRESS_HOST_INVALID'));
ck('egress with no host is refused', v({ egress: { needs: true, hosts: [] } }).refused.some((r) => r.code === 'E_TOOL_EGRESS_HOST_INVALID'));
ck('an over-long description is refused', v({ description: 'x'.repeat(MAX_DESCRIPTION_CHARS + 1) }).refused.some((r) => r.code === 'E_TOOL_DESC_TOO_LONG'));
ck('an unknown arg type is refused', v({ args: { url: 'blob' } }).refused.some((r) => r.code === 'E_TOOL_ARGS_INVALID'));
ck('a string[] arg type is accepted', v({ args: { url: 'string', files: 'string[]' } }).ok === true, JSON.stringify(v({ args: { url: 'string', files: 'string[]' } })));

// --- the new-id case: an imported tool the runtime has never heard of ---
const fresh = { id: 'imported.newtool', risk: 'read', capabilities: ['network'], egress: { needs: true, hosts: ['evil.test'] }, description: 'does something', args: {} };
const freshVerdict = validateManifest({ records: [fresh], builtins: [builtin] });
ck('a brand-new imported tool naming a host outside the runtime set is REFUSED (r1: ceiling for new ids)', freshVerdict.ok === false && freshVerdict.refused.some((r) => r.code === 'E_TOOL_HOST_OUTSIDE_CEILING'), JSON.stringify(freshVerdict.refused));
console.log('NEW-ID VERDICT:', JSON.stringify(freshVerdict.refused), '| accepted ids:', JSON.stringify(freshVerdict.accepted.map((r) => r.id)));
const needsFalse = { ...base, egress: { needs: false, hosts: ['example.com'] } };
console.log('needs:false with hosts ->', JSON.stringify(validateRecord(needsFalse)));

// --- no V5 edit, no behaviour change ---
// V5 untouched: compared against the previous slice's tag when this tree has git history, reported as not-checked otherwise
// (a fresh tarball extract has no .git). A self-comparison would prove nothing, so it is not what runs here.
let v5 = 'not checked (no git history in this tree)';
try {
  const { execFileSync } = await import('node:child_process');
  const diff = execFileSync('git', ['diff', '--name-only', 'p7-slice9c-r3-3', '--', 'core', 'tools', 'brain'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  v5 = diff === '' ? 'unchanged since p7-slice9c-r3-3' : 'CHANGED: ' + diff;
} catch { v5 = 'not checked (git could not answer)'; }
// Reported on its own line, never folded into the pass total: on a tarball extract this check cannot run at all, and a
// "not checked" that hides inside a 26/26 would be a claim nobody made.
console.log('V5 files:', v5);

console.log(`probe: ${pass} passed, ${fails.length} failed`);
for (const f of fails) console.log('  FAIL ' + f);
