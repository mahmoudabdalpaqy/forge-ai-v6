// The project map has two access paths: Forge.state.getFiles(), which returns the live map, and
// Forge.state.files, a mirror that app.js and editor/editor-state.js keep in step. Only one of them is
// the project. The mirror goes stale whenever a write lands through a path that does not move it, and
// the failure is silent: the next save() writes back the older map (brain/brains-ui.js carries the
// comment describing exactly that bug). Brains read the project, so they go through getFiles().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const BRAIN_DIR = path.resolve(import.meta.dirname, '..', '..', 'brain');

/** Source with comments removed, so a comment that names the mirror does not read as a use of it. */
function code(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** The scan, separated so the test can prove it catches a real offender instead of trusting itself. */
function mirrorReads(source) {
  const hits = [];
  source.split('\n').forEach((line, i) => {
    if (/state\s*\.\s*files/.test(line)) hits.push(i + 1);
  });
  return hits;
}

test('the mirror scan catches a real read, so a clean result means something', () => {
  assert.deepEqual(mirrorReads("const fm = Forge.state.files || {};"), [1]);
  assert.deepEqual(mirrorReads("const fm = (Forge.state && Forge.state.files) || {};"), [1]);
  assert.deepEqual(mirrorReads("// in step with Forge.state.files.\nconst fm = Forge.state.getFiles() || {};"), [1],
    'the raw scan flags a comment, which is why code() strips them first');
  assert.deepEqual(mirrorReads('const fm = Forge.state.getFiles() || {};'), []);
});

test('no brain file reads the project map through the mirror', () => {
  const offenders = [];
  for (const name of fs.readdirSync(BRAIN_DIR).filter(n => n.endsWith('.js')).sort()) {
    const file = path.join(BRAIN_DIR, name);
    for (const line of mirrorReads(code(file))) offenders.push(`${name}:${line}`);
  }
  assert.deepEqual(offenders, [], 'brain files must read the project through Forge.state.getFiles(), not Forge.state.files');
});

test('a commented mention of the mirror does not fail the guard', () => {
  const withComment = code(path.join(BRAIN_DIR, 'brains-ui.js'));
  assert.match(withComment, /replaceFiles/, 'the file that carries the explanation is still scanned');
  assert.deepEqual(mirrorReads(withComment), [], 'and its comment about the mirror is stripped before the scan');
});
