// Every T.<name> app.js calls must exist on root.ForgeToolRuntime, or the page throws at runtime and the UI
// silently shows nothing. This is the exact failure that blanked the local-model line: app.js called
// T.pickDefaultModel while browser-entry.js never exported it, and no test noticed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
const entry = fs.readFileSync(new URL('../../packages/tool-runtime/browser-entry.js', import.meta.url), 'utf8');

test('every ForgeToolRuntime function app.js calls is exported by browser-entry', () => {
  const called = new Set();
  for (const m of app.matchAll(/\bT\.([A-Za-z_$][\w$]*)/g)) called.add(m[1]);
  assert.ok(called.has('describeLocalModel'), 'the scan found no runtime calls at all: ' + [...called].join(','));
  const frozen = entry.slice(entry.indexOf('root.ForgeToolRuntime'));
  const missing = [...called].filter((name) => !new RegExp('[,{\\s]' + name + '\\s*[,}]').test(frozen));
  assert.deepEqual(missing, [], 'app.js calls these runtime functions that the bundle does not expose: ' + missing.join(', '));
});
