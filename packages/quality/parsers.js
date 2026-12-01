// P6 slice 2 (ADR-P6-02): output parsers. Pure: text in, {counts, problems, findings} out. They never decide pass/fail
// (judgeCounts does) and never invent a count: anything they cannot read becomes a PROBLEM, which the runner turns into
// `inconclusive`. Each parser states which tool output it was proven against (fixtures in tests/quality/fixtures).
import { UNITS } from './index.js';

const mkCounts = (kind, total, passed, failed, skipped, todo = 0) => ({ total, passed, failed, skipped, todo, unit: UNITS[kind] });

// ---- node --test, TAP reporter (proven against node v22.23.5 real output) ----------------------------------------
// Counts EXECUTED tests from the TAP nesting. node prints the same `# tests 1 | # pass 1` summary for an empty test
// file and for a real one-test pass, so the summary is only used to cross-check (Q14), never to count.
// A test line is a LEAF unless it is directly preceded by deeper lines (node prints children before their parent).
// A leaf at depth 0 named like a source file is the FILE's own entry: ok = the file registered no test (counted as
// nothing), not ok = the file failed to load (counted as one failed unit).
// Review r1 B1: a path may contain spaces ("test files/a.test.js"). node prints a "# Subtest: <name>" header for EVERY test
// and every file entry alike (real output, fixtures node-space-dir-empty), so headers cannot tell them apart. What can:
//  - when the caller knows the test files (`opts.testFiles`, relative paths from the materialised tree), an entry is a file
//    entry iff its name is one of them, and a test titled "app.js" stays a test;
//  - otherwise a path-like name (spaces allowed) ending in a source extension is TREATED as a file entry. That direction is
//    the safe one: a real test with such a title is under-counted (inconclusive), never an empty file over-counted (false pass).
const FILE_ENTRY = /^[^\s/\\][^/\\]*(?:[/\\][^/\\]+)*\.(?:[cm]?[jt]s|[jt]sx)$/;
export function parseNodeTap(output, opts = {}) {
  // Review r1 carry (slice 3): a supplied list is only trusted if it matches the output. Both sides are normalised (separators, a
  // leading "./", and the spec cwd as a prefix); when the list matches NONE of the depth-0 entry names it is wrong or stale (a
  // different cwd, another runner layout), and the parser falls back to FILE_ENTRY and says so. Otherwise the original false
  // pass (an empty file counted as a test) would return through the list.
  const norm = (n) => { let x = String(n).replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''); const c = opts.cwd ? String(opts.cwd).replace(/\\/g, '/').replace(/\/+$/, '') + '/' : null; if (c && x.startsWith(c)) x = x.slice(c.length); return x; };
  const knownSet = Array.isArray(opts.testFiles) && opts.testFiles.length ? new Set(opts.testFiles.map(norm)) : null;
  let known = knownSet; let fellBack = false;
  // Residual (slice 3 review): with a list supplied, a missed entry with NO path separator is still counted as a test. The plan
  // cannot produce that (discoverTestFiles returns paths from the tree); only a caller error can.
  const unlisted = new Set();
  // A list that is partial must not turn a file entry into a passing test (slice 3 review B1): an entry missing from the list
  // that has a path separator and a source extension is still a file entry. A bare "app.js" has no separator and stays a test.
  const isFileEntry = (name) => {
    if (!known) return FILE_ENTRY.test(norm(name));
    if (known.has(norm(name))) return true;
    if (/[/\\]/.test(norm(name)) && FILE_ENTRY.test(norm(name))) { unlisted.add(name); return true; }
    return false;
  };
  const problems = [];
  const findings = [];
  const entries = [];
  let inYaml = false;
  let sawVersion = false;
  let plan = null;
  const summary = {};
  for (const raw of String(output).split(/\r?\n/)) {
    if (/^TAP version \d+/.test(raw)) { sawVersion = true; continue; }
    if (inYaml) { if (/^\s*\.\.\.\s*$/.test(raw)) inYaml = false; continue; }
    if (/^\s*---\s*$/.test(raw)) { inYaml = true; continue; }
    const sm = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)\s*$/.exec(raw);
    if (sm) { summary[sm[1]] = Number(sm[2]); continue; } // the LAST summary wins
    if (/^\s*#/.test(raw)) continue; // comments, including every line a test wrote to stdout (node prefixes them)
    const pm = /^1\.\.(\d+)\s*$/.exec(raw);
    if (pm) { plan = Number(pm[1]); continue; }
    const em = /^(\s*)(not )?ok (\d+) - (.*?)(?: # (SKIP|TODO)\b.*)?\s*$/i.exec(raw);
    if (em) entries.push({ depth: Math.floor(em[1].length / 4), ok: !em[2], name: em[4], directive: em[5] ? em[5].toUpperCase() : null });
  }
  if (knownSet && entries.some((e) => e.depth === 0) && !entries.some((e) => e.depth === 0 && knownSet.has(norm(e.name)))) { known = null; fellBack = true; }
  if (!sawVersion) problems.push('no "TAP version" header: output is not TAP (wrong reporter or truncated)');
  if (summary.tests === undefined) problems.push('no "# tests" summary line: the output was cut or is not complete (Q5)');
  let passed = 0; let failed = 0; let skipped = 0; let todo = 0; let leaves = 0;
  const emptyFiles = []; const loadErrors = [];
  entries.forEach((e, i) => {
    const isParent = i > 0 && entries[i - 1].depth > e.depth;
    if (isParent) return;
    leaves += 1;
    if (e.depth === 0 && isFileEntry(e.name) && !e.directive) {
      if (e.ok) { emptyFiles.push(e.name); return; }
      loadErrors.push(e.name); failed += 1; return;
    }
    if (e.directive === 'SKIP') skipped += 1;
    else if (e.directive === 'TODO') todo += 1;
    else if (e.ok) passed += 1;
    else failed += 1;
  });
  if (plan !== null && plan !== entries.filter((e) => e.depth === 0).length) problems.push(`TAP plan says ${plan} top-level entries but ${entries.filter((e) => e.depth === 0).length} were read (Q14)`);
  if (summary.tests !== undefined) {
    const expect = { tests: leaves, pass: passed + emptyFiles.length, fail: failed, skipped, todo };
    for (const [k, v] of Object.entries(expect)) if (summary[k] !== undefined && summary[k] !== v) problems.push(`parsed ${k}=${v} but the runner's summary says ${summary[k]} (Q14)`);
  }
  if (unlisted.size) findings.push({ kind: 'test-files-list-incomplete', message: `the supplied test file list did not include ${[...unlisted].join(', ')}; treated as file entries by their path shape` });
  if (fellBack && (emptyFiles.length || loadErrors.length)) findings.push({ kind: 'test-files-list-mismatch', message: 'the supplied test file list matched none of the top-level entries; fell back to the path-shape rule (a test titled like a file name is under-counted, never an empty file over-counted)' });
  for (const f of emptyFiles) findings.push({ kind: 'empty-test-file', message: `${f} registered no test (node reports it as one passing entry; counted as nothing)` });
  for (const f of loadErrors) findings.push({ kind: 'load-error', message: `${f} failed to load; counted as one failed unit` });
  const total = passed + failed + skipped + todo;
  return { counts: mkCounts('test', total, passed, failed, skipped, todo), problems, findings };
}

