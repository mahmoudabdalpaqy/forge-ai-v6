import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { Forge: { modules: { register() {} } } };
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync('core/forge-engine.js', 'utf8'), ctx);
const E = ctx.Forge.engine;
const J = x => JSON.parse(JSON.stringify(x));
const paths = t => J(E.parseFileBlocks(t).map(f => f.path));

// A model writes the same file block in several shapes. Every shape below is a well-formed answer that names the file, so
// the reply normaliser has to turn it into a file block. Before these tests the only shape it accepted was exactly three
// backticks with nothing after them and no indentation, and anything else became prose, which is how a reply that did name
// its file ends up as "this reply had no files".

test('fence shape: four backticks around a file block still becomes a file', () => {
  const r = E.normalizeReply('Here it is.\n````file:vpn/server.py\nprint(1)\nprint(2)\n````\nDone.');
  assert.deepEqual(paths(r.text), ['vpn/server.py']);
  assert.equal(r.truncated, false);
  assert.match(r.text, /Done\./);
});

test('fence shape: tilde fence around a file block still becomes a file', () => {
  const r = E.normalizeReply('~~~file:vpn/server.py\nprint(1)\nprint(2)\n~~~');
  assert.deepEqual(paths(r.text), ['vpn/server.py']);
});

test('fence shape: a file block indented under a numbered sentence still becomes a file', () => {
  const r = E.normalizeReply('1. Write the server:\n    ```file:vpn/server.py\n    print(1)\n    print(2)\n    ```\n2. Run it.');
  const got = J(E.parseFileBlocks(r.text));
  assert.deepEqual(got.map(f => f.path), ['vpn/server.py']);
  assert.equal(got[0].content, 'print(1)\nprint(2)');
  assert.match(r.text, /2\. Run it\./);
});

test('fence shape: a comment after the path is not part of the path', () => {
  const r = E.normalizeReply('```file:vpn/server.py  # the server\nprint(1)\nprint(2)\n```');
  assert.deepEqual(paths(r.text), ['vpn/server.py']);
});

test('fence shape: a closing fence with text after it does not swallow the rest of the reply', () => {
  const r = E.normalizeReply('```file:vpn/server.py\nprint(1)\nprint(2)\n``` end of file\nThat is all.');
  const got = J(E.parseFileBlocks(r.text));
  assert.deepEqual(got.map(f => f.path), ['vpn/server.py']);
  assert.equal(got[0].content, 'print(1)\nprint(2)');
  assert.match(r.text, /That is all\./);
});
