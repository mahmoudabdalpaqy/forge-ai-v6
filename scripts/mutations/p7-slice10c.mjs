// P7 slice 10(c) mutation table, judged by tests/tool-runtime/retrieval.test.js only.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const RET = path.join(ROOT, 'packages/tool-runtime/retrieval.js');
const orig = fs.readFileSync(RET, 'utf8');
const restore = () => fs.writeFileSync(RET, orig);
process.on('exit', restore);
// A killed table must not leave the tree mutated: the same restore runs on the signals a timeout or a closed terminal sends.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { restore(); } catch {} process.exit(130); });
const TESTS = ['tests/tool-runtime/retrieval.test.js'];

// Each row: a rule, the source it lives in, and the text that removes it.
const M = [
  ['the 12-tool cap is dropped', 'Math.min(Number(i.max), MAX_DESCRIBED)', 'Number(i.max)'],
  ['the budget is ignored', 'if (used + tokens > room) {', 'if (false) {'],
  ['reserved tokens are not subtracted', 'const room = Math.max(0, budget - reserved);', 'const room = Math.max(0, budget);'],
  ['the network marker is dropped', "const net = r.egress && r.egress.needs ? ' [net]' : '';", "const net = '';"],
  ['a description is cut to fit instead of dropped', '      continue;\n    }', '      break;\n    }'],
  ['the describe record is not kept', '      last = planToolSubset(', '      planToolSubset('],
  ['an unranked tool is unaccounted for', 'const notRelevant = (i.records || []).filter((r) => !rankedIds.has(r.id)).map((r) => Object.freeze({ id: r.id, reason: \'not-relevant\', tokens: 0 }));', 'const notRelevant = [];'],
  ['control characters are not collapsed', "    .replace(/[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]+/g, ' ')\n", ''],
  ['unicode separators and bidi overrides pass through', '\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069', ''],
  ['a description can claim a marker', '.replace(/\\[(net|read|write|run)\\]/gi, (m, word) => `(${word})`)', '.replace(/x^/, "x")'],
  ['the record re-renders from live objects', 'lines: () => (last ? last.lines.slice() : []),', 'lines: () => (last ? last.described.map(renderDescription) : []),'],
];

const out = [];
for (const [name, find, replace] of M) {
  if (!orig.includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(RET, orig.replace(find, replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: ROOT, stdio: 'pipe', timeout: 60000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} not killed`);
for (const [n, s] of out) console.log(`  ${s}: ${n}`);
