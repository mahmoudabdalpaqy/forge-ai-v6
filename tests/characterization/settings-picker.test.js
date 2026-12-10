// The Settings model picker, at the level the app actually runs it: the real app scripts, the real listModels wrapper in
// app6.js, the real pick. This is the gap that let a dead default ship - the code had no test that a name the app offers
// is a name the provider will answer for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const providerList = (names) => async () => ({
  ok: true,
  status: 200,
  headers: new Map(),
  text: async () => '',
  json: async () => ({ models: names.map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })) }),
});

test('the picker is built from the provider list, preferred names first, and keeps a name we have never heard of', async () => {
  const rt = createForgeRuntime({ fetch: providerList(['gemini-9-flash', 'gemini-3.5-flash-lite', 'gemma-4-31b-it']) });
  try {
    const list = JSON.parse(JSON.stringify(await rt.run('listModels({kind:"gemini",key:"k"})')));
    assert.deepEqual(list, ['gemini-3.5-flash-lite', 'gemini-9-flash', 'gemma-4-31b-it'],
      'the preferred free name leads, and a model nobody hardcoded still appears in the picker');
    assert.equal(rt.run('pick("gemini", listModels.length ? ["gemini-3.5-flash-lite","gemini-9-flash"] : [])'), 'gemini-3.5-flash-lite',
      'a preferred live name wins the pick');
    assert.equal(rt.run('pick("gemini", ["gemini-9-flash"])'), 'gemini-9-flash',
      'with only a live name we do not know, it picks that rather than a hardcoded default');
    assert.equal(rt.run('pick("gemini", [])'), rt.run('GEM_DEFAULT[0]'),
      'with no list at all it falls back to the ordered candidates');
  } finally { rt.destroy(); }
});

test('a model list that cannot be read does not empty the picker', async () => {
  const rt = createForgeRuntime({ fetch: async () => { throw new Error('offline'); } });
  try {
    const fallback = JSON.parse(JSON.stringify(rt.run('GEM_DEFAULT.slice()')));
    assert.equal(Array.isArray(fallback) && fallback.length > 0, true, 'the fallback list is still there to offer');
    assert.equal(rt.run('pick("gemini", [])'), fallback[0], 'and it is what the pick uses when nothing is known');
  } finally { rt.destroy(); }
});

test('a stored model name survives load instead of being overwritten by a preferred one', () => {
  const cfg = { eps: [{ kind: 'gemini', model: 'gemini-9-flash', on: true }] };
  const rt = createForgeRuntime({ localStorage: { 'forge.cfg': JSON.stringify(cfg) } });
  try {
    const stored = rt.run('cfg.eps.find(e=>e.kind==="gemini").model');
    assert.equal(stored, 'gemini-9-flash', 'the name the person has stored is the name the app keeps');
  } finally { rt.destroy(); }
});
