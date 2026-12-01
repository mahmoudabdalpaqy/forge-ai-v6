// P6 slice 1: the quality model is a maintained document, gated through the SAME module as the P5 threat model.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkRows, collectAllTitles, P6_CONFIG, PLANNED, CANNOT_DEFEND } from '../../scripts/threat-gate.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const doc = fs.readFileSync(path.join(ROOT, 'docs/QUALITY_MODEL.md'), 'utf8');

test('P6 doc gate: QUALITY_MODEL.md rows Q1..Q14 each cite a real test title, or are cannot-defend, or are explicitly planned', () => {
  assert.deepEqual(checkRows(doc, collectAllTitles(ROOT), P6_CONFIG), []);
  assert.deepEqual(Object.keys(CANNOT_DEFEND.P6), ['Q9']);
  const rows = [...doc.matchAll(/^- (Q\d+) /gm)].map((m) => m[1]);
  assert.equal(rows.length, 14);
  assert.deepEqual(rows, Array.from({ length: 14 }, (_, i) => `Q${i + 1}`), 'exactly Q1..Q14, once each, in order');
});

test('B3: the doc gate checks the exact id set - a renamed row cannot hide behind a duplicate, and an unknown or missing id fails', () => {
  const titles = ['T-real title text here'];
  const row = (id) => `- ${id} x. Test: "T-real title text here"\n`;
  const mkdoc = (ids) => ids.map(row).join('');
  const cfg = { idPattern: /^Q\d+/g, minRows: 3, requiredIds: ['Q1', 'Q2', 'Q3'], exact: true, cannotDefend: {} };
  assert.deepEqual(checkRows(mkdoc(['Q1', 'Q2', 'Q3']), titles, cfg), [], 'control');
  assert.ok(checkRows(mkdoc(['Q1', 'Q2', 'Q1']), titles, cfg).some((p) => /Q1: duplicate row id/.test(p)), 'Q3 renamed to Q1: duplicate');
  assert.ok(checkRows(mkdoc(['Q1', 'Q2', 'Q1']), titles, cfg).some((p) => /Q3: required row is missing/.test(p)), '... and Q3 is missing');
  assert.ok(checkRows(mkdoc(['Q1', 'Q2', 'Q3', 'Q4']), titles, cfg).some((p) => /Q4: not in the exact required id set/.test(p)), 'an unknown id in an exact set');
  assert.ok(!checkRows(mkdoc(['Q1', 'Q2', 'Q3', 'Q4']), titles, { ...cfg, exact: false }).some((p) => /Q4/.test(p)), 'non-exact configs allow extras');
});

test('P6 doc gate bites: planned and cannot-defend claims must be in the explicit sets, and planned rows cite no test', () => {
  const titles = ['Q1 zero-evidence: exit 0 with zero executed tests is inconclusive'];
  const cfg = { idPattern: /^Q\d+/g, minRows: 3, cannotDefend: { Q9: 'page code can forge the verdict and the pack in the same context' }, planned: { Q3: 6 } };
  const good = '- Q1 a. Test: "Q1 zero-evidence: exit 0 with zero executed tests"\n- Q3 b. PLANNED slice 6.\n- Q9 c. CANNOT DEFEND.\n';
  assert.deepEqual(checkRows(good, titles, cfg), [], 'control');
  const has = (doc2, re) => checkRows(doc2, titles, cfg).some((p) => re.test(p));
  assert.ok(has(good.replace('PLANNED slice 6', 'PLANNED slice 5'), /Q3.*slice 5.*set says slice 6/), 'wrong slice');
  assert.ok(has(good.replace('PLANNED slice 6', 'done'), /Q3.*does not say PLANNED/), 'planned id with no PLANNED text');
  assert.ok(has(good + '- Q4 d. PLANNED slice 2.\n', /Q4.*not in the explicit planned set/), 'self-declared PLANNED');
  assert.ok(has(good.replace('PLANNED slice 6.', 'PLANNED slice 6. Test: "Q1 zero-evidence: exit 0 with zero executed tests"'), /Q3.*cites no Test/), 'planned row citing a test');
  assert.ok(has(good.replace('- Q3 b. PLANNED slice 6.\n', ''), /Q3.*no row for it/), 'planned id with no row');
  assert.ok(has(good.replace('Q1 zero-evidence: exit 0 with zero executed tests', 'nothing like any title at all'), /Q1.*matches no real test title/), 'phantom test');
});

test('P6 close precondition is visible: the planned set is explicit (slice 7 asserts it is empty at phase close)', () => {
  assert.ok(Object.keys(PLANNED.P6).length > 0, 'slice 1: defences are still planned');
  for (const [id, slice] of Object.entries(PLANNED.P6)) assert.ok(Number.isInteger(slice) && slice >= 2 && slice <= 7, `${id} names a real later slice`);
  assert.deepEqual(PLANNED.P5, {});
});