// ---- go test -json (proven against go1.26.6 real output) ----------------------------------------------------------
// Unit: every test event Go reports (a test function or a subtest). A package that fails with no failing test event
// (build error, panic outside a test, timeout) counts as one failed unit. A package with no test files counts nothing.
export function parseGoJson(output) {
  const problems = []; const findings = [];
  const final = new Map(); const pkgFail = new Map(); const pkgTestFailed = new Set();
  for (const line of String(output).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { problems.push(`non-JSON line in go test -json output: ${line.slice(0, 80)}`); continue; }
    if (!ev || typeof ev !== 'object') continue;
    if (ev.Action === 'build-fail') { pkgFail.set(`build:${ev.ImportPath}`, true); continue; }
    if (ev.Test && ['pass', 'fail', 'skip'].includes(ev.Action)) {
      final.set(`${ev.Package}\u0000${ev.Test}`, ev.Action);
      if (ev.Action === 'fail') pkgTestFailed.add(ev.Package);
    } else if (!ev.Test && ev.Action === 'fail' && ev.Package) pkgFail.set(`pkg:${ev.Package}`, ev.Package);
  }
  let passed = 0; let failed = 0; let skipped = 0;
  for (const a of final.values()) { if (a === 'pass') passed += 1; else if (a === 'fail') failed += 1; else skipped += 1; }
  for (const [k, v] of pkgFail) {
    if (k.startsWith('pkg:') && !pkgTestFailed.has(v)) { failed += 1; findings.push({ kind: 'package-failed', message: `package ${v} failed with no failing test (build error, panic or timeout)` }); }
  }
  if (final.size === 0 && failed === 0 && !problems.length && String(output).trim() === '') problems.push('empty output');
  return { counts: mkCounts('test', passed + failed + skipped, passed, failed, skipped), problems, findings };
}

