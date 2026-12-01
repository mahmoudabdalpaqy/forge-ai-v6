// P2 measurement: index this repo + synthetic small/medium/large repos; labeled-query precision.
import { discover } from '../packages/project-intelligence/discovery.js';
import { buildIndex } from '../packages/project-intelligence/index-builder.js';
import { createNodeFs, sha256 } from '../packages/project-intelligence/fs-node.js';
import { createMemoryFs } from '../tests/helpers/memory-fs.js';

const ms = (f) => { const t = process.hrtime.bigint(); const r = f(); return [r, Number(process.hrtime.bigint() - t) / 1e6]; };
const out = {};

// 1. Real repo with a hand-labeled query set (expected file must be in top-k).
const root = process.cwd();
const t0 = Date.now();
const d = await discover({ root, fs: createNodeFs({ root }), hash: sha256 });
const discoverMs = Date.now() - t0;
const [idx, buildMs] = ms(() => buildIndex(d.files));
const labeled = [
  ['discovery policy ignore directories lockfiles secrets', 'packages/project-intelligence/discovery.js'],
  ['redact secret patterns private key token', 'packages/project-intelligence/redact.js'],
  ['detect project frameworks toolchain commands', 'packages/project-intelligence/detect.js'],
  ['python parser def class import', 'packages/project-intelligence/parsers/py.js'],
  ['inverted index bm25 search budget excerpt', 'packages/project-intelligence/index-builder.js'],
  ['node filesystem adapter containment realpath', 'packages/project-intelligence/fs-node.js'],
  ['syntax check every javascript file node --check', 'scripts/check-syntax.mjs'],
  ['verify dist html refs runtime local deps', 'scripts/check-dist.mjs'],
  ['lint baseline tsc eslint new findings', 'scripts/lint-check.mjs'],
];
let p1 = 0, p3 = 0, p5 = 0;
const rows = [];
for (const [q, want] of labeled) {
  const hits = idx.search(q, { limit: 5 }).hits.map((h) => h.path);
  const rank = hits.indexOf(want) + 1;
  if (rank === 1) p1 += 1; if (rank >= 1 && rank <= 3) p3 += 1; if (rank >= 1) p5 += 1;
  rows.push({ q, want, rank: rank || null });
}
out.repo = { root: 'forge-ai', files: d.stats.fileCount, skipped: d.stats.skippedCount, skippedByReason: d.stats.byReason, discoverMs, buildMs: +buildMs.toFixed(1), stats: idx.stats, labeledQueries: labeled.length, hitAt1: p1, hitAt3: p3, hitAt5: p5, rows };

// 2. Synthetic repos: each file defines a unique function; query by that name -> must be rank 1.
for (const [label, n] of [['small', 50], ['medium', 1000], ['large', 10000]]) {
  const tree = {};
  for (let i = 0; i < n; i += 1) tree[`src/m${i % 50}/f${i}.js`] = `import { h } from '../shared.js';\nexport function uniqueFn${i}x(v) {\n  // handles zorblax${i}q records\n  return h(v) + ${i};\n}\n`;
  tree['src/shared.js'] = 'export const h = (x) => x;';
  const dd = await discover({ root: '/s', fs: createMemoryFs(tree), hash: sha256, maxFiles: 20000 });
  const [ix, bm] = ms(() => buildIndex(dd.files));
  let ok = 0; const N = Math.min(n, 200);
  const [, qm] = ms(() => { for (let k = 0; k < N; k += 1) { const i = Math.floor((k * n) / N); const h = ix.search(`zorblax${i}q`, { limit: 1 }).hits[0]; if (h && h.path === `src/m${i % 50}/f${i}.js`) ok += 1; } });
  const cache = new Map(); buildIndex(dd.files, { cache });
  dd.files[3] = { ...dd.files[3], text: dd.files[3].text + '\n// edit', hash: sha256(dd.files[3].text + '\n// edit') };
  const [inc, im] = ms(() => buildIndex(dd.files, { cache }));
  out[label] = { files: n, buildMs: +bm.toFixed(1), queries: N, top1Correct: ok, avgQueryMs: +(qm / N).toFixed(3), incrementalRebuildMs: +im.toFixed(1), incrementalReparsed: inc.stats.reparsed, incrementalReused: inc.stats.reused };
}
console.log(JSON.stringify(out, null, 2));
