// @ts-check
// Forge V6 project intelligence - symbol index, dependency graph and retrieval (P2).
//
// Portable in-memory index (inverted token index with BM25-style scoring). It is
// NOT SQLite FTS5: FTS5 needs the P8 persistence layer. Results carry
// path/line/hash references so a caller can verify a hit against the file.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';
import { extensionOf, toPosix } from './discovery.js';
import { jsParser } from './parsers/js.js';
import { pyParser } from './parsers/py.js';
import { redact } from './redact.js';

const PARSERS = [jsParser, pyParser];

/** @param {string} text */
function fnv(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${h.toString(16)}:${text.length}`;
}

const STOP = new Set(['the', 'is', 'are', 'was', 'be', 'to', 'of', 'and', 'or', 'in', 'on', 'at', 'for', 'with', 'we', 'do', 'does', 'how', 'what', 'where', 'when', 'which', 'who', 'why', 'an', 'it', 'this', 'that', 'from', 'by', 'as', 'can', 'if', 'not', 'are', 'our', 'my', 'me', 'all', 'any', 'get', 'use', 'used']);

/** Query-side tokenizer: same as tokenize() minus English stop words (never applied to indexed text). @param {string} text */
export function queryTokens(text) {
  const t = tokenize(text).filter((w) => !STOP.has(w));
  return t.length ? t : tokenize(text);
}

/** @param {string} text */
export function tokenize(text) {
  const spaced = String(text).replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1);
}

/**
 * @param {string} from importing file
 * @param {string} spec import specifier
 * @param {Set<string>} known
 */
function resolveImport(from, spec, known) {
  if (!spec.startsWith('.') || from.endsWith('.py')) return null; // python relative imports are not resolved (documented)
  const parts = toPosix(from).split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  const base = parts.join('/');
  const stem = base.replace(/\.(?:m|c)?jsx?$/, '');
  const cands = [base];
  for (const e of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json']) cands.push(`${base}${e}`);
  if (stem !== base) for (const e of ['.ts', '.tsx', '.mts', '.cts']) cands.push(`${stem}${e}`); // TS ESM: './a.js' -> a.ts
  for (const e of ['.js', '.mjs', '.jsx', '.ts', '.tsx']) cands.push(`${base}/index${e}`);
  for (const cand of cands) {
    if (known.has(cand)) return cand;
  }
  return null;
}

/**
 * @param {Array<{ path: string, text: string, hash: string|null, ext: string }>} files
 * @param {{ cache?: Map<string, any> }} [options] cache: path -> { hash, parsed, tokens, lines } reused when the hash is unchanged (incremental indexing)
 */
export function buildIndex(files, options = {}) {
  if (!Array.isArray(files)) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'buildIndex: files must be an array', {});
  const known = new Set(files.map((f) => f.path));
  /** @type {Map<string, any>} */
  const docs = new Map();
  /** @type {Map<string, Map<string, number>>} */
  const postings = new Map();
  /** @type {Array<{ name: string, kind: string, path: string, line: number, exported: boolean }>} */
  const symbols = [];
  /** @type {Array<{ from: string, to: string|null, specifier: string, line: number }>} */
  const edges = [];
  let totalLen = 0;
  const cache = options.cache;
  const stats = { reparsed: 0, reused: 0, redactions: 0 };

  for (const file of files) {
    const tag = file.hash || `fnv:${fnv(file.text)}`; // a null hash still gets a content tag, so reuse is never silently disabled
    const prev = cache ? cache.get(file.path) : null;
    let entry;
    if (prev && prev.tag === tag) { entry = prev; stats.reused += 1; } else {
    stats.reparsed += 1;
    const red = redact(file.text, { ext: extensionOf(file.path) });
    const text = red.text;
    const parser = PARSERS.find((p) => p.extensions.includes(extensionOf(file.path)));
    let parsed = { symbols: [], imports: [], exports: [] };
    if (parser) {
      try { parsed = parser.extract(text); } catch { /* an unparsable file is still searchable by text */ }
    }
    const lines = text.split('\n');
    const tokens = tokenize(`${file.path}\n${text}`);
    entry = { hash: file.hash, tag, parsed, lines, tokens, redactions: red.redactions };
    if (cache) cache.set(file.path, entry);
    }
    stats.redactions += entry.redactions;
    const { parsed, lines, tokens } = entry;
    for (const s of parsed.symbols) symbols.push({ ...s, path: file.path });
    for (const imp of parsed.imports) edges.push({ from: file.path, to: resolveImport(file.path, imp.specifier, known), specifier: imp.specifier, line: imp.line });
    totalLen += tokens.length;
    docs.set(file.path, { path: file.path, hash: file.hash, lines, length: tokens.length });
    /** @type {Map<string, number>} */
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [t, n] of tf) {
      if (!postings.has(t)) postings.set(t, new Map());
      /** @type {Map<string, number>} */ (postings.get(t)).set(file.path, n);
    }
  }
  if (cache) for (const k of [...cache.keys()]) if (!known.has(k)) cache.delete(k); // deleted/renamed files leave the cache
  const avgLen = totalLen / (docs.size || 1);

  /** @param {string} p */
  const importsOf = (p) => edges.filter((e) => e.from === p && e.to).map((e) => /** @type {string} */ (e.to));
  /** @param {string} p */
  const importersOf = (p) => edges.filter((e) => e.to === p).map((e) => e.from);

  /**
   * @param {string} query
   * @param {{ limit?: number, budgetChars?: number, contextLines?: number }} [opts]
   */
  function search(query, opts = {}) {
    const limit = opts.limit || 5;
    const budget = opts.budgetChars || 4000;
    const ctx = opts.contextLines === undefined ? 2 : opts.contextLines;
    const qt = [...new Set(queryTokens(query))];
    /** @type {Map<string, number>} */
    const scores = new Map();
    for (const t of qt) {
      const plist = postings.get(t);
      if (!plist) continue;
      const idf = Math.log(1 + (docs.size - plist.size + 0.5) / (plist.size + 0.5));
      for (const [p, n] of plist) {
        const d = docs.get(p);
        const score = idf * ((n * 2.2) / (n + 1.2 * (0.25 + 0.75 * (d.length / avgLen))));
        scores.set(p, (scores.get(p) || 0) + score);
      }
    }
    // path field boost: a query term that is a token of the file path (name or directory)
    for (const [p] of docs) {
      const pt = new Set(tokenize(p));
      const n = qt.filter((t) => pt.has(t)).length;
      if (n) scores.set(p, (scores.get(p) || 0) + 3 * n);
    }
    for (const s of symbols) {
      const st = tokenize(s.name);
      if (qt.some((t) => st.includes(t))) scores.set(s.path, (scores.get(s.path) || 0) + 2);
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
    let used = 0;
    /** @type {Array<{ path: string, line: number, endLine: number, hash: string|null, score: number, excerpt: string }>} */
    const hits = [];
    for (const [p, score] of ranked) {
      const d = docs.get(p);
      let best = 0;
      let bestN = -1;
      for (let i = 0; i < d.lines.length; i += 1) {
        const lt = new Set(tokenize(d.lines[i]));
        const n = qt.filter((t) => lt.has(t)).length;
        if (n > bestN) { bestN = n; best = i; }
      }
      const start = Math.max(0, best - ctx);
      const end = Math.min(d.lines.length - 1, best + ctx);
      const excerpt = d.lines.slice(start, end + 1).join('\n');
      if (used + excerpt.length > budget && hits.length) break;
      used += excerpt.length;
      hits.push({ path: p, line: start + 1, endLine: end + 1, hash: d.hash, score: Number(score.toFixed(4)), excerpt: excerpt.slice(0, Math.max(0, budget - (used - excerpt.length))) });
    }
    return { query, hits, usedChars: used, budgetChars: budget };
  }

  return Object.freeze({
    stats: Object.freeze({ ...stats, files: docs.size, symbols: symbols.length, edges: edges.length, resolvedEdges: edges.filter((e) => e.to).length, terms: postings.size }),
    symbols: () => symbols.slice(),
    findSymbol: (/** @type {string} */ name) => symbols.filter((s) => s.name === name),
    edges: () => edges.slice(),
    importsOf,
    importersOf,
    search,
    /** @param {string} p */
    verify(p, hash) { const d = docs.get(p); return !!d && d.hash === hash; },
    /**
     * Disk freshness: re-read the file through the injected fs and compare with the indexed hash.
     * @param {string} p
     * @param {(path: string) => Promise<string>} readText
     * @param {(text: string) => string} hashFn
     */
    async verifyOnDisk(p, readText, hashFn) {
      const d = docs.get(p);
      if (!d) return { fresh: false, reason: 'not-indexed' };
      try { return hashFn(await readText(p)) === d.hash ? { fresh: true } : { fresh: false, reason: 'changed' }; } catch { return { fresh: false, reason: 'unreadable' }; }
    },
  });
}
