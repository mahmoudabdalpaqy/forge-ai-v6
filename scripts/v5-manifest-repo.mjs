// P6 slice 7 (ADR-P6-07): the node-side reader for the V5 regression manifest.
// The manifest module itself is pure (no fs, no process) because the app bundles packages/quality for the browser;
// reading the repo belongs here, where node is available. Both the npm-test gate and the built-runtime gate use it.
import fs from 'node:fs';
import path from 'node:path';
import {
  MANIFEST_PATH, SKIP_DIRS, V5_ROOTS, parseList, collectTestTitles, declarationOwners,
} from '../packages/quality/v5-manifest.js';

const skip = new Set(SKIP_DIRS);

/** Every `*.test.js` under `<root>/<dir>`, posix-relative, sorted. Same discovery npm test uses. */
export function discoverTestFiles(root, dir = 'tests') {
  const out = [];
  const walk = (abs, rel) => {
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(path.join(abs, e.name), `${rel}/${e.name}`); }
      else if (e.isFile() && e.name.endsWith('.test.js')) out.push(`${rel}/${e.name}`);
    }
  };
  walk(path.join(root, dir), dir);
  return out.sort();
}

/** The V5 source files the manifest covers, posix-relative to `<root>`. */
export function v5SourceFiles(root) {
  const out = [];
  const walk = (target) => {
    const abs = path.join(root, target);
    const st = fs.statSync(abs);
    if (st.isFile()) { if (target.endsWith('.js')) out.push(target); return; }
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isDirectory() && skip.has(e.name)) continue;
      walk(path.posix.join(target, e.name));
    }
  };
  for (const r of V5_ROOTS) walk(r);
  return out;
}

/** Read the repo the manifest describes: lists, V5 sources, test sources, titles, declarations, the manifest itself. */
export function loadRepo(root = process.cwd()) {
  const rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
  const scripts = parseList(rd('scripts/script-files.txt'));
  const globals = parseList(rd('scripts/script-globals.txt'));
  const v5Files = v5SourceFiles(root);
  const v5Sources = v5Files.map((f) => ({ file: f, text: rd(f) }));
  const testFiles = discoverTestFiles(root);
  const testSources = testFiles.map((f) => ({ file: f, text: rd(f) }));
  const manifest = JSON.parse(rd(MANIFEST_PATH));
  return {
    scripts, globals, v5Sources, testSources, manifest,
    titles: collectTestTitles(testSources),
    declarations: declarationOwners(v5Sources),
    files: new Set([...v5Files, ...testFiles, 'scripts/script-files.txt', 'scripts/script-globals.txt', MANIFEST_PATH]),
  };
}
