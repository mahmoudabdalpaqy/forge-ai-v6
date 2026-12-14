// The tool guards: nothing outside the project, nothing protected, nothing paid, and nothing vendored without a usable licence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inProject, commandAllowed, fetchVendored, makeTools } from '../../scripts/agent/tools.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-'));


test('tools: a path outside the project is refused, and so is the acceptance check and the workflows', () => {
  const root = tmp();
  assert.ok(inProject(root, 'vpn/socks5.py').endsWith('socks5.py'));
  for (const bad of ['../x', '/etc/passwd', 'scripts/vpn-benchmark.mjs', 'scripts/vpn-cause.mjs', 'tests/a.js', '.github/workflows/x.yml', 'forge-toolbelt.json', 'packages/core/a.js']) {
    assert.throws(() => inProject(root, bad), /outside the project|protected path/, bad);
  }
});

test('tools: a path argument that is missing says so, instead of leaking a Node message the model cannot act on', () => {
  const root = tmp();
  assert.throws(() => inProject(root, undefined), /a path is required as a string, got nothing \(the argument name is probably wrong\)/);
  assert.throws(() => inProject(root, ''), /a path is required as a string/);
  assert.throws(() => inProject(root, 42), /a path is required as a string, got 42/);
});

test('tools: append_file creates the file on the first part and adds to it after, and cannot escape the project', async () => {
  const root = tmp();
  const tools = makeTools({ root, repoRoot: root, manifestPath: path.join(root, 'toolbelt.json') });
  const first = await tools.append_file.run({ path: 'lib/parse-csv.mjs', content: 'line one\n' });
  assert.match(first.output, /^created lib\/parse-csv.mjs/);
  const second = await tools.append_file.run({ path: 'lib/parse-csv.mjs', content: 'line two\n' });
  assert.match(second.output, /^appended lib\/parse-csv.mjs/);
  assert.equal(fs.readFileSync(path.join(root, 'lib/parse-csv.mjs'), 'utf8'), 'line one\nline two\n');
  await assert.rejects(() => tools.append_file.run({ path: '../escape.mjs', content: 'x' }), /outside the project/);
});

test('tools: commands that touch the check or name a paid service are refused', () => {
  assert.equal(commandAllowed('python3 vpn/socks5.py'), true);
  for (const bad of ['sed -i s/a/b/ scripts/vpn-benchmark.mjs', 'aws s3 ls', 'curl https://api.openai.com/v1/x', 'sudo rm -rf /', 'git push origin main', 'cat .github/workflows/a.yml']) assert.equal(commandAllowed(bad), false, bad);
});

function fakeGitHub(repoMeta, fileBody = 'print(1)\n') {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const u = String(url);
    const json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => (typeof o === 'string' ? o : JSON.stringify(o)) });
    if (u.endsWith('/repos/o/r')) return json(repoMeta);
    if (u.includes('/commits/')) return json({ sha: 'a'.repeat(40) });
    if (u.includes('/git/trees/')) return json({ tree: [{ path: 'srv.py', type: 'blob', size: fileBody.length }] });
    if (u.startsWith('https://raw.githubusercontent.com/')) return { ok: true, status: 200, text: async () => fileBody };
    return { ok: false, status: 404 };
  };
  return calls;
}
const meta = (o = {}) => ({ name: 'r', html_url: 'https://github.com/o/r', default_branch: 'main', license: { spdx_id: 'MIT' }, archived: false, fork: false, pushed_at: new Date().toISOString(), size: 10, ...o });

test('tools: a usable licence is vendored with its repo URL, commit, licence and hash recorded', async () => {
  const root = tmp();
  fakeGitHub(meta());
  const r = await fetchVendored(root, { repo: 'o/r', file: 'srv.py', dest: 'vpn/socks5.py' });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'vpn/socks5.py'), 'utf8'), 'print(1)\n');
  const rec = JSON.parse(fs.readFileSync(path.join(root, 'vendor/PROVENANCE.json'), 'utf8'))[0];
  assert.equal(rec.repo_url, 'https://github.com/o/r');
  assert.equal(rec.licence, 'MIT');
  assert.equal(rec.commit, 'a'.repeat(40));
  assert.equal(rec.modified, false);
  assert.match(rec.sha256, /^[0-9a-f]{64}$/);
});

test('tools: a repo with no licence or a copyleft one is refused and nothing is written', async () => {
  for (const lic of [null, { spdx_id: 'GPL-3.0' }, { spdx_id: 'NOASSERTION' }]) {
    const root = tmp();
    fakeGitHub(meta({ license: lic }));
    const r = await fetchVendored(root, { repo: 'o/r', file: 'srv.py', dest: 'vpn/socks5.py' });
    assert.equal(r.ok, false);
    assert.match(r.output, /licence/);
    assert.equal(fs.existsSync(path.join(root, 'vpn')), false);
    assert.equal(fs.existsSync(path.join(root, 'vendor')), false);
  }
});

