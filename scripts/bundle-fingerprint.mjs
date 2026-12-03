// A deterministic fingerprint of the sources a generated bundle is built from.
// The bundle itself is committed, and the app loads the bundle, so a source edit that was never rebuilt would pass the
// test suite while the app still runs the old code. This fingerprint is recorded by scripts/build-v6-core.mjs and checked
// by tests/architecture/bundle-freshness.test.js, so that case fails loudly instead of passing quietly.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');

/** @param {string} dir @param {string[]} out */
function walk(dir, out) {
  for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (ent.name === 'node_modules') continue;
    const rel = path.posix.join(dir.split(path.sep).join('/'), ent.name);
    if (ent.isDirectory()) walk(rel, out);
    else if (/\.(js|mjs)$/.test(ent.name)) out.push(rel);
  }
}

/**
 * @param {string[]} roots directories whose .js/.mjs files feed the bundle
 * @returns {string} sha256 over sorted "path + contents" pairs
 */
export function fingerprint(roots) {
  /** @type {string[]} */
  const files = [];
  for (const r of roots) walk(r, files);
  files.sort();
  const h = createHash('sha256');
  for (const f of files) {
    h.update(f);
    h.update('\n');
    h.update(fs.readFileSync(path.join(ROOT, f)));
    h.update('\n');
  }
  return h.digest('hex');
}

export const RECORD = 'core/bundles.sources.json';
