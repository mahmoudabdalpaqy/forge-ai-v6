// The contract doc is not prose that drifts: every error code, event, facade
// method and owned state key must appear in docs/API_CONTRACTS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ERROR_CODES, EVENTS } from '../../packages/contracts/index.js';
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
