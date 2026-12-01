// P2: file discovery policy. The security-relevant claim is that a file
// classified as a secret or a binary is never read - these tests assert that by
// recording every readText call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPath, discover, DEFAULT_POLICY } from '../../packages/project-intelligence/discovery.js';
import { createMemoryFs, sha256 } from '../helpers/memory-fs.js';
import { ERROR_CODES } from '../../packages/contracts/index.js';

const TREE = {
  'index.html': '<h1>hi</h1>',
  'src/app.js': 'export const a = 1;',
  'src/deep/util.ts': 'export function f() {}',
  'node_modules/pkg/index.js': 'module.exports = 1;',
  'dist/bundle.js': 'var x=1;',
  '.env': 'API_KEY=sk-live-should-never-be-read',
  '.env.production': 'TOKEN=abc',
  'keys/id_rsa': '-----BEGIN PRIVATE KEY-----',
  'certs/server.pem': '-----BEGIN CERTIFICATE-----',
  'package-lock.json': '{"lockfileVersion":3}',
  'logo.png': 'not-really-a-png',
  'README.md': '# readme',
  'big.txt': 'x'.repeat(2000),
};

function recordingFs(tree) {
  const reads = [];
  const base = createMemoryFs(tree);
  return {
    reads,
    list: base.list,
    async readText(p) { reads.push(p); return base.readText(p); },
  };
}

test('discovery reads text files and never reads secrets or binaries', async () => {
  const fs = recordingFs(TREE);
  const result = await discover({ root: '.', fs, hash: sha256, policy: { ...DEFAULT_POLICY, maxFileBytes: 1000 } });
  const paths = result.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['README.md', 'index.html', 'src/app.js', 'src/deep/util.ts']);
  for (const forbidden of ['.env', '.env.production', 'keys/id_rsa', 'certs/server.pem', 'logo.png', 'package-lock.json']) {
    assert.equal(fs.reads.includes(forbidden), false, `${forbidden} must never be read`);
    assert.ok(result.skipped.some((s) => s.path === forbidden), `${forbidden} must be reported as skipped`);
  }
  assert.equal(result.files.every((f) => f.hash && f.hash.length === 64), true, 'every file carries a sha256');
  assert.equal(result.stats.byReason.secret >= 2, true);
});

test('discovery skips ignored directories, lockfiles, oversized files and symlinks', async () => {
  const fs = recordingFs(TREE);
  const result = await discover({ root: '.', fs, policy: { ...DEFAULT_POLICY, maxFileBytes: 1000 } });
  const reasons = new Map(result.skipped.map((s) => [s.path, s.reason]));
  assert.equal(reasons.get('node_modules'), 'ignored-dir:node_modules');
  assert.equal(reasons.get('dist'), 'ignored-dir:dist');
  assert.equal(reasons.get('package-lock.json'), 'lockfile:package-lock.json');
  assert.equal(reasons.get('logo.png'), 'binary:.png');
  assert.equal(reasons.get('big.txt'), 'too-large:2000');
  assert.equal(fs.reads.includes('big.txt'), false, 'an oversized file is not read');

  const withSymlink = {
    async list(dir) {
      if (dir === '') return [{ name: 'link.js', isDir: false, isSymlink: true, size: 10 }, { name: 'ok.js', isDir: false, isSymlink: false, size: 5 }];
      return [];
    },
    async readText(p) { return p === 'ok.js' ? 'x' : 'y'; },
  };
  const linked = await discover({ root: '.', fs: withSymlink });
  assert.deepEqual(linked.files.map((f) => f.path), ['ok.js']);
  assert.deepEqual(linked.skipped, [{ path: 'link.js', reason: 'symlink' }]);
});

test('discovery honours the file cap and reports it', async () => {
  const tree = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.js`, 'x']));
  const result = await discover({ root: '.', fs: createMemoryFs(tree), maxFiles: 2 });
  assert.equal(result.files.length, 2);
  assert.equal(result.stats.capped, true);
  assert.equal(result.skipped.filter((s) => s.reason === 'file-cap').length, 3);
});

test('discovery fails closed on a missing adapter or root', async () => {
  await assert.rejects(() => discover({ root: '', fs: createMemoryFs({}) }), (e) => e.code === ERROR_CODES.CONTRACT_INVALID);
  await assert.rejects(() => discover({ root: '.', fs: {} }), (e) => e.code === ERROR_CODES.CONTRACT_INVALID);
});

test('classifyPath is deterministic for the documented cases', () => {
  assert.deepEqual(classifyPath('src/a.js'), { action: 'read' });
  assert.deepEqual(classifyPath('.env'), { action: 'skip', reason: 'secret:.env' });
  assert.deepEqual(classifyPath('.env.local'), { action: 'skip', reason: 'secret:.env.local' });
  assert.deepEqual(classifyPath('a/b/.env.staging'), { action: 'skip', reason: 'secret:.env.staging' });
  assert.deepEqual(classifyPath('certs/x.PEM'.toLowerCase()), { action: 'skip', reason: 'secret-ext:.pem' });
  assert.deepEqual(classifyPath('node_modules/x/y.js'), { action: 'skip', reason: 'ignored-dir:node_modules' });
  assert.deepEqual(classifyPath('src/vendor.js'), { action: 'read' }, 'a file named vendor.js is not a vendor directory');
});
