import test from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../../packages/project-intelligence/discovery.js';
import { buildIndex } from '../../packages/project-intelligence/index-builder.js';
import { extract as py } from '../../packages/project-intelligence/parsers/py.js';
import { redact } from '../../packages/project-intelligence/redact.js';
import { createMemoryFs, sha256 } from '../helpers/memory-fs.js';

const SK = 'sk-' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const GH = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const PEM = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxyzsecretmaterial\n-----END RSA PRIVATE KEY-----';
const tree = {
  '.env': `OPENAI_API_KEY=${SK}\nDB_PASSWORD=hunter2hunter2`,
  'keys/id_rsa': PEM,
  'certs/server.pem': PEM,
  'src/app.js': `export function connect() {\n  const apiKey = "${SK}";\n  const gh = '${GH}';\n  return fetch(url, { headers: { token: apiKey } });\n}\n`,
  'src/cloud.py': `AWS_ACCESS = "${AWS}"\ndef upload():\n    password = "correcthorsebattery"\n    return 1\n`,
  'README.md': 'Run the connect function to start the app.',
};

test('secret-leak: planted secrets never appear in the index, symbols or any hit', async () => {
  const d = await discover({ root: '/p', fs: createMemoryFs(tree), hash: sha256 });
  const paths = d.files.map((f) => f.path);
  assert.ok(!paths.includes('.env') && !paths.includes('keys/id_rsa') && !paths.includes('certs/server.pem'));
  const idx = buildIndex(d.files);
  assert.ok(idx.stats.redactions >= 3);
  const secrets = [SK, GH, AWS, 'hunter2hunter2', 'correcthorsebattery', 'MIIEowIBAAKCAQEA', 'secretmaterial'];
  for (const q of ['api key', 'connect', 'password', 'token', 'aws access', 'sk', 'ghp', 'upload', ...secrets]) {
    const dump = JSON.stringify(idx.search(q, { limit: 10, budgetChars: 100000, contextLines: 10 }).hits);
    for (const s of secrets) assert.ok(!dump.includes(s), `leak of ${s.slice(0, 6)} via query ${q}`);
  }
  assert.ok(!JSON.stringify(idx.symbols()).includes(SK));
});

test('redact reports a count and leaves ordinary code intact', () => {
  const r = redact('const total = a + b;\nconst token = "abcdefgh12345678";');
  assert.equal(r.redactions, 1);
  assert.ok(r.text.startsWith('const total = a + b;'));
});

test('python parser: defs, classes, methods, imports', () => {
  const r = py('import os, sys as s\nfrom pkg.mod import (a, b as c)\nclass Foo:\n    def run(self):\n        pass\nasync def go():\n    pass\ndef _hid():\n    pass\n');
  assert.deepEqual(r.imports.map((i) => i.specifier), ['os', 'sys', 'pkg.mod']);
  assert.deepEqual(r.imports[2].names, ['a', 'b']);
  assert.deepEqual(r.symbols.map((s) => [s.name, s.kind, s.line]), [['Foo', 'class', 3], ['run', 'method', 4], ['go', 'function', 6], ['_hid', 'function', 8]]);
  assert.deepEqual(r.exports, ['Foo', 'go']);
});

test('incremental: only changed files are re-parsed, results match a full rebuild', () => {
  const F = (path, text) => ({ path, text, hash: sha256(text), ext: '.js' });
  const cache = new Map();
  const v1 = [F('a.js', 'export const alpha = 1;'), F('b.js', 'export const beta = 2;'), F('c.js', 'export const gamma = 3;')];
  const i1 = buildIndex(v1, { cache });
  assert.equal(i1.stats.reparsed, 3);
  const v2 = [v1[0], F('b.js', 'export const betaChanged = 22;'), v1[2]];
  const i2 = buildIndex(v2, { cache });
  assert.equal(i2.stats.reparsed, 1);
  assert.equal(i2.stats.reused, 2);
  const full = buildIndex(v2);
  assert.deepEqual(i2.symbols(), full.symbols());
  assert.deepEqual(i2.search('betaChanged').hits, full.search('betaChanged').hits);
  assert.equal(i2.search('beta').hits[0].path, 'b.js');
});

test('hash freshness: verify() detects a stale reference', () => {
  const idx = buildIndex([{ path: 'a.js', text: 'x', hash: sha256('x'), ext: '.js' }]);
  assert.equal(idx.verify('a.js', sha256('x')), true);
  assert.equal(idx.verify('a.js', sha256('y')), false);
});
