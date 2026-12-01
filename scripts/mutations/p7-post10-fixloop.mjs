// P7 post-10, idea 2, slices 1 and 2: fix-loop mutation table, judged by the committed fix-loop and panel tests.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const LOOP = path.join(ROOT, 'packages/fixloop/loop.js');
const APPLY = path.join(ROOT, 'packages/fixloop/apply.js');
const DIGEST = path.join(ROOT, 'packages/fixloop/digest.js');
const COUNTER = path.join(ROOT, 'packages/fixloop/counter.js');
const PANEL = path.join(ROOT, 'packages/tool-runtime/panel.js');
const orig = {
  [LOOP]: fs.readFileSync(LOOP, 'utf8'), [APPLY]: fs.readFileSync(APPLY, 'utf8'), [DIGEST]: fs.readFileSync(DIGEST, 'utf8'),
  [COUNTER]: fs.readFileSync(COUNTER, 'utf8'), [PANEL]: fs.readFileSync(PANEL, 'utf8'),
};
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = ['tests/fixloop/loop.test.js', 'tests/fixloop/counter.test.js', 'tests/tool-runtime/panel.test.js'];

const M = [
  ['a clean exit code counts as a pass', LOOP, "  return STATES.includes(state) ? state : 'inconclusive';", "  return state === 'pass' || (result && result.exitCode === 0) ? 'pass' : (STATES.includes(state) ? state : 'inconclusive');"],
  ['an unmeasured check is treated as a failure to fix', LOOP, "    if (state !== 'fail') {", "    if (false) {"],
  ['a repeated failure is never noticed', LOOP, '    if (seen.has(digest)) {', '    if (false) {'],
  ['maxAttempts is not clamped', LOOP, '  const maxAttempts = clampInt(i.maxAttempts, 1, MAX_ATTEMPTS, MAX_ATTEMPTS);', '  const maxAttempts = Number(i.maxAttempts) || MAX_ATTEMPTS;'],
  ['the per-attempt time cap is not applied', LOOP, '    if (now() - t0 > attemptCap) return stop', '    if (false) return stop'],
  ['a slow pass is turned into a budget stop', LOOP, '    if (state === \'pass\') {', '    if (state === \'pass\' && now() - t0 <= attemptCap) {'],
  ['the attempt cap is not clamped to the total budget', LOOP, '  const attemptCap = Math.min(attemptMs, totalMs);', '  const attemptCap = attemptMs;'],
  ['an attempt is started that cannot fit the total budget', LOOP, '    if (totalMs - spent < attemptCap) return stop', '    if (false) return stop'],
  ['the repeated reason does not name the failure', LOOP, '      return stop(\'repeated\', `the same failure came back: ${unitIds(result)}`);', '      return stop(\'repeated\', \'the same failure came back\');'],
  ['a partial write on a refused patch is not recorded', LOOP, '      record({ digest, written: applied && Array.isArray(applied.written) ? applied.written : [] });', '      record({ digest });'],
  ['the trail write for a patch is removed', APPLY, '        note({ attempt, path, ok: true });\n', ''],
  ['the loop starts without a guarded write path', LOOP, '  if (!isGuardedApply(i.apply)) {', '  if (false) {'],
  ['a refused write is treated as applied', LOOP, "    if (!applied || applied.ok !== true) {", '    if (false) {'],
  ['an unavailable proposer is reported as an error', LOOP, "      return stop('refused', (proposal && (proposal.why || proposal.reason)) || NO_PROPOSER);", "      return stop('error', (proposal && (proposal.why || proposal.reason)) || NO_PROPOSER);"],
  ['an empty patch is applied as if it were a patch', APPLY, "      if (!files.length) return { ok: false, reason: 'the patch has no files' };", "      if (!files.length) return { ok: true, written: [] };"],
  ['the attempt number does not travel with the write', APPLY, 'const r = await runtime.run(toolId, { path, content }, { attempt });', 'const r = await runtime.run(toolId, { path, content });'],
  ['the counter is drawn from a literal instead of the table', COUNTER, "  return t(lang, 'fixloop.attempt', { n: attempts.length, max });", "  return `Attempt ${attempts.length} of ${max}`;"],
  ['the max in the counter is a literal three', COUNTER, '  const max = maxOf(result);', '  const max = 3;'],
  ['the budget stop is reported as a pass', COUNTER, "  budget: 'fixloop.stopped.budget',", "  budget: 'fixloop.stopped.pass',"],
  ['a landed write is not reported to the reader', COUNTER, '  if (wrote) lines.push(t(lang, \'fixloop.changes.kept\'));', '  if (false) lines.push(t(lang, \'fixloop.changes.kept\'));'],
  ['what is still failing is dropped from the lines', COUNTER, '    if (failing) lines.push(failing);', '    if (false) lines.push(failing);'],
  ['the no-model refusal loses its sentence', COUNTER, "    return reason === NO_PROPOSER ? t(lang, 'fixloop.refused.noModel') : reason || t(lang, 'fixloop.refused.noModel');", "    return reason || t(lang, 'fixloop.refused.noModel');"],
  ['the panel does not draw the fix-loop lines it was handed', PANEL, '  if (fixloop && Array.isArray(fixloop.lines) && fixloop.lines.length) {', '  if (false) {'],
  ['a long run of digits is folded into a hash', DIGEST, '/\\b(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\\b/gi', '/\\b[0-9a-f]{8,}\\b/gi'],
];

// A broken or failing test file makes every mutation look killed, so the table refuses to run unless the baseline passes.
try {
  execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 60000 });
} catch {
  console.error(`mutations: the baseline tests fail (${TESTS.join(', ')}); a mutation run on a red baseline proves nothing`);
  process.exit(2);
}

const out = [];
for (const [name, file, find, replace] of M) {
  const src = orig[file];
  if (!src.includes(find)) { out.push([name, 'STALE']); continue; }
  // replaceAll: a rule guarded in two places (the total cap is checked before an attempt and after a digest) is only really
  // mutated when both guards go.
  fs.writeFileSync(file, src.split(find).join(replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 30000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
