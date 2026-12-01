// @ts-nocheck - Node-only read path for the scans (the app tsconfig has no node types). It reads to DETECT only: contents go to the
// pure scanners and are not kept. Own read path because discovery skips secret files. Containment: real paths must stay inside the
// root, symlinks are not followed (listed as not-scanned), files over the size cap are not read.
import fs from 'node:fs';
import path from 'node:path';
import { SCAN_MAX_BYTES } from './scan.js';

const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'build', '.forge']);
/** @returns {{files: Record<string,string|null>, skipped: {path: string, reason: string}[]}} */
export function readTreeForScan(root, opts = {}) {
  const realpath = opts.realpath || fs.realpathSync;
  const maxBytes = opts.maxBytes || SCAN_MAX_BYTES; const maxFiles = opts.maxFiles || 5000;
  const realRoot = fs.realpathSync(root);
  const files = {}; const skipped = [];
  const walk = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (Object.keys(files).length >= maxFiles) { skipped.push({ path: rel || '.', reason: `stopped at ${maxFiles} files` }); return; }
      const r = rel ? `${rel}/${ent.name}` : ent.name; const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) { skipped.push({ path: r, reason: 'symlink: not followed' }); continue; }
      if (ent.isDirectory()) { if (!SKIP_DIR.has(ent.name)) walk(full, r); continue; }
      if (!ent.isFile()) continue;
      let real; try { real = realpath(full); } catch { skipped.push({ path: r, reason: 'unreadable' }); continue; }
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) { skipped.push({ path: r, reason: 'resolves outside the root' }); continue; }
      let st; let buf;
      try { st = (opts.stat || fs.statSync)(full); } catch { files[r] = null; skipped.push({ path: r, reason: 'unreadable' }); continue; }
      if (st.size > maxBytes) { files[r] = null; skipped.push({ path: r, reason: `larger than the ${maxBytes} byte cap` }); continue; }
      try { buf = fs.readFileSync(full); } catch { files[r] = null; skipped.push({ path: r, reason: 'unreadable' }); continue; }
      if (buf.includes(0)) { skipped.push({ path: r, reason: 'binary' }); continue; }
      files[r] = buf.toString('utf8');
    }
  };
  walk(realRoot, '');
  return { files, skipped };
}
