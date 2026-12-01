// P7 post-10, idea 4, slice 1: the mutation table for the approval preset, the rule engine and the spending marker.
// Every row is a rule this slice claims to defend; a row that no longer matches the source is STALE, not deleted, because a
// stale row means the code moved and the table is lying about what it defends. A red baseline makes every row look killed, so
// the table refuses to run on one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const PRESET = path.join(ROOT, 'packages/approvals/preset.js');
const MANIFEST = path.join(ROOT, 'packages/tool-runtime/manifest.js');
const GEN = path.join(ROOT, 'scripts/generate-tool-records.mjs');
const FILES = [PRESET, MANIFEST, GEN];
const orig = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = [
  'tests/approvals/preset.test.js',
  'tests/tool-runtime/manifest.test.js',
];

const M = [
  // ---- the money floor. Nothing below it may run for a call that spends.
  ['the spending marker is not read at all', PRESET, "  if (record.spends === true) return verdict('deny', 'spends', preset);", '  void record.spends;'],
  ['the paid-host net is not read', PRESET, "  if (callHosts.some((h) => PAID_HOSTS.includes(h))) return verdict('deny', 'spends-host', preset);", '  void callHosts;'],
  ['the paid-host net is unhooked from the model port\'s own provider list', PRESET, '  ...ONLINE_PROVIDER_HOSTS,\n', ''],
  ['the payment hosts are dropped from the net', PRESET, "  'api.stripe.com', 'checkout.stripe.com', 'api.paypal.com', 'www.paypal.com',\n", ''],
  ['a spending record is denied for some other reason, so the floor reads as a coincidence', PRESET, "  if (record.spends === true) return verdict('deny', 'spends', preset);", "  if (record.spends === true) return verdict('deny', 'switched-off', preset);"],

  // ---- what the record itself bounds, under every preset.
  ['a host the record does not name is allowed', PRESET, '  if (unnamed.length) return verdict(\'deny\', \'host-not-in-record\', preset);', '  void unnamed;'],
  ['the record\'s own host list is ignored and the call judged by itself', PRESET, '  const named = recordHosts(record);', '  const named = callHosts;'],
  ['a switched-off tool still runs', PRESET, "  if (record.enabled === false || call.enabled === false) return verdict('deny', 'switched-off', preset);", '  void record.enabled;'],
  ['an unrecorded tool is allowed', PRESET, "  if (!record) return verdict('deny', 'no-record', preset);", "  if (!record) return verdict('allow', 'no-record', preset);"],
  ['a plain local read asks under every preset', PRESET, "  if (localRead) return verdict('allow', 'read-local', preset);", "  if (localRead) return verdict('ask', 'read-local', preset);"],
  ['an app read of a path outside the project runs on its own', PRESET, "  const localRead = risk === 'read' && !egressNeeds && callHosts.length === 0 && (rawPath === undefined || !!(resolved && resolved.ok));", "  const localRead = risk === 'read' && !egressNeeds && callHosts.length === 0;"],
  ['a read that names a path is not judged by it', PRESET, '  if (rawPath !== undefined) {', "  if (rawPath !== undefined && risk !== 'read') {"],
  ['an unknown preset name runs as full-auto', PRESET, '  const preset = PRESETS.includes(i.preset) ? i.preset : DEFAULT_PRESET;', "  const preset = PRESETS.includes(i.preset) ? i.preset : 'full-auto';"],

  // ---- the presets themselves: safe-auto may only turn asks into allows inside the project, and never a deny.
  ['safe-auto turns a command into an allow', PRESET, "    if (risk === 'run') return verdict('ask', 'run', preset);", "    if (risk === 'run') return verdict('allow', 'run', preset);"],
  ['safe-auto allows a write outside the project', PRESET, "      if (resolved && !resolved.ok) return verdict('ask', 'outside-project', preset);", '      void resolved;'],
  ['safe-auto allows anything that leaves the machine', PRESET, '  const leavesMachine = egressNeeds || callHosts.length > 0;', '  const leavesMachine = false;'],
  ['safe-auto allows a write that names no path', PRESET, "      if (resolved && resolved.ok) return verdict('allow', 'project-write', preset);", "      return verdict('allow', 'project-write', preset);"],
  ['ask-all allows a write it should ask about', PRESET, "  if (preset === 'ask-all') return verdict('ask', 'ask-all', preset);", "  if (preset === 'ask-all') return verdict('allow', 'ask-all', preset);"],

  // ---- the path boundary: resolved, or refused.
  ['an unresolvable path is allowed instead of refused', PRESET, "    if (!resolved.ok && resolved.why === 'unresolvable') return verdict('deny', 'unresolvable', preset);", '    void resolved;'],
  ['the resolver skips .. normalisation', PRESET, "      if (!parts.length) return Object.freeze({ ok: false, why: 'outside' });\n      parts.pop();\n      continue;", "      parts.push('..');\n      continue;"],
  ['an absolute path is read as project-relative', PRESET, "  if (slashed.startsWith('/')) return Object.freeze({ ok: false, why: 'outside' });", '  void slashed;'],
  ['a drive letter is read as project-relative', PRESET, "  if (/^[A-Za-z]:/.test(slashed) || slashed.startsWith('//')) return Object.freeze({ ok: false, why: 'outside' });", "  if (slashed.startsWith('//')) return Object.freeze({ ok: false, why: 'outside' });"],
  ['a control character is treated as part of the path', PRESET, "  if (/[\\u0000-\\u001f\\u007f]/.test(text)) return Object.freeze({ ok: false, why: 'unresolvable' });", '  void text;'],
  ['an empty path resolves to the project root', PRESET, "  if (!parts.length) return Object.freeze({ ok: false, why: 'unresolvable' });", "  if (!parts.length) return Object.freeze({ ok: true, path: '.' });"],

  // ---- the desktop helper: a preset never authorises it.
  ['a helper read inside the project asks even when the preset says otherwise', PRESET, "    if (inside && risk === 'read') return verdict('allow', 'helper-read', preset);", "    if (false) return verdict('allow', 'helper-read', preset);"],
  ['ask-all lets a helper call run on its own', PRESET, "    if (preset === 'ask-all') return verdict('ask', 'helper-asks', preset);", "    if (preset === 'ask-all') return verdict('allow', 'helper-asks', preset);"],
  ['a helper read outside the project is allowed under safe-auto too', PRESET, "    if (preset === 'full-auto') return verdict('allow', 'helper-full-auto', preset);", "    return verdict('allow', 'helper-full-auto', preset);"],
  ['safe-auto asks before a helper write inside the project, unlike the write the app makes itself', PRESET, "    if (inside && risk === 'write') return verdict('allow', 'project-write', preset);", "    if (false) return verdict('allow', 'project-write', preset);"],
  ['the helper path is never resolved, so inside and outside read the same', PRESET, '    const inside = !!(resolved && resolved.ok);', '    const inside = true;'],
  ['the helper real-path check is skipped', PRESET, '    if (call.realPath !== undefined) {', '    if (false) {'],
  ['the helper stops asking and runs on its own', PRESET, "    return verdict('ask', 'helper-asks', preset);", "    return verdict('allow', 'helper-asks', preset);"],
  ['an unresolvable helper path is asked about instead of refused', PRESET, "    if (!resolved.ok && resolved.why === 'unresolvable') return verdict('deny', 'unresolvable', preset);", '    void resolved;'],
  ['a helper symlink target outside the root is not judged', PRESET, '    if (call.realPath !== undefined) {', '    if (false) {'],

  // ---- the trail and the setter.
  ['the trail is not written for an auto-allow', PRESET, "      if (answer.decision === 'allow') {", '      if (false) {'],
  ['an ask is written to the trail as if it had been allowed', PRESET, "      if (answer.decision === 'allow') {", "      if (answer.decision !== 'deny') {"],
  ['the setter goes back to comparing a string, so any caller can forge it', PRESET, "      if (!authority || token !== authority) return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'only the settings surface may change the preset, and only through the capability it was given' });", "      if (token !== 'settings') return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'x' });"],
  ['the setter accepts any object, so a look-alike capability works', PRESET, "      if (!authority || token !== authority) return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'only the settings surface may change the preset, and only through the capability it was given' });", '      if (!authority || token === undefined) return Object.freeze({ ok: false, code: "E_PRESET_SOURCE", reason: "x" });'],
  ['the capability is exposed on the engine itself', PRESET, '    preset: () => preset,', '    authority,\n    preset: () => preset,'],
  ['a host list that is not a list reads as an empty one', PRESET, "  if (!callHosts) return verdict('deny', 'bad-hosts', preset);", "  if (!callHosts) return verdict('allow', 'read-local', preset);"],
  ['hosts are compared without normalisation', PRESET, "  if (h.endsWith('.')) h = h.slice(0, -1);\n  return h;", '  return String(raw).trim().toLowerCase();'],
  ['the engine reads the wall clock when no clock is injected', PRESET, "  const now = typeof i.now === 'function' ? i.now : () => 0;", "  const now = typeof i.now === 'function' ? i.now : () => Date.now();"],
  ['an unknown preset name is accepted by the setter', PRESET, "      if (!PRESETS.includes(next)) return Object.freeze({ ok: false, code: 'E_PRESET_UNKNOWN', reason: `${JSON.stringify(next)} is not a preset; the vocabulary is ${PRESETS.join(', ')}` });", '      void next;'],
  ['a refused change still changes the preset', PRESET, "      if (!authority || token !== authority) return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'only the settings surface may change the preset, and only through the capability it was given' });", "      preset = next;\nif (!authority || token !== authority) return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'only the settings surface may change the preset, and only through the capability it was given' });"],
  ['the change is not journaled', PRESET, '      journal.push(Object.freeze({ at: now(), from, to: next }));', '      void from;'],

  // ---- the spending marker's own travel: definition -> record -> table -> manifest.
  ['spends is dropped from recordFromDefinition', MANIFEST, '    spends: d.spends === true,', '    spends: false,'],
  ['a manifest may clear a built-in\'s spending marker', MANIFEST, '      if (builtin.spends === true && record.spends !== true) {', '      if (false) {'],
  ['an imported record loses the spending marker its manifest raised', MANIFEST, "      : Object.freeze({ ...record, spends: record.spends === true, origin: 'imported', provenance: 'manifest import' })", "      : Object.freeze({ ...record, spends: false, origin: 'imported', provenance: 'manifest import' })"],
  ['a narrowed built-in record loses its spending marker on the way out', MANIFEST, "      ? Object.freeze({ ...record, spends: record.spends === true, origin: 'builtin', provenance: builtin.provenance || 'core/forge-tools.js registration' })", "      ? Object.freeze({ ...record, spends: false, origin: 'builtin', provenance: builtin.provenance || 'core/forge-tools.js registration' })"],
  ['the spends field accepts any value', MANIFEST, "  if (r.spends !== undefined && typeof r.spends !== 'boolean') {", '  if (false) {'],
  ['the table is written without the marker, so no record carries it', GEN, '  return renderTable(buildRecords());', '  return renderTable(buildRecords().map(({ spends, ...r }) => r));'],
];

// A red baseline makes every mutation look killed; the table refuses to run on one.
try {
  execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 90000 });
} catch {
  console.error(`mutations: the baseline tests fail (${TESTS.join(', ')}); a mutation run on a red baseline proves nothing`);
  process.exit(2);
}

const out = [];
for (const [name, file, find, replace] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, src.split(find).join(replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 60000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
