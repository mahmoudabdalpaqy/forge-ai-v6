// tests/persistence/copy-status-ui.test.js
// The Settings line says what is true and has no control: nothing here can be flipped, because there is nothing to choose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderCopyStatus, copyTime } from '../../packages/persistence/copy-status-ui.js';
import { shellT } from '../../packages/tool-runtime/shell.js';

function fakeDoc() {
  const mk = (tag) => ({ tag, id: '', className: '', textContent: '', children: [], appendChild(c) { this.children.push(c); return c; } });
  return { createElement: mk };
}
const t = (lang) => (k, p) => shellT(lang, k, p);

test('a verified copy: the line names the time and what the copy is for, and nothing in the block is a control', () => {
  const box = fakeDoc().createElement('div');
  const doc = fakeDoc();
  const node = renderCopyStatus({ doc, box, t: t('en'), lang: 'en', status: { verified: true, at: Date.UTC(2026, 11, 2, 18, 30) } });
  assert.equal(node.id, 'copy-status');
  const all = JSON.stringify(node);
  assert.ok(!/input|button|checkbox/.test(all), 'no control');
  const line = node.children[1].textContent;
  assert.match(line, /verified copy/);
  assert.match(line, /brings your project back/);
  assert.ok(!/\{time\}/.test(line), 'the time is filled in');
});

test('an unverified copy says it will not be used, and no status draws nothing', () => {
  const doc = fakeDoc();
  const box = doc.createElement('div');
  const node = renderCopyStatus({ doc, box, t: t('ar'), lang: 'ar', status: { verified: false, at: null } });
  assert.equal(node.children[1].textContent, shellT('ar', 'shell.copy.bad'));
  assert.equal(renderCopyStatus({ doc, box, t: t('ar'), lang: 'ar', status: null }), null);
});

test('a time that is not a time is left out rather than printed as garbage', () => {
  assert.equal(copyTime('nope', 'en'), '');
  assert.equal(copyTime(null, 'ar'), '');
});

test('a project missing part of itself: the copy is said to exist, not to be used, and to be left alone, in both languages', () => {
  for (const lang of ['ar', 'en']) {
    const doc = fakeDoc();
    const node = renderCopyStatus({ doc, box: doc.createElement('div'), t: t(lang), lang, status: { verified: false, at: 5, reason: 'raw-partial' } });
    assert.equal(node.children[1].textContent, shellT(lang, 'shell.copy.partial'));
    assert.notEqual(node.children[1].textContent, shellT(lang, 'shell.copy.bad'), 'a decision to protect work is not worded as a failure');
  }
  assert.match(shellT('en', 'shell.copy.partial'), /missing part of itself/);
  assert.match(shellT('en', 'shell.copy.partial'), /left alone, so nothing you deleted comes back/);
});

test('English writes the date out: 2 December 2026, 8:28 pm, never 02/12/2026', () => {
  const at = Date.UTC(2026, 11, 2, 18, 28);
  assert.equal(copyTime(at, 'en', 'Africa/Cairo'), '2 December 2026, 8:28 pm');
  assert.ok(!/\d{1,2}\/\d{1,2}\/\d{2,4}/.test(copyTime(at, 'en', 'Africa/Cairo')));
  assert.match(copyTime(at, 'ar', 'Africa/Cairo'), /٢٠٢٦/);
});

test('a project that is ahead of an intact saved copy is worded as older, never as a failed check', () => {
  for (const lang of ['ar', 'en']) {
    for (const reason of ['marker-stale', 'raw-has-new-key', 'raw-has-family-key']) {
      const doc = fakeDoc();
      const node = renderCopyStatus({ doc, box: doc.createElement('div'), t: t(lang), lang, status: { verified: false, at: null, reason } });
      assert.equal(node.children[1].textContent, shellT(lang, 'shell.copy.behind'), `${lang} ${reason}`);
    }
    const doc = fakeDoc();
    const real = renderCopyStatus({ doc, box: doc.createElement('div'), t: t(lang), lang, status: { verified: false, at: null, reason: 'store-mismatch' } });
    assert.equal(real.children[1].textContent, shellT(lang, 'shell.copy.bad'), 'a copy that failed a check still says so');
  }
});
