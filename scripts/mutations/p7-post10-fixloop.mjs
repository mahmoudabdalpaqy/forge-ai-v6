// P7 post-10, idea 2, slices 1, 2 and 3: fix-loop mutation table, judged by the committed fix-loop, panel and page tests.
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
const CHECK = path.join(ROOT, 'packages/fixloop/check-result.js');
const PROPOSE = path.join(ROOT, 'packages/fixloop/propose.js');
const PAGE = path.join(ROOT, 'packages/fixloop/page.js');
const TOOLS = path.join(ROOT, 'tools/web-tools.js');
const MOUNT = path.join(ROOT, 'core/forge-tools-ui.js');
const orig = {
  [LOOP]: fs.readFileSync(LOOP, 'utf8'), [APPLY]: fs.readFileSync(APPLY, 'utf8'), [DIGEST]: fs.readFileSync(DIGEST, 'utf8'),
  [COUNTER]: fs.readFileSync(COUNTER, 'utf8'), [PANEL]: fs.readFileSync(PANEL, 'utf8'),
  [CHECK]: fs.readFileSync(CHECK, 'utf8'), [PROPOSE]: fs.readFileSync(PROPOSE, 'utf8'), [PAGE]: fs.readFileSync(PAGE, 'utf8'),
  [TOOLS]: fs.readFileSync(TOOLS, 'utf8'), [MOUNT]: fs.readFileSync(MOUNT, 'utf8'),
};
const restore = () => { for (const [p, t] of Object.entries(orig)) fs.writeFileSync(p, t); };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });
const TESTS = [
  'tests/fixloop/loop.test.js', 'tests/fixloop/counter.test.js', 'tests/fixloop/check-result.test.js',
  'tests/fixloop/propose.test.js', 'tests/fixloop/page.test.js',
  'tests/tool-runtime/panel.test.js', 'tests/tool-runtime/project-write.test.js', 'tests/tool-runtime/fixloop-mount.test.js',
];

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
  ['the no-model refusal loses its sentence', COUNTER, "    if (reason === NO_PROPOSER || !reason) return t(lang, 'fixloop.refused.noModel');", "    if (!reason) return t(lang, 'fixloop.refused.noModel');"],
  ['the panel does not draw the fix-loop lines it was handed', PANEL, '  if (offerText || lines.length) {', '  if (offerText) {'],
  ['the app\'s null check is treated as a pass', CHECK, "    return { ...base, state: 'not-run', cause: 'no-command-detected', reason: 'the app cannot check this project' };", "    return { ...base, state: 'pass', reason: 'nothing to check' };"],
  ['an unexpected check shape is treated as a pass', CHECK, '  if (!Array.isArray(returned)) {', '  if (false) {'],
  ['a non-string entry becomes a failure line of its own', CHECK, "  const lines = returned.filter((x) => typeof x === 'string' && x.trim() !== '');", "  const lines = returned.filter((x) => (typeof x === 'string' ? x.trim() !== '' : true)).map((x) => (typeof x === 'string' ? x : 'unreadable'));"],
  ['an all-empty output is treated as a failure', CHECK, '    if (returned.length) {', '    if (false) {'],
  ['a file too large to send is sent anyway', PROPOSE, '      if (body.length > maxFileChars) {', '      if (false) {'],
  ['a project too large to send is sent anyway', PROPOSE, '      if (total + block.length > maxChars) {', '      if (false) {'],
  ['a no-model code keeps its own reason instead of the table sentence', PROPOSE, '      if (NO_MODEL_CODES.includes(code)) return refuse(NO_PROPOSER);', '      if (false) return refuse(NO_PROPOSER);'],
  ['an answer with no file block is treated as a patch', PROPOSE, "    if (!Array.isArray(files) || !files.length) return refuse('nothing usable came back: the answer had no file block');", '    if (false) return refuse(String(files));'],
  ['the snapshot is taken on every attempt', PAGE, '        if (!taken) {', '        if (true) {'],
  ['the offer appears with no failing check', PAGE, "      return lastCheck && lastCheck.state === 'fail' ? t(lang, 'fixloop.offer') : null;", "      return t(lang, 'fixloop.offer');"],
  ['a run starts with no failing check', PAGE, "      if (!lastCheck || lastCheck.state !== 'fail') {", '      if (false) {'],
  ['a plain applier is wrapped into a guarded one', PAGE, '  if (!isGuardedApply(i.apply)) throw new Error', '  if (false) throw new Error'],
  ['the panel draws no offer button', PANEL, '    if (offerText) {', '    if (false) {'],
  ['the app\'s check is not watched, so no offer ever appears', MOUNT, '    watchCheck();\n', ''],
  ['project.write accepts a prototype-family key', TOOLS, "    if (BAD_NAMES.indexOf(p) >= 0) return 'that is not a file name';", '    if (false) return null;'],
  ['a failed save leaves the changed entry in the map', TOOLS, '        if (had) m[a.path] = before; else delete m[a.path];', '        if (false) m[a.path] = before;'],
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
