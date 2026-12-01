// Regressions for the independent P2 review (B1, B2, S1-S9). Each shape is tested END TO END through search().
import test from 'node:test';
import { discoverTests } from '../../scripts/run-tests.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyPath, discover } from '../../packages/project-intelligence/discovery.js';
import { buildIndex, tokenize } from '../../packages/project-intelligence/index-builder.js';
import { extract as js } from '../../packages/project-intelligence/parsers/js.js';
import { extract as py } from '../../packages/project-intelligence/parsers/py.js';
import { createNodeFs, sha256 } from '../../packages/project-intelligence/fs-node.js';

const F = (p, text) => ({ path: p, text, hash: sha256(text), ext: path.extname(p) });
const HOSTILE = [
  ['cfg.js', '{"password": "hunter2hunter2"}', 'hunter2hunter2'],
  ['cfg2.js', '{"apiKey": "abcd1234efgh5678"}', 'abcd1234efgh5678'],
  ['cfg.yml', 'db:\n  password: correcthorsebattery', 'correcthorsebattery'],
  ['d.py', "cfg = {'secret_key': 'Zq8vLm2Xr9TpQw41'}", 'Zq8vLm2Xr9TpQw41'],
  ['u.js', 'const u = "postgres://admin:S3cr3tPassw0rd@db.internal:5432/app"', 'S3cr3tPassw0rd'],
  ['b.py', 'h = {"Authorization": "Bearer 8f14e45fceea167a5a36dedd4bea2543"}', '8f14e45fceea167a5a36dedd4bea2543'],
  ['aws.js', 'const k = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";', 'wJalrXUtnFEMI'],
  ['basic.txt', 'Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==', 'dXNlcjpwYXNzd29yZDEyMw'],
  ['stripe.js', 'const s = "sk_live_51H8abcdefghijklmnopQRST";', 'sk_live_51H8abcdefghijklmnopQRST'],
  ['short.js', 'password = "abc123"', 'abc123'],
  ['space.js', 'password = "my pass phrase here"', 'phrase here'],
  ['camel.js', 'const authToken = getEnv() || "tok_live_abcdefghijklmnop1";', 'tok_live_abcdefghijklmnop1'],
  ['oai.sh', 'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnopqrstuvwxyz0123456789'],
  ['gh.js', 'const t = "github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789abcdefghij";', 'mnopqrstuvwxyz0123456789abcdefghij'],
  ['slack.js', 'const h = "https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX";', 'XXXXXXXXXXXXXXXXXXXXXXXX'],
  ['sp.js', 'API_KEY   =   "ABCDEFGH12345678"', 'ABCDEFGH12345678'],
  ['pass.sh', 'export DB_PASS=Sup3rS3cretValue', 'Sup3rS3cretValue'],
  ['pass2.js', 'export DB_PASS=Sup3rS3cretValue', 'Sup3rS3cretValue'],
  ['bare.py', "def f():\n    return 'Zq8vLm2Xr9TpQw41'", 'Zq8vLm2Xr9TpQw41'],
  ['ssh.txt', 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7zzzz', 'AAAAB3NzaC1yc2EAAAADAQABAAABAQC7zzzz'],
];

test('B1: every probed secret shape is absent from every search hit and from the symbol table', () => {
  for (const [p, text, needle] of HOSTILE) {
    const idx = buildIndex([F(p, `// header\nfunction visibleFn() { return 1 }\n${text}\n`)]);
    const queries = [needle, needle.slice(0, 10), 'password', 'token', 'secret', 'key', 'authorization', 'config', 'visibleFn'];
    for (const q of queries) {
      const dump = JSON.stringify(idx.search(q, { limit: 5, budgetChars: 100000, contextLines: 20 }).hits);
      assert.ok(!dump.includes(needle), `${p}: raw secret returned for query "${q}"`);
    }
    assert.ok(!JSON.stringify(idx.symbols()).includes(needle), `${p}: secret in symbols`);
    assert.ok(idx.stats.redactions >= 1, `${p}: nothing redacted`);
  }
});

test('B1: ordinary code is not mangled by redaction', () => {
  const idx = buildIndex([F('ok.js', 'const token = nextToken();\nconst total = a + b;\nfunction compass() {}\nconst bypass = 1;\n')]);
  assert.equal(idx.stats.redactions, 0);
  assert.equal(idx.findSymbol('compass').length, 1);
});

test('B2: line numbers stay true after a multi-line PEM block (hit, symbol, hash agree)', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nAAA\nBBB\nCCC\nDDD\n-----END PRIVATE KEY-----\n';
  const f = F('a.js', `${pem}function targetFn() {\n  return 1;\n}\n`);
  const idx = buildIndex([f]);
  const real = f.text.split('\n').findIndex((l) => l.includes('function targetFn')) + 1;
  assert.equal(idx.findSymbol('targetFn')[0].line, real);
  const hit = idx.search('targetFn', { contextLines: 0 }).hits[0];
  assert.equal(hit.line, real);
  assert.equal(hit.hash, f.hash);
  assert.ok(!hit.excerpt.includes('AAA'));
  assert.equal(idx.verify('a.js', f.hash), true);
});

