// npm test entry (P6 slice 1, ADR-P6-01). Reproduced: `node --test "<glob matching nothing>"` EXITS 0 with `# tests 0`,
// and no flag changes that, so a glob alone cannot be a gate. This wrapper discovers the test files itself, refuses to
// run when it finds none, runs node's own QUOTED glob (no shell: the glob reaches node literally on every OS), parses
// the `# tests` count and exits non-zero when that count is zero or smaller than the number of discovered files.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TEST_GLOB = 'tests/**/*.test.js';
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
  const r = run(['--test', '--test-reporter=tap', `${dir}/**/*.test.js`], root);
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runTests();
  console.log(`\nrun-tests: ${res.code === 0 ? 'OK' : 'FAIL'} - ${res.reason} (files ${res.discovered}, tests ${res.reported})`);
  process.exit(res.code);
}
