// D3: three Forge.state fields were written and never read. Each was a mirror of a local variable in the same file, so deleting
// the mirror changes nothing the app does; what it changes is that the state table stops claiming keys nobody owns. This pins
// both halves: the writes are gone, and the one visible thing that looked like it needed the mirror (the status line's "Run:"
// text) is driven by the local variable, so it keeps working.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scan } from '../../scripts/state-write-scan.mjs';

const keys = [
  { file: 'app5.js', target: 'run' },
  { file: 'app9.js', target: 'heldPatch' },
  { file: 'app12.js', target: 'modelStats' },
];

test('the three write-only Forge.state mirrors are gone from the scanned sources', () => {
  const found = scan().filter((e) => keys.some((k) => k.file === e.file && k.target === e.target));
  assert.deepEqual(found.map((e) => `${e.file}|${e.kind}|${e.target}`), [], 'no write to a mirror that nothing reads');
});

test('the Run: line is driven by the local run state, not by the mirror that was removed', () => {
  const app5 = readFileSync(new URL('../../app5.js', import.meta.url), 'utf8');
  assert.match(app5, /function runLight\(\)\{const s=run\?run\.state:'idle'/, 'the line reads the local run state');
  assert.doesNotMatch(app5, /Forge\.state\.run\b/, 'and the mirror is not coming back through another name');
  const app9 = readFileSync(new URL('../../app9.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app9, /Forge\.state\.heldPatch\b/, 'the held patch stays a local');
  const app12 = readFileSync(new URL('../../app12.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app12, /Forge\.state\.modelStats\b/, 'the routing stats stay a local');
});