// ---- python3 -m unittest (proven against Python 3.10.12 real output) -----------------------------------------------
export function parsePyUnittest(output) {
  const problems = []; const findings = [];
  const ran = [...String(output).matchAll(/^Ran (\d+) tests? in /gm)];
  if (!ran.length) return { counts: null, problems: ['no "Ran N tests" line: output cut or not unittest'], findings };
  const total = Number(ran[ran.length - 1][1]);
  const tail = String(output).slice(ran[ran.length - 1].index);
  const ok = /^OK(?: \((.*)\))?\s*$/m.exec(tail);
  const bad = /^FAILED \((.*)\)\s*$/m.exec(tail);
  const grab = (txt, key) => { const m = new RegExp(`${key}=(\\d+)`).exec(txt || ''); return m ? Number(m[1]) : 0; };
  if (!ok && !bad) problems.push('no OK / FAILED verdict line after "Ran N tests"');
  if (ok && bad) problems.push('both OK and FAILED verdict lines present');
  const detail = (ok && ok[1]) || (bad && bad[1]) || '';
  const failed = grab(detail, 'failures') + grab(detail, 'errors');
  const skipped = grab(detail, 'skipped');
  // setUpClass / setUpModule errors are reported OUTSIDE "Ran N" (real output: "Ran 0 tests" + "FAILED (errors=1)"): never fewer units than the failures and skips reported
  const units = Math.max(total, failed + skipped + grab(detail, 'unexpected successes'));
  const expectedFail = grab(detail, 'expected failures');
  const unexpected = grab(detail, 'unexpected successes');
  if (expectedFail || unexpected) findings.push({ kind: 'unittest-expected-failures', message: `expected failures=${expectedFail}, unexpected successes=${unexpected} (counted as passed / failed respectively)` });
  const failedAll = failed + unexpected;
  const passed = units - failedAll - skipped;
  if (units > total) findings.push({ kind: 'unittest-setup-errors', message: `${units - total} error(s) reported outside "Ran ${total}" (setUpClass or setUpModule), counted as failed units` });
  if (passed < 0) problems.push('counts do not add up');
  return { counts: mkCounts('test', units, Math.max(passed, 0), failedAll, skipped), problems, findings };
}

// ---- tsc (proven against TypeScript 5.x real output; version recorded in the fixtures) -----------------------------
// Unit: one tsconfig project. Failed when tsc reports `error TSnnnn` lines AND exits nonzero; any other combination is a
// disagreement the judge or this parser calls inconclusive.
export function parseTsc(output, exitCode) {
  const problems = []; const findings = [];
  const codes = [...String(output).matchAll(/error (TS\d+):/g)].map((m) => m[1]);
  const errors = codes.length;
  // Review r1 B3: configuration / command-line errors (TS5xxx options, TS6xxx CLI, TS18003 no inputs and its neighbours)
  // mean tsc checked NO code. They are not a code failure and not a pass: inconclusive, named. TS1xxx are real syntax errors
  // in the source (fixture tsc-syntax-error: TS1109) and stay failures.
  const config = codes.filter((c) => /^TS(?:5\d{3}|6\d{3}|180\d{2})$/.test(c));
  if (errors > 0 && config.length === errors) {
    return { counts: null, problems: [`tsc could not check any code: configuration error ${[...new Set(config)].join(', ')}`], findings: [{ kind: 'tsc-config-error', message: `configuration error ${[...new Set(config)].join(', ')}: nothing was type-checked` }] };
  }
  if (errors > 0) findings.push({ kind: 'tsc-errors', message: `${errors} TypeScript error(s)${config.length ? `, ${config.length} of them configuration errors` : ''}` });
  if (errors > 0 && exitCode === 0) problems.push('error TS lines present but exit code 0 (Q14)');
  if (errors === 0 && exitCode !== 0 && Number.isInteger(exitCode)) problems.push('nonzero exit but no "error TS" line: cannot attribute the failure (Q14)');
  return { counts: mkCounts('typecheck', 1, errors === 0 ? 1 : 0, errors === 0 ? 0 : 1, 0), problems, findings };
}

