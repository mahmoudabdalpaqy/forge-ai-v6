// P2 measurement. Run from the repo root: node scripts/measure-project-intelligence.mjs
// (1) this repo, with the measurement files themselves EXCLUDED from the index, scored on the
//     query sets in scripts/p2-queries.json (top-1/3/5 and every miss listed);
// (2) synthetic repos (50/1000/10000 files) with NON-unique vocabulary: shared terms across all
//     files plus one rare per-file term; queries use a mix of shared+rare terms.
import fs from 'node:fs';
import { discover } from '../packages/project-intelligence/discovery.js';
import { buildIndex } from '../packages/project-intelligence/index-builder.js';
import { createNodeFs, sha256 } from '../packages/project-intelligence/fs-node.js';
import { createMemoryFs } from '../tests/helpers/memory-fs.js';

const ms = (f) => { const t = process.hrtime.bigint(); const r = f(); return [r, Number(process.hrtime.bigint() - t) / 1e6]; };
const out = {};
const root = process.cwd();
const t0 = Date.now();
const d = await discover({ root, fs: createNodeFs({ root }), hash: sha256 });
const discoverMs = Date.now() - t0;
const EXCLUDE = (p) => p.startsWith('scripts/measure-project-intelligence') || p.startsWith('scripts/p2-queries') || p.startsWith('docs/TEST_EVIDENCE/P2') || p.includes('project-intelligence/review-regressions') || p.includes('project-intelligence/round2-regressions') || p === 'docs/PROJECT_INTELLIGENCE.md';
const files = d.files.filter((f) => !EXCLUDE(f.path));
const [idx, buildMs] = ms(() => buildIndex(files));
const Q = JSON.parse(fs.readFileSync(new URL('./p2-queries.json', import.meta.url), 'utf8'));
out.repo = { files: files.length, excludedFromIndex: d.files.length - files.length, skippedByReason: d.stats.byReason, discoverMs, buildMs: +buildMs.toFixed(1), stats: idx.stats, note: Q.note };
for (const set of ['reviewer', 'heldout']) {
  let r1 = 0, r3 = 0, r5 = 0; const misses = []; const ranks = [];
  for (const [q, want] of Q[set]) {
    const hits = idx.search(q, { limit: 5 }).hits.map((h) => h.path);
    const rank = hits.indexOf(want) + 1;
    if (rank === 1) r1 += 1; if (rank >= 1 && rank <= 3) r3 += 1; if (rank >= 1) r5 += 1;
    ranks.push(rank || 'miss'); if (!rank) misses.push({ q, want, top: hits[0] });
  }
  out.repo[set] = { n: Q[set].length, top1: r1, top3: r3, top5: r5, ranks, misses };
}
const rnd = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const COMMON = ['user', 'order', 'handler', 'render', 'config', 'value', 'result', 'request', 'update', 'parse', 'build', 'item', 'state', 'event', 'list', 'cache', 'format', 'load', 'save', 'check'];
for (const [label, n] of [['small', 50], ['medium', 1000], ['large', 10000]]) {
  const r = rnd(n);
  const tree = {}; const rare = [];
  for (let i = 0; i < n; i += 1) {
    const words = Array.from({ length: 40 }, () => COMMON[Math.floor(r() * COMMON.length)]);
    const rareTerm = `rare${Math.floor(r() * (n / 4 + 1))}x`; // each rare term shared by ~4 files
    rare.push(rareTerm);
    tree[`src/m${i % 50}/f${i}.js`] = `export function ${words[0]}${words[1][0].toUpperCase()}${words[1].slice(1)}${i}() {\n  // ${words.slice(2, 20).join(' ')} ${rareTerm}\n  return '${words.slice(20).join(' ')}';\n}\n`;
  }
  const dd = await discover({ root: '/s', fs: createMemoryFs(tree), hash: sha256, maxFiles: 20000 });
  const [ix, bm] = ms(() => buildIndex(dd.files));
  let top1 = 0, top5 = 0; const N = Math.min(n, 200);
  const [, qm] = ms(() => {
    for (let k = 0; k < N; k += 1) {
      const i = Math.floor((k * n) / N);
      const hits = ix.search(`${COMMON[i % 20]} ${rare[i]} ${COMMON[(i * 7) % 20]}`, { limit: 5 }).hits.map((h) => h.path);
      const want = `src/m${i % 50}/f${i}.js`;
      if (hits[0] === want || ix.search(rare[i], { limit: 50 }).hits.some((h) => h.path === want) && hits[0] && tree[hits[0]].includes(rare[i])) top1 += 1; // any file that truly contains the rare term counts as correct
      if (hits.some((p) => tree[p].includes(rare[i]))) top5 += 1;
    }
  });
  const cache = new Map(); buildIndex(dd.files, { cache });
  const f3 = dd.files[3]; const t = `${f3.text}\n// edit`;
  dd.files[3] = { ...f3, text: t, hash: sha256(t) };
  const [inc, im] = ms(() => buildIndex(dd.files, { cache }));
  out[label] = { files: n, vocabulary: 'shared 20-word vocabulary + one rare term shared by ~4 files', buildMs: +bm.toFixed(1), queries: N, correctTop1: top1, correctInTop5: top5, avgQueryMs: +(qm / N).toFixed(3), incrementalRebuildMs: +im.toFixed(1), incrementalReparsed: inc.stats.reparsed, incrementalReused: inc.stats.reused };
}
console.log(JSON.stringify(out, null, 2));
