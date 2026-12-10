// D2: the page probe. A website now has something to run: the written page is loaded in a browser, its errors are collected,
// and the references it names must exist in the project before anything claims a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { referencesOf, missingReferences, pageProbe, gateCheckResult, withErrorCollector } from '../../packages/quality/page-probe.js';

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
  // Only a probe that ran and failed is a FAILURE TO FIX. A probe that could not run measured nothing, so it is not a failure
  // the loop may spend model calls on: it is inconclusive (or not-run when there was nothing to run at all).
  assert.equal(gateCheckResult({ state: 'fail', line: 'index.html asks for app.js' }).state, 'fail');
  assert.equal(gateCheckResult({ state: 'unavailable', line: 'no browser' }).state, 'inconclusive');
  assert.equal(gateCheckResult({ state: 'none', line: 'nothing could be run' }).state, 'not-run');
  assert.equal(gateCheckResult({}).state, 'inconclusive');
  assert.equal(gateCheckResult(null).state, 'inconclusive');
  for (const probe of [{ state: 'fail', line: 'index.html asks for app.js' }, { state: 'unavailable', line: 'no browser' }, {}, null]) {
    const r = gateCheckResult(probe);
    assert.notEqual(r.state, 'pass', `${JSON.stringify(probe)} is not a pass`);
    assert.equal(r.exitCode, 1);
    assert.equal(r.reason.length > 0, true, 'and it still carries a reason');
  }
});

// The failures travel with the result: the loop names them and the proposer sends them to the model. Without them the model is
// asked to fix a page it is never told is broken where.
test('page probe: a failed gate result carries the failures the loop and the proposer read', () => {
  const missing = gateCheckResult({ state: 'fail', line: 'index.html asks for app.js, which is not in the project.', missing: ['app.js'], errors: [] });
  assert.deepEqual(missing.failures.map((f) => f.id), ['p6:missing:app.js']);
  assert.match(missing.failures[0].line, /app\.js/);
  const errors = gateCheckResult({ state: 'fail', line: 'the page failed', missing: [], errors: ['app.js:1 Uncaught ReferenceError: x is not defined'] });
  assert.deepEqual(errors.failures.map((f) => f.id), ['p6:page-error:1']);
  assert.match(errors.failures[0].line, /ReferenceError/);
  assert.equal(gateCheckResult({ state: 'pass', line: 'clean' }).failures.length, 0, 'a pass carries no failures');
});

// The collector has to run BEFORE anything the page can run, and it must not put the document into quirks mode: a script in
// front of the doctype would, and the page would then be measured in a mode nobody ships.
test('page probe: the error collector goes in front of the page\'s own scripts, and after the doctype', () => {
  const withHead = withErrorCollector('<!doctype html><html><head><title>t</title></head><body><script src="app.js"></script></body></html>');
  assert.ok(withHead.indexOf('__forgePageProbe') < withHead.indexOf('app.js'), 'the collector is before the page script');
  assert.ok(withHead.indexOf('__forgePageProbe') > withHead.indexOf('<head>'), 'and inside the head, after it opens');
  assert.ok(withHead.startsWith('<!doctype html>'), 'the doctype is still first');
  const noHead = withErrorCollector('<!doctype html><html><body><script src="app.js"></script></body></html>');
  assert.ok(noHead.indexOf('__forgePageProbe') < noHead.indexOf('app.js'), 'with no head it still comes first');
  assert.ok(noHead.startsWith('<!doctype html>'), 'and the doctype is still first there too');
  const bare = withErrorCollector('<p>hi</p>');
  assert.ok(bare.startsWith('<script>'), 'a document with nothing to put it behind gets it at the front');
});