// ---- eslint --format json (proven against the repo's eslint; version recorded) --------------------------------------
// Unit: one linted file. Failed = a file with an error or fatal error. Warnings are findings, never a failure.
export function parseEslintJson(output) {
  const problems = []; const findings = [];
  const text = String(output);
  const start = text.indexOf('[');
  let arr;
  try { arr = JSON.parse(text.slice(start)); } catch { return { counts: null, problems: ['eslint output is not a JSON array (use --format json)'], findings }; }
  if (!Array.isArray(arr)) return { counts: null, problems: ['eslint output is not a JSON array'], findings };
  let failed = 0; let warnings = 0;
  for (const f of arr) {
    if (!f || typeof f.errorCount !== 'number') { problems.push('an eslint entry has no errorCount'); continue; }
    if (f.errorCount > 0 || f.fatalErrorCount > 0) failed += 1;
    warnings += f.warningCount || 0;
  }
  if (warnings) findings.push({ kind: 'lint-warnings', message: `${warnings} warning(s), not counted as failures` });
  return { counts: mkCounts('lint', arr.length, arr.length - failed, failed, 0), problems, findings };
}

// ---- exit-only kinds (build): exactly one unit, judged by the exit code ---------------------------------------------
// make, cmake --build, gcc, npm run build, mvn package and dotnet build all land here. A build pass is exit-code only
// unless the spec declares artifacts (runCheck then ties the pass to their hashes).
export function parseExitOnly(kind, exitCode) {
  const ok = exitCode === 0;
  return { counts: mkCounts(kind, 1, ok ? 1 : 0, ok ? 0 : 1, 0), problems: Number.isInteger(exitCode) ? [] : ['no exit code'], findings: [] };
}

// ---- UNVERIFIED-AGAINST-REAL-TOOL parsers: written from documented output only ----------------------------------------
// pytest, cargo and dotnet are not installed on the builder. These parsers can only ever LOWER confidence: runCheck caps
// a pass from them at `inconclusive` and labels the result. A parsed failure still reads as a fail (the safe direction).
export function parsePytest(output) {
  const m = /=+ (.*?) in [\d.]+s.*=+\s*$/m.exec(String(output));
  if (!m) return { counts: null, problems: ['no pytest summary line'], findings: [] };
  const n = (w) => { const x = new RegExp(`(\\d+) ${w}`).exec(m[1]); return x ? Number(x[1]) : 0; };
  const passed = n('passed'); const failed = n('failed') + n('error'); const skipped = n('skipped') + n('xfailed') + n('deselected');
  return { counts: mkCounts('test', passed + failed + skipped, passed, failed, skipped), problems: [], findings: [] };
}
export function parseCargoTest(output) {
  const all = [...String(output).matchAll(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/gm)];
  if (!all.length) return { counts: null, problems: ['no "test result:" line'], findings: [] };
  let passed = 0; let failed = 0; let skipped = 0;
  for (const m of all) { passed += Number(m[2]); failed += Number(m[3]); skipped += Number(m[4]); }
  return { counts: mkCounts('test', passed + failed + skipped, passed, failed, skipped), problems: [], findings: [] };
}
export function parseDotnetTest(output) {
  const m = /(?:Passed|Failed)!\s+- Failed:\s+(\d+), Passed:\s+(\d+), Skipped:\s+(\d+), Total:\s+(\d+)/.exec(String(output));
  if (!m) return { counts: null, problems: ['no dotnet test summary line'], findings: [] };
  const failed = Number(m[1]); const passed = Number(m[2]); const skipped = Number(m[3]); const total = Number(m[4]);
  return { counts: mkCounts('test', total, passed, failed, skipped), problems: [], findings: [] };
}
