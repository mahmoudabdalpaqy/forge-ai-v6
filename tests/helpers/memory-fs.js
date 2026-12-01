// In-memory fs adapter for project-intelligence tests: same interface as
// packages/project-intelligence/fs-node.js, no disk, fully deterministic.
import { createHash } from 'node:crypto';

/** @param {Record<string, string>} tree path -> text content */
export function createMemoryFs(tree) {
  const files = new Map(Object.entries(tree));
  const dirs = new Set(['']);
  for (const p of files.keys()) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }
  return {
    /** @param {string} dir */
    async list(dir) {
      const prefix = dir ? `${dir}/` : '';
      const seen = new Set();
      const out = [];
      for (const p of [...files.keys(), ...dirs]) {
        if (!p.startsWith(prefix) || p === dir) continue;
        const rest = p.slice(prefix.length);
        const name = rest.split('/')[0];
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const childPath = prefix + name;
        const isDir = dirs.has(childPath);
        out.push({ name, isDir, isSymlink: false, size: isDir ? 0 : (files.get(childPath) || '').length });
      }
      return out;
    },
    /** @param {string} p */
    async readText(p) {
      if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
      return files.get(p);
    },
  };
}

/** @param {string} text */
export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
