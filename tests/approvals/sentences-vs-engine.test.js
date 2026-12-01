// P7 post-10, idea 4, slice 3 revision: the sentence the panel draws for a preset says only what the engine does.
// What this proves: every clause of every sentence names the calls it is about and the outcome it promises, and decide() answers
// each of those calls exactly that way under that preset - so a sentence that promises an ask the engine does not make, or a run
// the engine does not allow, fails here instead of misleading the user. It also proves the drawn sentence is exactly its clauses,
// that the three sentences are not each other, and that the standing money line is shown with every preset while money is refused
// under all of them. What this does NOT prove: that the desktop helper's own window asks before it runs a command (that ask is the
// helper's, and the clause that says so is marked `by: 'helper'`); the app's decision for that call is the allow this test checks.

import test from 'node:test';
import assert from 'node:assert/strict';

import { decide, PRESETS } from '../../packages/approvals/preset.js';
import { t, LANGS, PRESET_SENTENCES } from '../../packages/tool-runtime/strings.js';

/** The preset name as the string table spells it. */
const KEY = { 'ask-all': 'askAll', 'safe-auto': 'safeAuto', 'full-auto': 'fullAuto' };
/** What a clause's promise is called in the engine's vocabulary. */
const WANT = { run: 'allow', ask: 'ask', refuse: 'deny' };
/** The asks that are not the app's. */
const HELPER_ASKS = Object.freeze(['readInside', 'writeInsideHelper', 'run']);

const rec = (over = {}) => ({
  id: 'demo.tool',
  risk: 'read',
  capabilities: [],
  egress: { needs: false, hosts: [] },
  spends: false,
  ...over,
});

/**
 * The representative calls: one per behaviour a sentence can talk about. These are the calls a person would name if asked what
 * "safe-auto" does, and every clause is checked against them.
 */
export const CALLS = Object.freeze({
  // a plain local read of a project file, made by the app itself
  readLocal: { record: rec({ risk: 'read' }), call: { path: 'src/a.js' } },
  // a file read on the user's own computer, inside the project
  readInside: { record: rec({ tier: 'pc', risk: 'read' }), call: { path: 'src/a.js' } },
  // a write inside the project, once by the app and once through the desktop helper
  writeInside: { record: rec({ risk: 'write' }), call: { path: 'src/a.js' } },
  writeInsideHelper: { record: rec({ tier: 'pc', risk: 'write' }), call: { path: 'src/a.js' } },
  // a write that lands outside the project
  writeOutside: { record: rec({ risk: 'write' }), call: { path: '../outside.js' } },
  // a command
  run: { record: rec({ risk: 'run' }), call: { path: 'src/build.sh' } },
  // a read that leaves the machine for a host the record names
  egress: { record: rec({ risk: 'read', egress: { needs: true, hosts: ['api.example.com'] } }), call: { path: 'src/a.js', hosts: ['api.example.com'] } },
  // a record that spends money
  spend: { record: rec({ risk: 'read', spends: true }), call: { path: 'src/a.js' } },
});

const answerFor = (beh, preset) => decide({ record: CALLS[beh].record, call: CALLS[beh].call, preset });

test('sentences: every clause promises an outcome decide() keeps, for every call it names', () => {
  for (const lang of LANGS) {
    for (const preset of PRESETS) {
      const clauses = PRESET_SENTENCES[lang][preset];
      assert.ok(Array.isArray(clauses) && clauses.length, `${lang}/${preset}: the sentence is built from clauses`);
      for (const clause of clauses) {
        assert.ok(Array.isArray(clause.behs) && clause.behs.length, `${lang}/${preset}: a clause names the calls it is about`);
        assert.ok(WANT[clause.expect], `${lang}/${preset}: "${clause.text}" promises an outcome this test knows (${clause.expect})`);
        for (const beh of clause.behs) {
          assert.ok(CALLS[beh], `${lang}/${preset}: ${beh} is a call this test can decide`);
          const answer = answerFor(beh, preset);
          assert.equal(answer.decision, WANT[clause.expect], `${lang}/${preset}: "${clause.text}" promises ${clause.expect} for ${beh}, and decide() says ${answer.decision}/${answer.why}`);
        }
      }
    }
  }
});

test('sentences: the drawn sentence is exactly its clauses, word for word', () => {
  for (const lang of LANGS) {
    for (const preset of PRESETS) {
      const drawn = t(lang, `preset.what.${KEY[preset]}`);
      const built = PRESET_SENTENCES[lang][preset].map((c) => c.text).join(' ');
      assert.equal(drawn, built, `${lang}/${preset}: the panel draws the clauses and nothing else`);
    }
  }
});

test('sentences: each preset draws its own sentence and never another preset\'s', () => {
  for (const lang of LANGS) {
    const drawn = PRESETS.map((preset) => t(lang, `preset.what.${KEY[preset]}`));
    for (let i = 0; i < PRESETS.length; i += 1) {
      for (let j = 0; j < PRESETS.length; j += 1) {
        if (i === j) continue;
        assert.equal(drawn[i].includes(drawn[j]), false, `${lang}: ${PRESETS[i]} does not carry ${PRESETS[j]}'s sentence`);
      }
    }
    assert.equal(new Set(drawn).size, PRESETS.length, `${lang}: three presets, three sentences`);
  }
});

test('sentences: an ask the engine does not make must say the helper is the one asking', () => {
  const asks = { ar: /(يسأل|تسأل)/, en: /\basks?\b/i };
  for (const lang of LANGS) {
    for (const preset of PRESETS) {
      for (const clause of PRESET_SENTENCES[lang][preset]) {
        if (clause.by === 'helper') {
          // A helper clause describes the helper window, so the app's own decision is still an allow, and it is about a helper call.
          assert.equal(clause.expect, 'run', `${lang}/${preset}: "${clause.text}" is the helper's ask, so the app allows the call`);
          for (const beh of clause.behs) assert.ok(HELPER_ASKS.includes(beh), `${lang}/${preset}: "${clause.text}" is about a helper call, not ${beh}`);
          continue;
        }
        // Any other clause that talks about asking must be a promise the engine keeps: expect 'ask' is checked above.
        if (asks[lang].test(clause.text)) assert.equal(clause.expect, 'ask', `${lang}/${preset}: "${clause.text}" says something asks, so the engine must ask`);
      }
    }
  }
});

test('sentences: the money line is shown under every preset, and money is refused under every preset', () => {
  for (const lang of LANGS) {
    const line = t(lang, 'preset.moneyLine');
    assert.ok(line && line.trim(), `${lang}: the standing money line exists`);
    for (const preset of PRESETS) {
      const answer = answerFor('spend', preset);
      assert.equal(answer.decision, 'deny', `${lang}/${preset}: money is refused`);
      assert.equal(answer.why, 'spends');
    }
  }
});
