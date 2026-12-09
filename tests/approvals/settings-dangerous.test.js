// The switch a person can reach: the settings surface owns the dangerous-tools key, turning it on stores the exact word the
// decision rule looks for, turning it off removes the key rather than storing a "no" that a future rule might read as yes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsSurface } from '../../packages/approvals/settings.js';
import { DANGER_KEY, DANGER_OPT_OUT, decide, DEFAULT_PRESET } from '../../packages/approvals/preset.js';

function memStore(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    raw: m,
  };
}

test('a fresh profile has the dangerous tools off, and the surface says so', () => {
  const store = memStore();
  const s = createSettingsSurface({ store });
  assert.equal(s.dangerous(), false);
  assert.equal(store.getItem(DANGER_KEY), null);
});

test('turning it on writes the exact opt-out word and the decision rule then allows the tool', () => {
  const store = memStore();
  const s = createSettingsSurface({ store });
  const r = s.setDangerous(true);
  assert.equal(r.ok, true);
  assert.equal(r.dangerous, true);
  assert.equal(store.getItem(DANGER_KEY), DANGER_OPT_OUT, 'the stored value is the word the rule reads, not "true" or 1');
  const call = decide({ record: { id: 'pc.exec', tier: 'pc', risk: 'run', spends: false }, call: { toolId: 'pc.exec', args: {} }, preset: DEFAULT_PRESET, dangerousOptOut: true });
  assert.notEqual(call.decision, 'deny', 'with the opt-out written, the dangerous tool is no longer refused by the default preset');
});

test('turning it off removes the key instead of storing a no', () => {
  const store = memStore({ [DANGER_KEY]: DANGER_OPT_OUT });
  const s = createSettingsSurface({ store });
  assert.equal(s.dangerous(), true);
  const r = s.setDangerous(false);
  assert.equal(r.ok, true);
  assert.equal(r.dangerous, false);
  assert.equal(store.getItem(DANGER_KEY), null, 'no leftover value that another rule could read as permission');
  const call = decide({ record: { id: 'pc.exec', tier: 'pc', risk: 'run', spends: false }, call: { toolId: 'pc.exec', args: {} }, preset: DEFAULT_PRESET, dangerousOptOut: false });
  assert.equal(call.decision, 'deny', 'back to the shipped default');
});

test('anything that is not exactly true turns it off, and a store that refuses the write is reported', () => {
  const store = memStore();
  const s = createSettingsSurface({ store });
  s.setDangerous(true);
  s.setDangerous('yes');
  assert.equal(store.getItem(DANGER_KEY), null, 'only the boolean true turns it on');
  const broken = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  const s2 = createSettingsSurface({ store: broken });
  const r = s2.setDangerous(true);
  assert.equal(r.ok, false);
  assert.equal(r.dangerous, false, 'a write that did not happen is not reported as on');
});
