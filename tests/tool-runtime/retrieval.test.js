// P7 slice 10(c): 200 tools, a token budget, whole-description dropping, and the record of what was sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planToolSubset, createDescriber, renderDescription, lexicalRank, MAX_DESCRIBED } from '../../packages/tool-runtime/retrieval.js';
import { estimateTokens } from '../../packages/model/profiles.js';

const desc = (id) => `Tool ${id} does a thing with files and words in a sentence of about twenty tokens long.`;
function synthetic(n) {
  const out = [];
  for (let k = 0; k < n; k += 1) {
    out.push({ id: `synth.tool${k}`, group: 'files', risk: 'read', keywords: ['files', 'read'], args: { path: 'string' }, description: desc(k), egress: { needs: false, hosts: [] } });
  }
  return out;
}

test('retrieval: 200 tools inside a 3,072-token budget, at most 12 described, every description whole', () => {
  const records = synthetic(200);
  const plan = planToolSubset({ records, text: 'read my files', budgetTokens: 3072, reservedTokens: 0 });
  assert.ok(plan.described.length <= MAX_DESCRIBED, String(plan.described.length));
  assert.ok(plan.tokens <= plan.budget, `${plan.tokens} > ${plan.budget}`);
  assert.equal(plan.described.length + plan.dropped.length, 200, 'every tool is either described or recorded as dropped');
  for (const r of plan.described) assert.equal(renderDescription(r).includes(r.description), true, 'no description is cut');
  const overLimit = plan.dropped.filter((d) => d.reason === 'over-limit').length;
  assert.equal(overLimit, 200 - MAX_DESCRIBED, 'the cap drops the rest by rank');
});

test('retrieval: min(12, budget) - a small budget describes fewer, and says which ones it dropped', () => {
  const records = synthetic(200);
  const roomy = planToolSubset({ records, text: 'read my files', budgetTokens: 100000 });
  assert.equal(roomy.described.length, MAX_DESCRIBED, 'never more than 12, however big the budget');
  const askedForMore = planToolSubset({ records, text: 'read my files', budgetTokens: 100000, max: 50 });
  assert.equal(askedForMore.described.length, MAX_DESCRIBED, 'a caller asking for 50 still gets 12: the cap is not a default');
  const tight = planToolSubset({ records, text: 'read my files', budgetTokens: 120 });
  assert.ok(tight.described.length < MAX_DESCRIBED, String(tight.described.length));
  assert.ok(tight.tokens <= 120);
  const overBudget = tight.dropped.filter((d) => d.reason === 'over-budget');
  assert.ok(overBudget.length > 0, 'the budget, not the cap, is what dropped them');
  assert.equal(tight.described.length + overBudget.length, MAX_DESCRIBED, 'the candidates are accounted for');
});

test('retrieval: reserved tokens (system prompt and conversation) are subtracted, never added', () => {
  const records = synthetic(50);
  const full = planToolSubset({ records, text: 'read my files', budgetTokens: 1000 });
  const reserved = planToolSubset({ records, text: 'read my files', budgetTokens: 1000, reservedTokens: 900 });
  assert.ok(reserved.described.length < full.described.length);
  assert.ok(reserved.budget === 100, String(reserved.budget));
  const none = planToolSubset({ records, text: 'read my files', budgetTokens: 10, reservedTokens: 500 });
  assert.equal(none.described.length, 0, 'no room means nothing is described');
  assert.equal(none.dropped.length, 50, 'and every tool is recorded as dropped');
});

test('retrieval: describe() records the subset it sent, and the record does not drift', () => {
  const records = synthetic(200);
  const d = createDescriber({ now: () => '2026-12-01T00:00:00.000Z' });
  const plan = d.plan({ records, text: 'read my files', budgetTokens: 3072 });
  const record = d.last();
  assert.equal(record, plan);
  assert.deepEqual(d.lines(), plan.described.map(renderDescription));
  assert.equal(record.at, '2026-12-01T00:00:00.000Z');
  assert.deepEqual(record.described.map((r) => r.id), plan.described.map((r) => r.id));
  assert.equal(record.dropped.length, 200 - plan.described.length);
  d.plan({ records, text: 'read my files', budgetTokens: 50 });
  assert.equal(d.last().described.length < plan.described.length, true, 'a second call replaces the record');
  assert.equal(d.lines().length, d.last().described.length);
});

test('retrieval: the rendered line marks a network tool, so "reads a page" cannot hide beside "runs your code"', () => {
  const line = renderDescription({ id: 'web.read', args: { url: 'string' }, description: 'Turn a page into text.', risk: 'read', egress: { needs: true, hosts: ['r.jina.ai'] } });
  assert.match(line, /\[net\]/);
  const local = renderDescription({ id: 'cargo.build', args: { project: 'string' }, description: 'Run cargo build.', risk: 'run', egress: { needs: false, hosts: [] } });
  assert.equal(local.includes('[net]'), false);
  assert.match(local, /\[run\]/);
  assert.equal(estimateTokens(line) > 0, true);
});

test('retrieval: ranking is lexical and deterministic, and an empty request describes nothing', () => {
  const records = synthetic(5);
  // The registry's rule gives a files/project tool a point with no keyword at all, so a files tool is never "unrelated".
  // A group that matches nothing is where an empty ranking comes from.
  const games = records.map((r) => ({ ...r, group: 'gamedev', keywords: ['sprite', 'svg'] }));
  assert.deepEqual(lexicalRank(games, 'nothing here matches').map((r) => r.id), []);
  assert.equal(planToolSubset({ records: games, text: 'zzz', budgetTokens: 3072 }).described.length, 0);
  const hit = lexicalRank(records, 'read files');
  assert.equal(hit.length, 5);
  assert.deepEqual(hit.map((r) => r.id), lexicalRank(records, 'read files').map((r) => r.id), 'the same request ranks the same way twice');
  assert.equal(planToolSubset({ records, text: 'read files', budgetTokens: 3072 }).described.length, 5);
});
