/* global TextEncoder */
// P6 slice 6 (ADR-P6-06): the tree hash. Pure: file map in, one sha-256 out, the hash function injected. It covers the materialised
// tree the checks ran on: every file path + the sha-256 of its bytes, sorted. node_modules and .git are OUTSIDE the hash (stated in
// the ADR: dependencies and global toolchains are listed in the pack, not hashed). A change to any hashed file changes the hash.
const OUTSIDE = /(?:^|\/)(?:node_modules|\.git)(?:\/|$)/;
const enc = (s) => new TextEncoder().encode(s);

/**
 * @param {Record<string, string|Uint8Array>} files path -> content
 * @param {(bytes: Uint8Array) => Promise<string>} sha256 hex digest
 * @returns {Promise<string>}
 */
export async function treeHash(files, sha256) {
  const seen = new Map();
  for (const p of Object.keys(files || {})) {
    const posix = p.replace(/\\/g, '/').replace(/^\.\//, '');
    if (OUTSIDE.test(posix)) continue;
    if (seen.has(posix)) throw new Error(`two paths normalise to the same name: ${posix}`);
    seen.set(posix, files[p]);
  }
  const lines = [];
  for (const p of [...seen.keys()].sort()) {
    const c = seen.get(p);
    lines.push(`${p}\0${await sha256(typeof c === 'string' ? enc(c) : c)}\n`);
  }
  return sha256(enc(lines.join('')));
}
