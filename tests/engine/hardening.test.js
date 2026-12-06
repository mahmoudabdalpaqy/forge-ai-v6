import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const ctx = { Forge: { modules: { register() {} } } };
ctx.globalThis = ctx;
vm.runInNewContext(fs.readFileSync('core/forge-hardening.js', 'utf8'), ctx);
const H = ctx.Forge.hardening;
const J = x => JSON.parse(JSON.stringify(x));
const F = '```';

test('#4 unsafe file paths are removed, safe ones stay', () => {
  const t = F + 'file:../../evil.sh\nx\n' + F + '\n' + F + 'file:src/ok.py\nprint(1)\n' + F + '\n' + F + 'file:C:\\win\\x.bat\ny\n' + F + '\n' + F + 'file:/etc/passwd\nz\n' + F;
  const r = H.sanitizeReplyPaths(t);
  assert.deepEqual(J(r.dropped), ['../../evil.sh', 'C:\\win\\x.bat']);
  assert.match(r.text, /file:src\/ok\.py/);
  assert.doesNotMatch(r.text, /evil\.sh\nx/);
  assert.match(r.text, /file:\/etc\/passwd/); // a leading slash is stripped by the base parser, so it cannot escape
  for (const p of ['a/../b', '..', 'a\\..\\b', '~/x']) assert.ok(H.pathProblem(p), p);
  for (const p of ['a/b.py', 'my..file.txt', 'src/v1.0/x.js']) assert.equal(H.pathProblem(p), '', p);
});
test('#2 only real localhost counts as local', () => {
  for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:8080/v1', 'https://localhost/v1', 'http://[::1]:1234/v1', 'http://localhost']) assert.equal(H.isLocalUrl(u), true, u);
  for (const u of ['http://localhost.evil.com/v1', 'http://127.0.0.1.evil.com/v1', 'http://localhost@evil.com/v1', 'http://localhostx:80', 'http://999.0.0.1/v1', 'http://evil.com/localhost', '']) assert.equal(H.isLocalUrl(u), false, u);
});
test('#5 Gemini key moves out of the URL', () => {
  const a = H.moveGeminiKey('https://generativelanguage.googleapis.com/v1beta/models/g:streamGenerateContent?alt=sse&key=AB%2Bc');
  assert.equal(a.url, 'https://generativelanguage.googleapis.com/v1beta/models/g:streamGenerateContent?alt=sse');
  assert.equal(a.key, 'AB+c');
  const b = H.moveGeminiKey('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=K1');
  assert.equal(b.url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200'); assert.equal(b.key, 'K1');
  const c = H.moveGeminiKey('https://generativelanguage.googleapis.com/v1/x?key=K2&alt=sse');
  assert.equal(c.url, 'https://generativelanguage.googleapis.com/v1/x?alt=sse');
  assert.equal(H.moveGeminiKey('https://example.com/?key=1'), null);
  assert.equal(H.moveGeminiKey('https://generativelanguage.googleapis.com/v1/x'), null);
});
test('#6 CSP meta goes in once, at the top of head', () => {
  const a = H.addCsp('<html><head><title>x</title></head><body>hi</body></html>');
  assert.match(a, /<head><meta http-equiv="Content-Security-Policy"/);
  assert.equal(H.addCsp(a), a);
  assert.match(H.addCsp('<p>x</p>'), /^<meta http-equiv/);
  assert.match(H.CSP, /form-action 'none'/); assert.match(H.CSP, /base-uri 'none'/);
});
test('#7 limits skip big or too many files; diff reports changes', () => {
  const big = 'x'.repeat(H.LIM.maxFileBytes + 1);
  const r = H.capReply(F + 'file:big.txt\n' + big + '\n' + F + '\n' + F + 'file:ok.txt\nhi\n' + F, {});
  assert.equal(r.dropped.length, 1); assert.match(r.text, /file:ok\.txt/); assert.doesNotMatch(r.text, /file:big\.txt/);
  let many = ''; for (let i = 0; i < H.LIM.maxFiles + 3; i++) many += F + 'file:f' + i + '.txt\nx\n' + F + '\n';
  assert.equal(H.capReply(many, {}).dropped.length, 3);
  assert.deepEqual(J(H.diffFiles({ a: '1', b: '2', c: '3' }, { a: '1', b: 'x', d: '4' })), { added: ['d'], changed: ['b'], removed: ['c'] });
});
// "Files changed: 1 new (vpn/socks5.py)" next to "Undo this change" says something happened on the user's computer. A
// reply changes the page's project, which lives in memory; only a helper write puts a byte on the disk. The note has to
// say which one happened, and the undo button may only appear when there is something on the disk to undo.
test('#7 the change note says where the file is, and undo only appears for a file on the disk', () => {
  const diff = { added: ['vpn/socks5.py'], changed: [], removed: [] };
  const memory = H.changeNote({ diff, onDisk: [], capNote: null });
  assert.match(memory.text, /Files changed: 1 new \(vpn\/socks5\.py\)/);
  assert.match(memory.text, /not written to your computer/);
  assert.equal(memory.canUndo, false, 'nothing on the disk means nothing to undo there');
  const disk = H.changeNote({ diff, onDisk: ['vpn/socks5.py'], capNote: null });
  assert.match(disk.text, /written to your computer: vpn\/socks5\.py/);
  assert.equal(disk.canUndo, true);
  const none = H.changeNote({ diff: { added: [], changed: [], removed: [] }, onDisk: [], capNote: ['too big'] });
  assert.doesNotMatch(none.text, /Files changed/);
  assert.equal(none.canUndo, false);
});
test('#3 vendored JSZip is the exact file jsDelivr publishes for 3.10.1', () => {
  const h = crypto.createHash('sha256').update(fs.readFileSync('vendor/jszip-3.10.1.min.js', 'utf8').replace(/\n$/, '')).digest('base64'); // GitHub's web editor adds one final newline
  assert.equal(h, 'rMfkFFWoB2W1/Zx+4bgHim0WC7vKRVrq6FTeZclH1Z4=');
});
