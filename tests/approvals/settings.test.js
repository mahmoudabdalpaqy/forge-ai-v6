// P7 post-10, idea 4, slice 3: the settings surface is the only writer of the preset.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSettingsSurface } from '../../packages/approvals/settings.js';
import { DEFAULT_PRESET, PRESET_KEY, PRESETS } from '../../packages/approvals/preset.js';

function store(initial = {}) {
  const ls = { ...initial };
  return {
    ls,
    getItem: (k) => (k in ls ? ls[k] : null),
    setItem: (k, v) => { ls[k] = String(v); },
  };
}

test('settings: the surface writes the stored key and the engine follows it', () => {
  const s = store();
  const surface = createSettingsSurface({ store: s, now: () => 7 });
  assert.equal(surface.key, PRESET_KEY);
  // The capability stays in the closure: an enumerable property would be a way in for anything that can walk the surface.
  assert.deepEqual(Object.keys(surface).sort(), ['dangerous', 'engine', 'journal', 'key', 'preset', 'set', 'setDangerous'], 'the surface also owns the dangerous-tools switch, and nothing else');
  assert.equal(surface.preset(), DEFAULT_PRESET, 'a fresh profile starts at the shipped default');
  const changed = surface.set('safe-auto');
  assert.equal(changed.ok, true);
  assert.equal(surface.preset(), 'safe-auto');
  assert.equal(s.ls[PRESET_KEY], 'safe-auto', 'the choice is stored under the one key');
  assert.deepEqual(surface.journal().map((j) => [j.from, j.to]), [[DEFAULT_PRESET, 'safe-auto']]);
  // A second surface over the same store reads what the first wrote: the store is the record.
  assert.equal(createSettingsSurface({ store: s }).preset(), 'safe-auto');
});

test('settings: the engine the surface hands out cannot be moved by its holder', () => {
  const surface = createSettingsSurface({ store: store() });
  const engine = surface.engine();
  assert.equal(engine.preset(), DEFAULT_PRESET);
  for (const forged of ['settings', { authority: 'preset-settings' }, undefined]) {
    assert.equal(engine.setPreset('full-auto', forged).ok, false);
  }
  assert.equal(engine.preset(), DEFAULT_PRESET);
  assert.equal(surface.preset(), DEFAULT_PRESET);
});

test('settings: a refused name writes nothing, and the store and the engine never disagree', () => {
  const s = store();
  const surface = createSettingsSurface({ store: s });
  assert.equal(surface.set('everything').ok, false);
  assert.equal(PRESET_KEY in s.ls, false);
  assert.equal(surface.preset(), DEFAULT_PRESET);
});

test('settings: an unreadable store or an unknown stored value is the shipped default', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() {} };
  assert.equal(createSettingsSurface({ store: broken }).preset(), DEFAULT_PRESET);
  assert.equal(createSettingsSurface({ store: store({ [PRESET_KEY]: 'full-auto-please' }) }).preset(), DEFAULT_PRESET);
  for (const preset of PRESETS) {
    assert.equal(createSettingsSurface({ store: store({ [PRESET_KEY]: preset }) }).preset(), preset);
  }
});

test('settings: a store that cannot be written leaves the engine moved and the next load at the old value', () => {
  const readOnly = { getItem: () => null, setItem() { throw new Error('quota'); } };
  const surface = createSettingsSurface({ store: readOnly });
  assert.equal(surface.set('safe-auto').ok, true);
  assert.equal(surface.preset(), 'safe-auto', 'this session keeps the choice it accepted');
  assert.equal(createSettingsSurface({ store: readOnly }).preset(), DEFAULT_PRESET, 'the next load fails closed');
});