test('tools: write_file and run refuse protected targets even when the model asks', async () => {
  const root = tmp();
  const t = makeTools({ root, repoRoot: root, manifestPath: path.join(root, 'm.json') });
  await assert.rejects(() => t.write_file.run({ path: 'scripts/vpn-benchmark.mjs', content: 'x' }), /protected/);
  const r = await t.run.run({ cmd: 'echo hi > scripts/vpn-benchmark.mjs' });
  assert.equal(r.ok, false);
  assert.match(r.output, /not allowed/);
  const ok = await t.run.run({ cmd: 'echo hi' });
  assert.equal(ok.output, 'hi');
});

test('tools: copy_file copies a vendored tool to the path the task names, and stays inside the project', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(root, 'vendor/srv.py'), 'print("server")\n');
  const t = makeTools({ root, repoRoot: root, manifestPath: path.join(root, 'm.json') });
  const r = await t.copy_file.run({ from: 'vendor/srv.py', to: 'vpn/socks5.py' });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(root, 'vpn/socks5.py'), 'utf8'), 'print("server")\n');
  await assert.rejects(() => t.copy_file.run({ from: 'vendor/srv.py', to: 'scripts/vpn-benchmark.mjs' }), /protected/);
  const miss = await t.copy_file.run({ from: 'vendor/none.py', to: 'vpn/x.py' });
  assert.equal(miss.ok, false);
});

test('tools: edit_file replaces one unique string and refuses a missing or ambiguous one', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'game'), { recursive: true });
  const page = '<html><body><script>\nconst a = 1;\nconst b = 2;\n</script></body></html>';
  fs.writeFileSync(path.join(root, 'game/index.html'), page);
  const t = makeTools({ root, repoRoot: root, manifestPath: path.join(root, 'm.json') });

  const ok = await t.edit_file.run({ path: 'game/index.html', old_string: 'const a = 1;', new_string: 'const a = 1;\nconst c = 3;' });
  assert.equal(ok.ok, true);
  assert.match(ok.output, /one replacement/);
  const after = fs.readFileSync(path.join(root, 'game/index.html'), 'utf8');
  assert.match(after, /const c = 3;/);
  assert.match(after, /const b = 2;/, 'the rest of the file is untouched');

  const missing = await t.edit_file.run({ path: 'game/index.html', old_string: 'const zzz = 9;', new_string: 'x' });
  assert.equal(missing.ok, false);
  assert.match(missing.output, /was not found/);

  const ambiguous = await t.edit_file.run({ path: 'game/index.html', old_string: 'const ', new_string: 'let ' });
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.output, /appears 3 times/);
  assert.equal(fs.readFileSync(path.join(root, 'game/index.html'), 'utf8'), after, 'a refused edit changes nothing');

  const empty = await t.edit_file.run({ path: 'game/index.html', old_string: '', new_string: 'x' });
  assert.equal(empty.ok, false);

  const nowhere = await t.edit_file.run({ path: 'game/none.html', old_string: 'a', new_string: 'b' });
  assert.equal(nowhere.ok, false);
  assert.match(nowhere.output, /no file/);
});

test('tools: read_file pages a long file instead of cutting it silently, and the tail it names is the anchor an edit takes', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'game'), { recursive: true });
  const anchor = 'const k = map[e.key] || map[e.key.toLowerCase()];';
  const page = '<html><body><script>\n' + 'x'.repeat(7000) + '\n' + anchor + '\n</script></body></html>';
  fs.writeFileSync(path.join(root, 'game/index.html'), page);
  const t = makeTools({ root, repoRoot: root, manifestPath: path.join(root, 'm.json') });

  const first = await t.read_file.run({ path: 'game/index.html', limit: 6000 });
  assert.equal(first.ok, true);
  assert.doesNotMatch(first.output, /map\[e\.key\]/, 'the first chunk stops before the line that has to change');
  assert.match(first.output, /stopped at character 6000 of \d+/);
  assert.match(first.output, /"offset": 6000/);

  const rest = await t.read_file.run({ path: 'game/index.html', offset: 6000, limit: 6000 });
  assert.match(rest.output, /characters 6000 to \d+ of \d+/);
  assert.match(rest.output, /map\[e\.key\]/, 'the tail read carries the line the edit anchors on');
  assert.doesNotMatch(rest.output, /to read on/, 'the last chunk promises no further offset');

  const short = await t.read_file.run({ path: 'game/index.html', offset: 0, limit: 50 });
  assert.match(short.output, /stopped at character 50 of/);

  const whole = await t.read_file.run({ path: 'game/index.html', offset: 0, limit: 20000 });
  assert.equal(whole.output, page, 'a file that fits comes back whole and unmarked');

  const byDefault = await t.read_file.run({ path: 'game/index.html' });
  assert.equal(byDefault.output, page, 'the default limit covers the whole 7k file the task hands the model');

  const edit = await t.edit_file.run({ path: 'game/index.html', old_string: anchor, new_string: 'if (e.key === "Enter") { return; }\n' + anchor });
  assert.equal(edit.ok, true, 'the anchor the tail read shows is one edit_file accepts');
  assert.match(fs.readFileSync(path.join(root, 'game/index.html'), 'utf8'), /Enter/);
});
