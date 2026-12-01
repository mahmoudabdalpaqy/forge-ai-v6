// P7 slice 10(d) mutation table, judged by the committed tool-runtime tests.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const GR = path.join(ROOT, 'packages/tool-runtime/guarded-run.js');
const PW = path.join(ROOT, 'packages/tool-runtime/page-wiring.js');
const PANEL = path.join(ROOT, 'packages/tool-runtime/panel.js');
const orig = { [GR]: fs.readFileSync(GR, 'utf8'), [PW]: fs.readFileSync(PW, 'utf8'), [PANEL]: fs.readFileSync(PANEL, 'utf8') };
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
// A killed table (a CI timeout, a closed terminal) must not leave the tree mutated: the same restore runs on the signals.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = ['tests/tool-runtime/wiring.test.js', 'tests/tool-runtime/egress.test.js', 'tests/tool-runtime/panel.test.js'];

const M = [
  ['a reentrant call queues behind itself', GR, 'if (depth > 0) return runOnce(id, args, ctx);', ''],
  ['the chain has no timeout', GR, 'const raced = Promise.race([next.then((v) => ({ done: v })), expiry.then(() => ({ timedOut: true }))]);', 'const raced = next.then((v) => ({ done: v }));'],
  ['a timed-out run is reported as success', GR, "if (o && o.timedOut) {", "if (false) {"],
  ['refresh rebuilds the guard with a fresh trail', PW, "      guarded = createGuardedTools({ tools: base, records, mode, fetchImpl: i.fetchImpl, log: trail, timeoutMs: i.timeoutMs });", "      guarded = createGuardedTools({ tools: base, records, mode, fetchImpl: i.fetchImpl, log: [], timeoutMs: i.timeoutMs });"],
  ['the registry run is not rerouted', PW, '  tools.run = routedRun;', '  /* not rerouted */'],
  ['uninstall does not restore the original run', PW, '        if (tools.run === routedRun) tools.run = originalRun;\n', ''],
  ['a stuck guard lets new runs start', GR, "      if (stuck) {", "      if (false) {"],
  ['an empty attempt trail still draws its box', PANEL, 'if (attempts && attempts.length) {', 'if (attempts) {'],
  ['a dropped tool is not named, only its reason is shown', PANEL, "t(lang, reason, { id: String(d.id), max: plan.max })", "t(lang, reason, { max: plan.max })"],
  ['the baseline fetch is not captured at construction', GR, "const baselineFetch = configured ? (tools.configure({}) || {}).fetch : undefined;", 'const baselineFetch = undefined;'],
];

const out = [];
for (const [name, file, find, replace] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, src.replace(find, replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 25000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
