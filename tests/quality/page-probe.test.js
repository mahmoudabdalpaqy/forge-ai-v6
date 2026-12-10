// D2: the page probe. A website now has something to run: the written page is loaded in a browser, its errors are collected,
// and the references it names must exist in the project before anything claims a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { referencesOf, missingReferences, pageProbe, gateCheckResult } from '../../packages/quality/page-probe.js';

const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head>
<body><h1>Bakery</h1><script src="app.js"></script></body></html>`;
const FILES = { 'index.html': PAGE, 'styles.css': 'body{margin:0}', 'app.js': 'console.log("hi")' };

test('page probe: the references a page names are read in document order', () => {
  const refs = referencesOf(PAGE);
  assert.deepEqual(refs, [{ kind: 'stylesheet', path: 'styles.css' }, { kind: 'script', path: 'app.js' }]);
  assert.deepEqual(referencesOf('<link rel="icon" href="favicon.ico"><p>no script</p>'), []);
});

test('page probe: a reference the project does not hold is a failure that names it', async () => {
  const broken = { 'index.html': PAGE, 'styles.css': 'body{}' };
  assert.deepEqual(missingReferences(broken, referencesOf(PAGE)), ['app.js']);
  const r = await pageProbe(broken, { load: async () => [] });
  assert.equal(r.state, 'fail');
  assert.match(r.line, /app\.js/);
  assert.equal(/passed/i.test(r.line), false);
});

test('page probe: a page that loads clean passes with the caveat, and errors are named when it does not', async () => {
  const ok = await pageProbe(FILES, { load: async () => [] });
  assert.equal(ok.state, 'pass');
  assert.match(ok.line, /not a check that it does what you asked/);
  const bad = await pageProbe(FILES, { load: async () => ['Uncaught ReferenceError: x is not defined'] });
  assert.equal(bad.state, 'fail');
  assert.match(bad.line, /ReferenceError/);
  const ar = await pageProbe(FILES, { lang: 'ar', load: async () => ['خطأ'] });
  assert.equal(ar.state, 'fail');
  assert.match(ar.line, /فشلت الصفحة/);
});

test('page probe: no loader means a stated gap, and a project with no page falls back to the gate\'s own probe', async () => {
  const noLoader = await pageProbe(FILES, {});
  assert.equal(noLoader.state, 'unavailable');
  assert.match(noLoader.line, /no browser is available/);
  const notASite = await pageProbe({ 'notes.txt': 'hello' }, {});
  assert.equal(notASite.state, 'none');
  assert.match(notASite.line, /nothing could be run/);
});

test('page probe: its result is a check result the loop can read, and only a pass can say pass', () => {
  const pass = gateCheckResult({ state: 'pass', line: 'loaded clean' });
  assert.equal(pass.state, 'pass');
  assert.equal(pass.exitCode, 0);
  assert.equal(pass.counts.failed, 0);
  for (const probe of [{ state: 'fail', line: 'index.html asks for app.js' }, { state: 'unavailable', line: 'no browser' }, { state: 'none', line: 'nothing could be run' }, {}, null]) {
    const r = gateCheckResult(probe);
    assert.equal(r.state, 'fail', `${JSON.stringify(probe)} is not a pass`);
    assert.equal(r.exitCode, 1);
    assert.equal(r.reason.length > 0, true, 'and it still carries a reason');
  }
});
