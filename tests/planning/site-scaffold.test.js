// D2: the file half of the website scenario. A description becomes a plain map of path to contents, which is the shape the
// editor's file map holds, so the files a handoff hashes and the files the quality gate checks are the same bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scaffoldSite } from '../../packages/planning/site-scaffold.js';

test('D2: a description becomes three files with a real entry page', () => {
  const site = scaffoldSite('A bakery site with a menu and hours');
  assert.deepEqual(site.names, ['index.html', 'styles.css', 'app.js']);
  assert.equal(site.entry, 'index.html');
  assert.ok(site.files['index.html'].includes('<title>A bakery site with a menu and hours</title>'));
  assert.ok(site.files['index.html'].includes('<link rel="stylesheet" href="styles.css">'));
  assert.ok(site.files['index.html'].includes('<script src="app.js"></script>'));
  assert.ok(site.files['styles.css'].includes('--accent'));
  assert.match(site.files['app.js'], /data-site/);
  // Every file ends with a newline, so a diff of a written file is a diff of its content and not of its last byte.
  for (const name of site.names) assert.ok(site.files[name].endsWith('\n'), name + ' ends with a newline');
});

test('D2: the same description gives the same bytes, and nothing from it can break out of the page', () => {
  const a = scaffoldSite('Cafe with hours');
  const b = scaffoldSite('Cafe with hours');
  assert.deepEqual(a, b, 'the builder is a function of its argument, so a run can be repeated');
  const nasty = scaffoldSite('</title><script>alert(1)</script> & "quotes"');
  assert.equal(nasty.files['index.html'].includes('<script>alert(1)</script>'), false, 'the description is escaped, not pasted');
  assert.ok(nasty.files['index.html'].includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(nasty.files['index.html'].includes('&amp;'));
});

test('D2: an empty or huge description still yields a page that says something true', () => {
  const empty = scaffoldSite('');
  assert.ok(empty.files['index.html'].includes('<title>A new page</title>'));
  assert.ok(empty.files['app.js'].includes('"site"'), 'an empty description still gets a stable slug, not an empty one');
  const long = scaffoldSite('x'.repeat(400));
  const title = long.files['index.html'].match(/<title>([^<]*)<\/title>/)[1];
  assert.ok(title.length <= 80, 'a title longer than the tab can show is cut: ' + title.length);
  assert.ok(title.endsWith('...'));
  const lines = scaffoldSite('first line\nsecond line');
  assert.ok(lines.files['index.html'].includes('<title>first line second line</title>'), 'a newline in a title is collapsed');
});
