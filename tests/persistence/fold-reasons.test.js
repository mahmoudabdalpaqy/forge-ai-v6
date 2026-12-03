// Every reason the fold can hand a caller has a sentence in both languages, and the runtime guard refuses one that is not in the table.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FOLD_REASONS, assertFoldReasons } from '../../packages/persistence/snapshot-fold.js';
import { shellT } from '../../packages/tool-runtime/shell.js';

test('every fold reason has an ar and an en sentence, with no code, key name or Latin digit in it', () => {
  for (const lang of ['ar', 'en']) for (const code of Object.keys(FOLD_REASONS)) {
    const k = `shell.fold.reason.${code}`;
    const v = shellT(lang, k);
    assert.ok(v && v !== k && v.length > 15, `${lang}: ${code} has no sentence`);
    assert.equal(/forge\.|\.js\b|undefined|null|E_[A-Z]|fold:|[0-9]/.test(v), false, `${lang} ${code}: ${v}`);
  }
});

test('the guard throws on a reason that is not in the table, on a missing reason and on a state mismatch; table reasons pass', () => {
  assert.throws(() => assertFoldReasons({ state: 'refused', reason: 'made-up' }, 'x'), /not in FOLD_REASONS/);
  assert.throws(() => assertFoldReasons({ state: 'refused' }, 'x'), /not in FOLD_REASONS/);
  assert.throws(() => assertFoldReasons({ state: 'refused', reason: ['not', 'there'].join('-') }, 'x'), /not in FOLD_REASONS/);
  assert.throws(() => assertFoldReasons({ state: 'blocked', reason: 'cutover-failed' }, 'x'), /not in FOLD_REASONS/);
  assert.throws(() => assertFoldReasons({ state: 'refused', reason: 'toString' }, 'x'), /not in FOLD_REASONS/);
  for (const [r, st] of Object.entries(FOLD_REASONS)) assert.doesNotThrow(() => assertFoldReasons({ state: st, reason: r }, 'x'));
  assert.doesNotThrow(() => assertFoldReasons({ state: 'done', note: 'deleted' }, 'x'));
});

test('convention check only (the guard above is the proof): every quoted reason literal in snapshot-fold.js is in the table', () => {
  const src = fs.readFileSync(new URL('../../packages/persistence/snapshot-fold.js', import.meta.url), 'utf8');
  const lits = [...src.matchAll(/state: '(?:refused|blocked|unstable)', reason: '([a-z:-]+)'/g)].map((m) => m[1]);
  assert.ok(lits.length >= 15, `found ${lits.length}`);
  for (const l of lits) assert.ok(l in FOLD_REASONS, `${l} is returned but not in FOLD_REASONS`);
});

test('convention check only: runFold and abortFold are the guarded wrappers (no behaviour can show an unwired guard while every reachable reason is in the table)', () => {
  const src = fs.readFileSync(new URL('../../packages/persistence/snapshot-fold.js', import.meta.url), 'utf8');
  assert.match(src, /export async function runFold\(input\) \{ return assertFoldReasons\(await runFoldRaw\(input\), 'runFold'\); \}/);
  assert.match(src, /export async function abortFold\(input\) \{ return assertFoldReasons\(await abortFoldRaw\(input\), 'abortFold'\); \}/);
});
