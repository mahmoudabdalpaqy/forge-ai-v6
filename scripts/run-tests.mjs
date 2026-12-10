// npm test entry (P6 slice 1, ADR-P6-01). Reproduced: `node --test "<glob matching nothing>"` EXITS 0 with `# tests 0`,
// and no flag changes that, so a glob alone cannot be a gate. This wrapper discovers the test files itself, refuses to
// run when it finds none, runs node's own QUOTED glob (no shell: the glob reaches node literally on every OS), parses
// the `# tests` count and exits non-zero when that count is zero or smaller than the number of discovered files.
// A person running `npm test` sees the run as it happens: the child's output is streamed to this terminal instead of being
// buffered until it ends, and the files run at a concurrency chosen here rather than node's default (which is one file at a
// time on a single-core box, four silent minutes for this suite). The counts below are still read from the whole output.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TEST_GLOB = 'tests/**/*.test.js';

/** How many test files node runs at once. Override with FORGE_TEST_CONCURRENCY (an integer >= 1). */
export function testConcurrency(env = process.env) {
  const asked = Number(env.FORGE_TEST_CONCURRENCY);
  if (Number.isFinite(asked) && asked >= 1) return Math.floor(asked);
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : 1;
  return Math.min(8, Math.max(4, cpus));
}

/** The node --test argv for one run: quoted glob, TAP (the counts are parsed from it), and the concurrency. */
export function testArgs(dir, concurrency) {
  return ['--test', '--test-reporter=tap', `--test-concurrency=${concurrency}`, `${dir}/**/*.test.js`];
}
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'vendor']);

/** Every *.test.js file under `<root>/<dir>`, recursive, sorted, as posix-relative paths. */
export function discoverTests(root, dir = 'tests') {
  const out = [];
  const walk = (abs, rel) => {
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(abs, e.name), `${rel}/${e.name}`); }
      else if (e.isFile() && e.name.endsWith('.test.js')) out.push(`${rel}/${e.name}`);
    }
  };
  walk(path.join(root, dir), dir);
  return out.sort();
}

/** A nested run (this wrapper started from inside a node test) must not inherit the parent runner's child-mode switch. */
export function cleanEnv(env = process.env) {
  const e = { ...env };
  delete e.NODE_TEST_CONTEXT;
  return e;
}

export function parseTestCount(output) {
  // the LAST summary line wins: anything a child process wrote earlier cannot decide the count
  const all = [...output.matchAll(/^# tests (\d+)\s*$/gm)];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

/**
 * Discovered files that registered NO test. With the TAP reporter node lists a file as a top-level entry named by its
 * path only when the file ran no test (or crashed); a file with tests contributes only its tests. A zero-test file is
 * otherwise counted as one passing subtest (Q1 inside the gate), so this is checked on its own.
 * Limit: tests are not attributed to files in the output, so "has at least one test" is inferred from the file not
 * appearing as its own entry, and a file whose tests are all skipped still passes (node reports skips).
 */
export function filesWithoutTests(output, files) {
  const set = new Set(files);
  const bad = [];
  for (const m of output.matchAll(/^(?:not )?ok \d+ - (\S+\.test\.js)\s*$/gm)) if (set.has(m[1])) bad.push(m[1]);
  return [...new Set(bad)];
}

/**
 * @param {{root?: string, dir?: string, run?: (args: string[], cwd: string) => {status: number|null, stdout: string}, log?: (s: string) => void}} [opts]
 * @returns {{code: number, reason: string, discovered: number, reported: number|null}}
 */
export function runTests(opts = {}) {
  const root = opts.root || process.cwd();
  const dir = opts.dir || 'tests';
  const log = opts.log || ((s) => process.stdout.write(s));
  const run = opts.run || ((args, cwd) => {
    const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: cleanEnv() });
    return { status: r.status, stdout: (r.stdout || '') + (r.stderr || '') };
  });
  const files = discoverTests(root, dir);
  if (files.length === 0) return { code: 2, reason: `no test files found under ${dir}/ - refusing to run (a zero-test run exits 0 in node)`, discovered: 0, reported: null };
  const r = run(testArgs(dir, testConcurrency(opts.env)), root);
  log(r.stdout);
  const reported = parseTestCount(r.stdout);
  if (r.status !== 0) return { code: r.status || 1, reason: 'node --test failed', discovered: files.length, reported };
  if (reported === null) return { code: 3, reason: 'no "# tests" summary in the output - cannot prove anything ran', discovered: files.length, reported };
  if (reported === 0) return { code: 3, reason: 'node reported 0 tests', discovered: files.length, reported };
  const empty = filesWithoutTests(r.stdout, files);
  if (empty.length) return { code: 5, reason: `${empty.length} discovered file(s) registered no test: ${empty.slice(0, 5).join(', ')}`, discovered: files.length, reported };
  if (reported < files.length) return { code: 4, reason: `node reported ${reported} tests for ${files.length} discovered files`, discovered: files.length, reported };
  return { code: 0, reason: 'ok', discovered: files.length, reported };
}

/**
 * The same run, with the child's output going to this terminal as it arrives. The counts still come from the whole output:
 * runTests does the judging, given the captured text, so the gates cannot drift from the streaming path.
 * @param {{root?: string, dir?: string, env?: Record<string, string>, log?: (s: string) => void}} [opts]
 * @returns {Promise<{code: number, reason: string, discovered: number, reported: number|null}>}
 */
export function runStreaming(opts = {}) {
  const root = opts.root || process.cwd();
  const dir = opts.dir || 'tests';
  const args = testArgs(dir, testConcurrency(opts.env));
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: root, env: cleanEnv(opts.env), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', c => { const t = c.toString(); out += t; process.stdout.write(t); });
    child.stderr.on('data', c => { const t = c.toString(); out += t; process.stderr.write(t); });
    child.on('error', e => { out += 'could not start node: ' + e.message + '\n'; process.stderr.write(out.slice(-200)); resolve({ code: 3, reason: 'could not start the test runner', discovered: 0, reported: null }); });
    child.on('close', status => resolve(runTests({ ...opts, root, dir, log: () => {}, run: () => ({ status, stdout: out }) })));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await runStreaming();
  console.log(`\nrun-tests: ${res.code === 0 ? 'OK' : 'FAIL'} - ${res.reason} (files ${res.discovered}, tests ${res.reported})`);
  process.exit(res.code);
}
