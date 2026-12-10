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

test('guarded(raw, name) is the guard by construction: a fake raw with a bad reason throws, a table reason and a plain done pass through unchanged', async () => {
  const { guarded } = await import('../../packages/persistence/snapshot-fold.js');
  await assert.rejects(guarded(async () => ({ state: 'refused', reason: 'made-up' }), 'fake')({}), /not in FOLD_REASONS/);
  await assert.rejects(guarded(async () => ({ state: 'blocked', reason: 'cutover-failed' }), 'fake')({}), /not in FOLD_REASONS/);
  const seen = []; const ok = { state: 'refused', reason: 'old-gone' };
  assert.equal(await guarded(async (i) => { seen.push(i); return ok; }, 'fake')('in'), ok);
  assert.deepEqual(seen, ['in']);
});

test('the three exports are built by guarded(): the source has no other way to export runFold, abortFold or resetFold (convention check; the factory test above is the proof)', () => {
  const src = fs.readFileSync(new URL('../../packages/persistence/snapshot-fold.js', import.meta.url), 'utf8');
  for (const [n, raw] of [['runFold', 'runFoldRaw'], ['abortFold', 'abortFoldRaw'], ['resetFold', 'resetFoldRaw']]) assert.match(src, new RegExp(`export const ${n} = guarded\\(${raw}, '${n}'\\);`));
});

test('the reverse: every shell.fold.reason.* key belongs to a code in FOLD_REASONS', () => {
  // The table lives in shell-strings.js since the split and in shell.js before it; reading both means this scan
  // holds either way and does not have to change with the file layout.
  const src = [fs.readFileSync(new URL('../../packages/tool-runtime/shell.js', import.meta.url), 'utf8'),
    fs.readFileSync(new URL('../../packages/tool-runtime/shell-strings.js', import.meta.url), 'utf8')].join('\n');
  const keys = [...new Set([...src.matchAll(/'shell\.fold\.reason\.([^']+)'/g)].map((m) => m[1]))];
  assert.equal(keys.length, Object.keys(FOLD_REASONS).length, 'every code has a key and every key a code');
  assert.ok(keys.length >= 15, `found ${keys.length}`);
  for (const k of keys) assert.ok(k in FOLD_REASONS, `${k} has a sentence but is not a reason`);
});
