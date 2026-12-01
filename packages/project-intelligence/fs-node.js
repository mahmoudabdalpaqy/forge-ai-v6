// @ts-nocheck - Node-only adapter; tsconfig has types:[] (no @types/node in the browser-targeted check).
// Node adapter for the project-intelligence filesystem interface. This is the
// only kind of file in the package allowed to import Node built-ins; the pure
// modules take the adapter by injection (tests/architecture/project-intelligence-boundaries.test.js).
import { readdirSync, readFileSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * @param {{ root: string, containment?: boolean }} options
 */
export function createNodeFs(options) {
  const root = path.resolve(options.root);
  const containment = options.containment !== false;

  /** @param {string} rel */
  function resolve(rel) {
    const abs = path.resolve(root, rel);
    if (containment) {
      const realRoot = realpathSync(root);
      const realAbs = path.resolve(abs);
      if (realAbs !== realRoot && !realAbs.startsWith(realRoot + path.sep)) {
        throw new Error(`path escapes the project root: ${rel}`);
      }
    }
    return abs;
  }

  return {
    root,
    /** @param {string} rel */
    async list(rel) {
      const abs = resolve(rel);
      return readdirSync(abs).map((name) => {
        const full = path.join(abs, name);
        const link = lstatSync(full);
        const isSymlink = link.isSymbolicLink();
        const isDir = isSymbolicLinkDir(full, link, isSymlink);
        const size = link.isFile() ? link.size : 0;
        return { name, isDir, isSymlink, size };
      });
    },
    /** @param {string} rel */
    async readText(rel) {
      return readFileSync(resolve(rel), 'utf8');
    },
    /** @param {string} rel */
    exists(rel) {
      try { statSync(resolve(rel)); return true; } catch { return false; }
    },
  };
}

/**
 * @param {string} full
 * @param {import('node:fs').Stats} link
 * @param {boolean} isSymlink
 */
function isSymbolicLinkDir(full, link, isSymlink) {
  if (isSymlink) {
    try { return statSync(full).isDirectory(); } catch { return false; }
  }
  return link.isDirectory();
}

/** @param {string} text */
export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
