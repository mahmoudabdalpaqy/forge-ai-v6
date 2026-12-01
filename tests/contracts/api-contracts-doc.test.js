// The contract doc is not prose that drifts: every error code, event, facade
// method, DTO field and owned state key must appear in docs/API_CONTRACTS.md,
// and the DTO field lists are compared against the factories themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ERROR_CODES, EVENTS, makeProject, makeSpec, makePlan, makeTask } from '../../packages/contracts/index.js';
import { FACADE_CONTRACT, STATE_KEYS } from '../../packages/core/index.js';

const doc = readFileSync('docs/API_CONTRACTS.md', 'utf8');

test('API_CONTRACTS.md documents every error code', () => {
  for (const value of Object.values(ERROR_CODES)) assert.equal(doc.includes(value), true, `missing error code ${value}`);
});

test('API_CONTRACTS.md documents every event name', () => {
  for (const value of Object.values(EVENTS)) assert.equal(doc.includes(value), true, `missing event ${value}`);
});

test('API_CONTRACTS.md documents every facade namespace and method', () => {
  for (const [ns, methods] of Object.entries(FACADE_CONTRACT)) {
    assert.equal(doc.includes(`| \`${ns}\` |`), true, `missing facade namespace row for ${ns}`);
    for (const m of methods) assert.equal(doc.includes(`\`${m}\``), true, `missing facade method ${ns}.${m}`);
  }
});

test('API_CONTRACTS.md documents every owned state key', () => {
  for (const key of STATE_KEYS) assert.equal(doc.includes(`\`${key}\``), true, `missing state key ${key}`);
});

test('API_CONTRACTS.md DTO field lists match the factories', () => {
  const rows = new Map();
  for (const m of doc.matchAll(/^- `([A-Za-z]+) \{([^}]*)\}`/gm)) {
    rows.set(m[1], m[2].split(',').map((f) => f.trim()).filter(Boolean));
  }
  const expected = {
    Project: Object.keys(makeProject({ id: 'p1', name: 'n', kind: 'local' })),
    Spec: Object.keys(makeSpec({ id: 's1', projectId: 'p1', title: 't', acceptance: [] })),
    Plan: Object.keys(makePlan({ id: 'pl1', specId: 's1', tasks: [] })),
    Task: Object.keys(makeTask({ id: 't1', planId: 'pl1', title: 'x' })),
  };
  for (const [name, fields] of Object.entries(expected)) {
    assert.ok(rows.has(name), `doc has no ${name} field row`);
    assert.deepEqual(rows.get(name), fields, `${name} field list drifted from the factory`);
  }
});

test('API_CONTRACTS.md states the dispatch gating signature and the arg-validation requirement', () => {
  assert.equal(doc.includes('dispatchBlockers(schema, env)'), true);
  assert.equal(doc.includes('validateToolArgs(schema, args)'), true);
  assert.match(doc, /does not look at call arguments/);
});
