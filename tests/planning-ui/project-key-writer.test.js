// tests/planning-ui/project-key-writer.test.js
// Plan state is a project key. When the panel saves it, the write has to go through the one writer every project key goes through,
// or the saved copy never learns about it and a restore brings back a plan that is older than the one the person had.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountPlanningPanel } from '../../packages/planning-ui/browser-entry.js';

function fakeDoc() {
  const host = { appendChild() {}, insertBefore() {}, querySelector() { return null; }, children: [], style: {} };
  const mk = () => ({ style: {}, children: [], appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, setAttribute() {}, classList: { add() {}, remove() {} } });
  return { querySelector: (s) => (s === '#plan-host' || s === '#t-plan' ? host : null), createElement: mk, createTextNode: (t) => ({ textContent: t }), body: mk() };
}

test('a saved plan change reaches the writer that feeds the saved copy, under the plan key', () => {
  const written = [];
  const data = new Map();
  const Forge = { state: { files: {} }, storage: { writeText: (k, v) => { written.push(k); data.set(k, v); return true; } } };
  const win = { localStorage: { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, v); written.push(`DIRECT:${k}`); } } };
  let mounted;
  try { mounted = mountPlanningPanel({ window: win, document: fakeDoc(), Forge }); } catch (e) { assert.fail(`the panel did not mount in the fake page: ${e.message}`); }
  assert.ok(mounted && mounted.controller, 'mounted');
  mounted.controller.setTitle('A plan');
  assert.ok(written.includes('forge.v6.planning'), 'the plan key went through the one writer');
  assert.ok(!written.some((k) => k.startsWith('DIRECT:')), 'no direct localStorage write for the plan key');
});

test('a write that does not land is still reported by the panel, not swallowed by the writer', () => {
  const Forge = { state: { files: {} }, storage: { writeText: () => false } };
  const win = { localStorage: { getItem: () => null, setItem() {} } };
  const mounted = mountPlanningPanel({ window: win, document: fakeDoc(), Forge });
  mounted.controller.setTitle('A plan');
  assert.match(JSON.stringify(mounted.controller.view()), /not accepting writes|in memory only/);
});
