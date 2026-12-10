// The quality and delivery card (app9.js). What is under test is the shipped model, cut out of the real file by its own
// markers: it is pure, so the test reads what a person would see without a browser. What it does not cover: the drawing
// itself (the drawer needs a DOM) and the button's click, which is the existing #dl handler.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(path.join(process.cwd(), 'app9.js'), 'utf8');
const start = src.indexOf('function qualityCard(inp){');
const end = src.indexOf('// ---- the card on the page');
assert.ok(start >= 0 && end > start, 'app9.js still holds the quality card model where this test expects it');
const qualityCard = new Function(src.slice(start, end) + '\nreturn qualityCard;')();

const files = { 'index.html': '<h1>a</h1>', 'app.js': 'x()' };

test('nothing was run: the card says so instead of calling it a pass', () => {
  const m = qualityCard({ ran: 'none', beh: null, files, errs: [], checked: true });
  assert.equal(m.state, 'syntax-only');
  assert.match(m.head, /Only the syntax was checked/);
  assert.equal(m.checked[1].state, 'skipped', 'the project line is marked not run, not done');
  assert.equal(m.files, 2);
  assert.match(m.deliver.note, /2 files/);
});

test('a gate that ran clean is a pass, and the head keeps the limit in it', () => {
  const m = qualityCard({ ran: 'runtime', beh: { state: 'pass' }, files, errs: [] });
  assert.equal(m.state, 'passed');
  assert.match(m.head, /not a check that it does what you asked/);
  assert.equal(m.checked[1].state, 'done');
  assert.equal(m.checked[2].state, 'done');
});

test('a page that failed to load is a failure, and the page line is what the card shows', () => {
  const m = qualityCard({ ran: 'runtime', beh: { state: 'fail', line: 'index.html asks for missing.js, which is not in the project' }, files, errs: [] });
  assert.equal(m.state, 'failed');
  assert.equal(m.checked[2].state, 'failed');
  assert.match(m.failure, /missing\.js/);
});

test('gate errors fail the card and the first one is the line a person reads', () => {
  const m = qualityCard({ ran: 'none', beh: null, files, errs: ['app.js: JavaScript syntax error (unexpected token)'] });
  assert.equal(m.state, 'failed');
  assert.match(m.failure, /syntax error/);
  assert.match(m.head, /did not pass its check/);
});

test('before the first check the card says nothing has been checked, not that the syntax was', () => {
  const m = qualityCard({ ran: 'none', beh: null, files: {}, errs: [], checked: false });
  assert.equal(m.state, 'not-run');
  assert.match(m.head, /Nothing has been checked yet/);
  assert.equal(m.checked[0].state, 'skipped', 'the syntax line is not a tick before anything ran');
  assert.equal(m.checked[1].state, 'skipped');
});

test('an empty project has nothing to hand over and the card says that', () => {
  const m = qualityCard({ ran: 'none', beh: null, files: {}, errs: [], checked: false });
  assert.equal(m.files, 0);
  assert.match(m.deliver.note, /nothing to hand over yet/);
  assert.equal(m.deliver.label, 'Download the project (.zip)');
});
