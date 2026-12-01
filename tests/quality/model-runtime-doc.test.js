// P7 slice 1 (ADR-P7-01): docs/MODEL_RUNTIME.md is a gated document, and the code table is closed against the prose.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkRows, collectAllTitles, P7_CONFIG, PLANNED, CANNOT_DEFEND } from '../../scripts/threat-gate.mjs';
import { ALL_CODES, CODES } from '../../packages/model/contract.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const doc = fs.readFileSync(path.join(ROOT, 'docs/MODEL_RUNTIME.md'), 'utf8');

test('P7 doc gate: MODEL_RUNTIME.md rows M1..M10 each cite a real test title, are explicitly planned, or are in the carry set', () => {
  assert.deepEqual(checkRows(doc, collectAllTitles(ROOT), P7_CONFIG), []);
  const rows = [...doc.matchAll(/^- (M\d+) /gm)].map((m) => m[1]);
  assert.deepEqual(rows, Array.from({ length: 10 }, (_, i) => `M${i + 1}`), 'exactly M1..M10, once each, in order');
});

test('P7 carry set is explicit and small: only M7 (the daemon) and M10 (V5 cloud code) are undefended', () => {
  assert.deepEqual(Object.keys(CANNOT_DEFEND.P7).sort(), ['M10', 'M7']);
  for (const reason of Object.values(CANNOT_DEFEND.P7)) assert.ok(reason.length > 40, 'each carry names a real reason');
});

test('P7 planned set names a real later slice for each planned row, and the close asserts it empties', () => {
  assert.deepEqual(Object.keys(PLANNED.P7), [], 'every row is defended or in the explicit carry set, so nothing is still planned');
  for (const [id, slice] of Object.entries(PLANNED.P7)) {
    assert.ok(Number.isInteger(slice) && slice >= 2 && slice <= 8, `${id} names a real later slice`);
    assert.equal(Object.prototype.hasOwnProperty.call(CANNOT_DEFEND.P7, id), false, `${id} is not also a carry`);
  }
  assert.deepEqual(Object.keys(PLANNED.P6), [], 'P6 stays closed: its planned set is empty');
});

test('P7 code table is closed against the prose: every E_ code named in a P7 document is in the table', () => {
  const docs = ['docs/P7_DESIGN.md', 'docs/MODEL_RUNTIME.md',
    ...fs.readdirSync(path.join(ROOT, 'docs/DECISIONS')).filter((f) => f.startsWith('ADR-P7-')).map((f) => `docs/DECISIONS/${f}`)];
  const named = new Set();
  for (const rel of docs) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of text.matchAll(/\bE_[A-Z][A-Z_]+\b/g)) named.add(m[0]);
  }
  const unknown = [...named].filter((c) => !ALL_CODES.includes(c));
  assert.deepEqual(unknown, [], 'a document naming a code the table lacks fails the build');
  assert.ok(named.size >= 15, `the docs name real codes (found ${named.size})`);
  for (const state of Object.keys(CODES)) for (const code of CODES[state]) assert.ok(named.has(code), `${code} is documented`);
});

test('P7 doc gate bites: an extra row id, too few rows, and a thin carry reason each fail', () => {
  const titles = ['M1 a real title about a local model'];
  const cfg = { idPattern: /^M\d+/g, minRows: 2, requiredIds: ['M1', 'M2'], exact: true, cannotDefend: { M2: 'a reason long enough to count' }, planned: {} };
  const ok = '- M1 a. Test: "M1 a real title about a local model"\n- M2 b. CANNOT DEFEND.\n';
  assert.deepEqual(checkRows(ok, titles, cfg), [], 'control');
  const extra = checkRows(ok + '- M3 c. CANNOT DEFEND.\n', titles, { ...cfg, cannotDefend: { ...cfg.cannotDefend, M3: 'another reason long enough' } });
  assert.ok(extra.some((p) => /M3: not in the exact required id set/.test(p)), 'exact set refuses an extra id');
  const few = checkRows('- M1 a. Test: "M1 a real title about a local model"\n', titles, cfg);
  assert.ok(few.some((p) => /expected at least 2 rows/.test(p)), 'minRows bites');
  assert.ok(few.some((p) => /M2: required row is missing/.test(p)), 'and the missing required id is named');
  const thin = checkRows('- M1 a. Test: "M1 a real title about a local model"\n- M2 b. CANNOT DEFEND.\n', titles, { ...cfg, cannotDefend: { M2: 'too short' } });
  assert.ok(thin.some((p) => /M2: the cannot-defend set needs a real reason/.test(p)), 'a thin carry reason fails');
});

test('P7 doc gate config is pinned: exact id set, ten rows minimum, ids M1..M10', () => {
  assert.equal(P7_CONFIG.exact, true);
  assert.equal(P7_CONFIG.minRows, 10);
  assert.deepEqual(P7_CONFIG.requiredIds, Array.from({ length: 10 }, (_, i) => `M${i + 1}`));
  assert.equal(P7_CONFIG.cannotDefend, CANNOT_DEFEND.P7);
  assert.equal(P7_CONFIG.planned, PLANNED.P7);
});

test('P7 code table is the design document: CODES must match the code-table section state by state', () => {
  const design = fs.readFileSync(path.join(ROOT, 'docs/P7_DESIGN.md'), 'utf8');
  const section = design.split('## The code table')[1].split('\n## ')[0];
  const order = ['refused', 'unavailable', 'unverified'];
  const fromDoc = {};
  for (const state of order) {
    const at = section.indexOf('`' + state + '`:');
    assert.ok(at >= 0, `the design lists ${state}`);
    const rest = section.slice(at);
    const next = order.filter((x) => x !== state).map((x) => rest.indexOf('`' + x + '`:'))
      .filter((i) => i > 0).sort((a, b) => a - b)[0];
    const chunk = next ? rest.slice(0, next) : rest;
    fromDoc[state] = [...chunk.matchAll(/`(E_[A-Z_]+)`/g)].map((m) => m[1]);
  }
  assert.deepEqual(fromDoc, JSON.parse(JSON.stringify(CODES)), 'the table in code and the table in the design are the same, state by state');
});