test('B3: the P2 tests are in the npm test glob', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  // P6 slice 1: npm test is scripts/run-tests.mjs, which auto-discovers tests/**/*.test.js (the old explicit list is gone).
  assert.equal(pkg.scripts.test, 'node scripts/run-tests.mjs');
  const found = discoverTests(new URL('../..', import.meta.url).pathname);
  assert.ok(found.some((f) => f.startsWith('tests/project-intelligence/')), 'the P2 tests are discovered by the wrapper');
});

test('S1: case-insensitive and extra secret files and dirs are never read', () => {
  for (const p of ['.ENV', 'Secrets.json', 'config/.aws/credentials', 'terraform.tfstate', '.htpasswd', 'kubeconfig', 'docker/.dockerconfigjson', 'firebase-adminsdk-x.json', 'keys/server.PEM', '.ssh/config']) {
    assert.equal(classifyPath(p).action, 'skip', p);
  }
  assert.equal(classifyPath('id_rsa.pub').action, 'read');
});

test('S2: build/env/vendor/out/target are skipped only at the root, not inside real source', () => {
  for (const p of ['src/env/main.js', 'src/build/index.js', 'app/out/x.js', 'src/lib/vendor/a.js']) assert.equal(classifyPath(p).action, 'read', p);
  for (const p of ['build/x.js', 'vendor/a.js', 'env/b.js', 'node_modules/a/b.js', 'src/node_modules/a.js']) assert.equal(classifyPath(p).action, 'skip', p);
});

test('S3/S4: node fs refuses symlinked-dir escape; NUL files skipped; invalid utf8 skipped', async () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'p2r-'));
  const O = fs.mkdtempSync(path.join(os.tmpdir(), 'p2o-'));
  fs.writeFileSync(path.join(O, 'outside.js'), 'const leakedOutside = 1;');
  fs.mkdirSync(path.join(T, 'src'));
  fs.writeFileSync(path.join(T, 'src/a.js'), 'export const a = 1;');
  fs.symlinkSync(O, path.join(T, 'linkdir'));
  fs.writeFileSync(path.join(T, 'bin.js'), Buffer.from([99, 0, 1, 2, 255, 0, 65]));
  fs.writeFileSync(path.join(T, 'latin1.js'), Buffer.from('const caf\xe9 = 1;', 'latin1'));
  const nf = createNodeFs({ root: T });
  await assert.rejects(() => nf.readText('linkdir/outside.js'), /escapes/);
  const d = await discover({ root: T, fs: nf, hash: sha256 });
  assert.deepEqual(d.files.map((f) => f.path), ['src/a.js']);
  assert.ok(d.skipped.some((s) => s.path === 'bin.js' && s.reason.startsWith('binary')));
  assert.ok(d.skipped.some((s) => s.path === 'latin1.js' && s.reason.startsWith('unreadable')));
  const dl = await discover({ root: T, fs: nf, hash: sha256, policy: { ...(await import('../../packages/project-intelligence/discovery.js')).DEFAULT_POLICY, followSymlinks: true } });
  assert.ok(!dl.files.some((f) => f.text.includes('leakedOutside')), 'followSymlinks=true must still not read outside the root');
});

test('S5: Arabic identifiers and text are searchable', () => {
  assert.deepEqual(tokenize('احسب_الضريبة'), ['احسب', 'الضريبة']);
  const idx = buildIndex([F('t.js', '// حساب الضريبة\nfunction taxCalc() {}\n'), F('u.js', 'function other() {}')]);
  assert.equal(idx.search('الضريبة').hits[0].path, 't.js');
});

test('S6: JS scanner - imports/edges and declarations from the review', () => {
  const r = js(`import React, {useState,
  useEffect} from 'react';
import type { Foo } from './types';
export { a as b, c } from './m';
export * from './all';
const re = /function fake() {}/;
const s = \`
function inTemplate() {}
\`;
/*
function inComment() {}
*/
export const handler = async (req, res) => {};
export const x = useMemo(() => 1, []);
class A { method() {}
  static async sm() {}
  get g() { return 1 } }
export default class Main {}
module.exports = { foo, bar };
exports.baz = function() {};
const { p, q } = require('./pq');
const lazy = () => import('./lazy.js');
export async function* agen() {}
export enum Color { Red }
export interface Props { a: string }
export type T = string;
namespace NS { export const z = 1 }
`);
  const specs = r.imports.map((i) => i.specifier);
  for (const s of ['react', './types', './m', './all', './pq', './lazy.js']) assert.ok(specs.includes(s), `missing edge ${s}`);
  assert.deepEqual(r.imports.find((i) => i.specifier === 'react').names, ['React', 'useState', 'useEffect']);
  const names = r.symbols.map((s) => `${s.name}:${s.kind}`);
  assert.ok(!names.some((n) => n.startsWith('fake') || n.startsWith('inTemplate') || n.startsWith('inComment')), names.join());
  assert.ok(names.includes('x:const'), 'useMemo(() => 1) must not be a function');
  assert.ok(names.includes('handler:function'));
  for (const n of ['method:method', 'sm:method', 'g:method', 'Main:class', 'foo:export', 'bar:export', 'baz:export', 'agen:function', 'Color:enum', 'Props:interface', 'T:type', 'NS:namespace']) assert.ok(names.includes(n), `missing ${n}`);
  assert.equal(r.symbols.find((s) => s.name === 'method').container, 'A');
});

test('S7: Python scanner - triple-quoted strings, nested classes, multi-line from-import', () => {
  const r = py('from .pkg.mod import (a,\n    b)\nx = """\ndef in_string(): pass\n"""\nclass Inner:\n    class Nested: pass\n    def m(self): pass\ndef multi(\n    a,\n    b): pass\n');
  assert.ok(!r.symbols.some((s) => s.name === 'in_string'));
  assert.deepEqual(r.imports[0].names, ['a', 'b']);
  const n = r.symbols.find((s) => s.name === 'Nested');
  assert.equal(n.container, 'Inner');
  assert.equal(r.symbols.find((s) => s.name === 'm').container, 'Inner');
  assert.equal(r.symbols.find((s) => s.name === 'multi').kind, 'function');
});

test('S8: import resolution covers jsx/tsx/cjs/json, index.jsx and TS-ESM ./a.js -> a.ts', () => {
  const idx = buildIndex([
    F('src/main.ts', "import './a.js';\nimport './b';\nimport './c.json';\nimport './d';\nimport './e';\n"),
    F('src/a.ts', 'export const a = 1;'), F('src/b.tsx', 'export const b = 1;'), F('src/c.json', '{}'),
    F('src/d/index.jsx', 'export const d = 1;'), F('src/e.cjs', 'module.exports = 1;'),
  ]);
  assert.deepEqual(idx.importsOf('src/main.ts').sort(), ['src/a.ts', 'src/b.tsx', 'src/c.json', 'src/d/index.jsx', 'src/e.cjs']);
});

test('S9: incremental cache drops deleted files; null hash still reuses; verifyOnDisk reads the file', async () => {
  const cache = new Map();
  const A = F('a.js', 'export function alpha(){}');
  const B = F('b.js', 'export function beta(){}');
  buildIndex([A, B], { cache });
  buildIndex([B], { cache });
  assert.deepEqual([...cache.keys()], ['b.js']);
  const n1 = { ...B, hash: null };
  buildIndex([n1], { cache: new Map() });
  const c2 = new Map();
  buildIndex([n1], { cache: c2 });
  assert.equal(buildIndex([n1], { cache: c2 }).stats.reused, 1);
  const idx = buildIndex([A]);
  assert.deepEqual(await idx.verifyOnDisk('a.js', async () => A.text, sha256), { fresh: true });
  assert.deepEqual(await idx.verifyOnDisk('a.js', async () => A.text + ' ', sha256), { fresh: false, reason: 'changed' });
  assert.deepEqual(await idx.verifyOnDisk('zz.js', async () => '', sha256), { fresh: false, reason: 'not-indexed' });
});
