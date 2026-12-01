// P6 slice 5: secret scan, offline dependency hygiene, static risk patterns, and the Node read path. Fake secrets are built at
// run time so this file holds no secret-shaped literal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanText, scanSecrets, secretScanResult, isFixturePath, entryApplies, SCAN_RULES } from '../../packages/quality/scan.js';
import { checkDependencies, dependencyResult, ADVISORY_NONE } from '../../packages/quality/dependency.js';
import { scanStaticRisks, staticGateResult } from '../../packages/quality/static-risk.js';
import { readTreeForScan } from '../../packages/quality/scan-fs.js';
import { validateCheckResult } from '../../packages/quality/index.js';
import { redact } from '../../packages/project-intelligence/redact.js';

const KEY = 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6';
const PEM = ['-----BEGIN RSA PRIVATE ' + 'KEY-----', 'MIIEowIBAAKCAQEAfake', 'abc123def456', '-----END RSA PRIVATE ' + 'KEY-----'].join('\n');
const entry = (over = {}) => ({ path: 'tests/f.js', rule: 'token-or-high-entropy', actor: 'user', reason: 'a fake key in a fixture', declaredBy: 'project', ...over });
const dump = (x) => JSON.stringify(x);

test('secret scan: a content hit gives path, line and rule - and the VALUE appears nowhere in the scan or its result', () => {
  const scan = scanSecrets({ files: { 'src/a.js': `// header\nconst x = "${KEY}";\n` } });
  assert.deepEqual(scan.hits.map((h) => [h.path, h.line, h.rule, h.kind, h.severity]), [['src/a.js', 2, 'token-or-high-entropy', 'CONTENT', 'fail']]);
  const r = secretScanResult('sec', scan);
  assert.equal(r.state, 'fail');
  assert.ok(!dump(scan).includes(KEY) && !dump(r).includes(KEY), 'the value is never recorded');
  assert.ok(!dump(scan).includes(KEY.slice(3, 20)));
  assert.deepEqual(validateCheckResult(r), []);
});

test('secret scan: line numbers are the real ones through a multi-line PEM block, and a private key is its own rule', () => {
  const hits = scanText(`line1\n${PEM}\nline6\n`);
  assert.ok(hits.length >= 3 && hits.every((h) => h.rule === 'pem-private-key'));
  assert.deepEqual(hits.map((h) => h.line), [2, 3, 4, 5].slice(0, hits.length));
  assert.equal(scanText('const url = "postgres://user:hunter2hunter2@db.example/x";\n')[0].rule, 'url-credentials');
  assert.equal(scanText('const password = "correct-horse-battery-9";\n')[0].rule, 'secret-assignment');
  assert.deepEqual(scanText('const password = process.env.PASSWORD;\n', '.js'), [], 'reading a secret from the environment is not a hit');
});

test('secret scan: a secret FILE is a hit by name alone (the content is never read), and a clean tree passes with the limit stated', () => {
  const scan = scanSecrets({ files: { '.env': null, 'keys/server.pem': null, 'README.md': 'hello\n', 'src/b.js': 'export const a = 1;\n' } });
  assert.deepEqual(scan.hits.filter((h) => h.kind === 'SECRET-FILE').map((h) => h.path).sort(), ['.env', 'keys/server.pem']);
  assert.ok(scan.notScanned.some((n) => n.path === '.env'));
  assert.equal(secretScanResult('s', scan).state, 'fail');
  const clean = secretScanResult('s', scanSecrets({ files: { 'README.md': 'hello\n', 'src/b.js': 'export const a = 1;\n' } }));
  assert.equal(clean.state, 'pass');
  assert.match(clean.reason, /not proof of no secrets/);
  assert.ok(clean.findings.some((f) => f.kind === 'scan-limit'));
  assert.deepEqual(validateCheckResult(clean), []);
  assert.equal(secretScanResult('s', scanSecrets({ files: {} })).state, 'inconclusive', 'nothing scanned is not a pass (Q1)');
  assert.equal(secretScanResult('s', scanSecrets({ files: { 'big.js': 'x'.repeat(100) }, maxBytes: 10 })).state, 'inconclusive', 'a file over the cap is not scanned and not a pass');
});

test('fixture policy: a fixture hit fails WITHOUT a recorded entry; a project entry downgrades it only inside a fixture path; a project entry on a production path is ignored and says so; every downgrade is listed', () => {
  const files = { 'tests/f.js': `const k = "${KEY}"\n`, 'src/prod.js': `const k = "${KEY}"\n` };
  assert.equal(scanSecrets({ files }).hits.filter((h) => h.severity === 'fail').length, 2, 'no entry: both fail');
  const withEntry = scanSecrets({ files, allowlist: [entry(), entry({ path: 'src/prod.js' })] });
  assert.equal(withEntry.hits.find((h) => h.path === 'tests/f.js').severity, 'warn');
  assert.equal(withEntry.hits.find((h) => h.path === 'src/prod.js').severity, 'fail', 'a project-declared entry never downgrades production');
  assert.equal(withEntry.downgrades.length, 1);
  assert.deepEqual([withEntry.downgrades[0].actor, withEntry.downgrades[0].reason, withEntry.downgrades[0].declaredBy], ['user', 'a fake key in a fixture', 'project']);
  assert.ok(withEntry.ignoredEntries.some((e) => /cannot downgrade/.test(e.why)));
  const r = secretScanResult('s', withEntry);
  assert.equal(r.state, 'fail');
  assert.ok(r.findings.some((f) => f.kind === 'allowlist-ignored'));
  const onlyFixture = secretScanResult('s', scanSecrets({ files: { 'tests/f.js': files['tests/f.js'], 'src/ok.js': 'export const a = 1;\n' }, allowlist: [entry()] }));
  assert.equal(onlyFixture.state, 'pass');
  assert.equal(onlyFixture.downgrades.length, 1, 'the downgrade travels with the result');
  assert.ok(onlyFixture.findings.some((f) => f.kind === 'secret-warn'));
  assert.equal(scanSecrets({ files: { 'src/prod.js': files['src/prod.js'] }, allowlist: [entry({ path: 'src/prod.js', declaredBy: 'user' })] }).hits[0].severity, 'warn', 'a USER entry (helper approval, a later slice) may downgrade anywhere, and is still listed');
});

test('allowlist entries need an actor, a reason and a known declaredBy; the rule and path must match; a bare "tests/" prefix covers its files only', () => {
  const hit = { path: 'tests/f.js', rule: 'token-or-high-entropy' };
  assert.equal(entryApplies(entry(), hit).ok, true);
  for (const bad of [entry({ actor: '' }), entry({ reason: '' }), entry({ declaredBy: 'agent' }), entry({ rule: 'url-credentials' }), entry({ path: 'tests/other.js' }), entry({ path: 'test/' })]) assert.equal(entryApplies(bad, hit).ok, false, dump(bad));
  assert.equal(entryApplies(entry({ path: 'tests/' }), hit).ok, true);
  assert.equal(entryApplies(entry({ path: 'tests/', rule: '*' }), hit).ok, true);
  assert.equal(isFixturePath('src/a.test.js'), true);
  assert.equal(isFixturePath('.env.example'), true);
  assert.equal(isFixturePath('src/attests/a.js'), false);
  assert.equal(isFixturePath('src/app.js'), false);
});

test('scan relies on the P2 redact (unchanged): redact output is line-preserving, so the hit count equals the changed-line count', () => {
  const text = `a\nconst k = "${KEY}"\nb\n${PEM}\n`;
  const red = redact(text).text;
  assert.equal(red.split('\n').length, text.split('\n').length);
  assert.equal(scanText(text).length, text.split('\n').filter((l, i) => red.split('\n')[i] !== l).length);
  assert.deepEqual(SCAN_RULES.slice(0, 1), ['secret-file']);
});

const lock = (deps, extra = {}) => JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: deps }, ...Object.fromEntries(Object.keys(deps).map((n) => [`node_modules/${n}`, { version: '1.0.0' }])) }, ...extra });
const pkg = (deps) => JSON.stringify({ name: 'x', dependencies: deps });

test('dependency hygiene: a consistent manifest and lockfile passes and says there is NO advisory database and no vulnerability claim', () => {
  const r = checkDependencies({ files: { 'package.json': pkg({ a: '^1.0.0' }), 'package-lock.json': lock({ a: '^1.0.0' }) } });
  const res = dependencyResult('dep', r);
  assert.equal(res.state, 'pass');
  assert.match(res.reason, /no advisory database available/);
  assert.ok(r.findings.some((f) => f.kind === 'advisory-none' && f.message === ADVISORY_NONE));
  assert.deepEqual(validateCheckResult(res), []);
});

test('dependency hygiene fails on: a missing lockfile, a lockfile that disagrees (version, extra, missing), git/http/shorthand sources, wildcards, a broken manifest', () => {
  const state = (files) => dependencyResult('d', checkDependencies({ files })).state;
  const kinds = (files) => checkDependencies({ files }).findings.map((f) => f.kind);
  assert.equal(state({ 'package.json': pkg({ a: '^1.0.0' }) }), 'fail');
  assert.ok(kinds({ 'package.json': pkg({ a: '^1.0.0' }) }).includes('lockfile-missing'));
  assert.ok(kinds({ 'package.json': pkg({ a: '^1.0.0' }), 'package-lock.json': lock({ a: '^2.0.0' }) }).includes('lockfile-inconsistent'));
  assert.ok(kinds({ 'package.json': pkg({ a: '^1.0.0' }), 'package-lock.json': lock({}) }).includes('lockfile-inconsistent'));
  assert.ok(kinds({ 'package.json': pkg({}), 'package-lock.json': lock({ ghost: '1.0.0' }) }).includes('lockfile-inconsistent'), 'a lockfile root dependency the manifest does not declare');
  for (const spec of ['git+https://github.com/x/y.git', 'github:x/y', 'x/y', 'https://example.com/a.tgz', 'file:../a', 'ssh://git@host/x.git']) {
    assert.ok(kinds({ 'package.json': pkg({ a: spec }), 'package-lock.json': lock({ a: spec }) }).includes('unpinned-source'), spec);
  }
  for (const spec of ['*', 'latest', '', 'x', '>=1.0.0']) assert.ok(kinds({ 'package.json': pkg({ a: spec }), 'package-lock.json': lock({ a: spec }) }).includes('wildcard-version'), `"${spec}"`);
  assert.equal(state({ 'package.json': '{not json' }), 'fail');
  assert.equal(state({ 'package.json': '[]' }), 'fail');
  assert.equal(state({ 'package.json': JSON.stringify({ name: 'x' }) }), 'pass', 'no dependencies: nothing to lock');
  assert.equal(state({ 'node_modules/x/package.json': pkg({ a: '*' }) }), 'inconclusive', 'vendored manifests are not examined');
  assert.equal(state({ 'README.md': 'x' }), 'inconclusive');
});

test('dependency hygiene: a supplied local advisory list matches exact installed versions and only then makes a claim; requirements.txt must pin with ==', () => {
  const files = { 'package.json': pkg({ a: '^1.0.0' }), 'package-lock.json': lock({ a: '^1.0.0' }) };
  const hit = checkDependencies({ files, advisories: [{ name: 'a', version: '1.0.0', id: 'LOCAL-1' }] });
  assert.equal(dependencyResult('d', hit).state, 'fail');
  assert.ok(hit.findings.some((f) => f.kind === 'advisory-match' && /LOCAL-1/.test(f.message)));
  const miss = checkDependencies({ files, advisories: [{ name: 'a', version: '9.9.9', id: 'LOCAL-2' }] });
  assert.equal(dependencyResult('d', miss).state, 'pass');
  assert.ok(miss.findings.some((f) => f.kind === 'advisory-list' && /not listed there are not claimed safe/.test(f.message)));
  assert.equal(dependencyResult('d', checkDependencies({ files: { 'requirements.txt': 'flask==2.0.1\nrequests>=2\n' } })).state, 'fail');
  assert.equal(dependencyResult('d', checkDependencies({ files: { 'requirements.txt': '# c\nflask==2.0.1\n-r other.txt\n' } })).state, 'pass');
  assert.equal(dependencyResult('d', checkDependencies({ files: { 'requirements.txt': 'git+https://github.com/x/y.git\n' } })).state, 'fail');
});

test('static risk patterns: eval, new Function, disabled TLS verification fail; a built shell string warns; fixture paths downgrade to warn; findings say what the check is not', () => {
  const src = { 'src/a.js': 'eval(code)\nconst f = new Function("a", body)\nfetch(u, { agent: new https.Agent({ rejectUnauthorized: false }) })\nexec(`ls ${dir}`)\n', 'src/safe.js': 'const evaluate = 1; obj.eval(2); // retrieval\n' };
  const s = scanStaticRisks({ files: src });
  assert.deepEqual(s.hits.map((h) => [h.rule, h.severity]).sort(), [['eval', 'fail'], ['new-function', 'fail'], ['shell-string', 'warn'], ['tls-verify-off', 'fail']]);
  const r = staticGateResult('g', s);
  assert.equal(r.state, 'fail');
  assert.ok(r.findings.some((f) => f.kind === 'static-limit'));
  assert.deepEqual(validateCheckResult(r), []);
  assert.equal(staticGateResult('g', scanStaticRisks({ files: { 'src/safe.js': src['src/safe.js'] } })).state, 'pass');
  assert.equal(staticGateResult('g', scanStaticRisks({ files: { 'tests/a.test.js': 'eval(x)\n' } })).state, 'pass', 'a fixture path is a warn');
  assert.equal(staticGateResult('g', scanStaticRisks({ files: { 'README.md': 'eval(x)' } })).state, 'inconclusive', 'no covered source file: Q1');
  for (const [file, line] of [['a.py', 'requests.get(u, verify=False)'], ['a.go', 'tls.Config{InsecureSkipVerify: true}'], ['a.py', 'os.system(f"rm {p}")'], ['a.js', 'process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"']]) {
    assert.equal(scanStaticRisks({ files: { [file]: line } }).hits.length, 1, line);
  }
  const al = scanStaticRisks({ files: { 'src/a.js': 'eval(x)\n' }, allowlist: [{ path: 'src/a.js', rule: 'eval', actor: 'user', reason: 'sandboxed repl', declaredBy: 'user' }] });
  assert.equal(al.hits[0].severity, 'warn');
  assert.equal(al.downgrades.length, 1);
  const noProd = scanStaticRisks({ files: { 'src/a.js': 'eval(x)\n' }, allowlist: [{ path: 'src/a.js', rule: 'eval', actor: 'u', reason: 'r', declaredBy: 'project' }] });
  assert.equal(noProd.hits[0].severity, 'fail', 'a project entry cannot downgrade production');
});

test('Node read path: reads a real tree to detect only - skips node_modules and .git, does not follow a symlink out of the root, caps size, and the real scan of that tree finds the real secret', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qscan-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'qout-'));
  fs.writeFileSync(path.join(outside, 'leak.txt'), `token = "${KEY}"\n`);
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/a.js'), `const k = "${KEY}"\n`);
  fs.writeFileSync(path.join(root, 'node_modules/x/i.js'), `const k = "${KEY}"\n`);
  fs.writeFileSync(path.join(root, '.env'), `A=${KEY}\n`);
  fs.writeFileSync(path.join(root, 'big.txt'), 'x'.repeat(2000));
  fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
  fs.symlinkSync(path.join(outside, 'leak.txt'), path.join(root, 'link.txt'));
  const { files, skipped } = readTreeForScan(root, { maxBytes: 1000 });
  assert.ok('src/a.js' in files && '.env' in files);
  assert.ok(!Object.keys(files).some((f) => f.startsWith('node_modules')));
  assert.equal(files['big.txt'], null);
  assert.ok(skipped.some((s) => s.path === 'link.txt' && /symlink/.test(s.reason)));
  assert.ok(skipped.some((s) => s.path === 'bin.dat' && /binary/.test(s.reason)));
  const scan = scanSecrets({ files, maxBytes: 1000 });
  assert.deepEqual(scan.hits.map((h) => `${h.path}:${h.line}:${h.rule}`).sort(), ['.env:0:secret-file', '.env:1:token-or-high-entropy', 'src/a.js:1:token-or-high-entropy'].sort());
  assert.ok(!dump(scan).includes(KEY));
});

test('scan: vendored and generated directories (node_modules, dist, .git) are not the project: a secret there is not a hit of the project', () => {
  const scan = scanSecrets({ files: { 'node_modules/x/a.js': `const k = "${KEY}"\n`, 'dist/a.js': `const k = "${KEY}"\n`, 'src/ok.js': 'export const a = 1;\n' } });
  assert.equal(scan.hits.length, 0);
  assert.equal(scan.scanned, 1);
});

// ---- p6-slice5-r1 (review B1-B4, N1-N9) ----
test('r1 B1: when nothing was examined the result is inconclusive AND validates (counts total 0, not a full-count pass shape) - secret scan, over-cap, static gate with no covered source', () => {
  for (const r of [secretScanResult('s', scanSecrets({ files: {} })), secretScanResult('s', scanSecrets({ files: { 'big.js': 'x'.repeat(100) }, maxBytes: 10 })), staticGateResult('g', scanStaticRisks({ files: { 'README.md': 'x' } })), staticGateResult('g', scanStaticRisks({ files: { 'big.js': null }, skipped: [{ path: 'big.js', reason: 'larger than the cap' }] }))]) {
    assert.equal(r.state, 'inconclusive');
    assert.equal(r.counts.total, 0);
    assert.deepEqual(validateCheckResult(r), [], r.reason);
  }
});

test('r1 B2: one unreadable file does not abort the read path - it is listed as unreadable and the rest is read', { skip: typeof process.getuid === 'function' && process.getuid() === 0 && 'running as root: chmod 000 does not block reads' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qro-'));
  fs.writeFileSync(path.join(root, 'ok.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, 'locked.js'), 'x');
  fs.chmodSync(path.join(root, 'locked.js'), 0);
  const { files, skipped } = readTreeForScan(root);
  assert.equal(files['ok.js'], 'export const a = 1;\n');
  assert.equal(files['locked.js'], null);
  assert.ok(skipped.some((s) => s.path === 'locked.js' && s.reason === 'unreadable'));
});

test('r1 B3: dependency findings never print a spec: a token inside a git source or a differing spec reaches no finding', () => {
  const tok = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const spec = `git+https://user:${tok}@github.com/x/y.git`;
  const r = checkDependencies({ files: { 'package.json': pkg({ a: spec, b: '^1.0.0' }), 'package-lock.json': lock({ a: spec, b: `^1.0.0-${tok}` }) } });
  const res = dependencyResult('d', r);
  assert.equal(res.state, 'fail');
  assert.ok(r.findings.some((f) => f.kind === 'unpinned-source') && r.findings.some((f) => f.kind === 'lockfile-inconsistent'));
  assert.ok(!dump(r).includes(tok) && !dump(res).includes(tok) && !dump(r).includes('github.com/x/y'), 'no spec text anywhere');
  for (const frag of [tok.slice(0, 12), tok.slice(4, 16), 'user:', 'git+https', '^1.0.0-']) assert.ok(!dump(r).includes(frag) && !dump(res).includes(frag), `no fragment of a spec: ${frag}`);
});

test('r1 B4: files that could not be examined reach the result as not-scanned findings with their REAL reason, for all three kinds', () => {
  const skipped = [{ path: 'link.txt', reason: 'symlink: not followed' }, { path: 'bin.dat', reason: 'binary' }, { path: 'big.js', reason: 'larger than the 10 byte cap' }];
  const scan = scanSecrets({ files: { 'src/a.js': 'export const a = 1;\n', 'big.js': null }, skipped });
  const r = secretScanResult('s', scan);
  assert.equal(r.state, 'pass');
  for (const [p, why] of [['link.txt', /symlink/], ['bin.dat', /binary/], ['big.js', /cap/]]) assert.ok(r.findings.some((f) => f.kind === 'not-scanned' && f.message.startsWith(p) && why.test(f.message)), p);
  assert.match(r.reason, /NOT scanned/);
  const st = staticGateResult('g', scanStaticRisks({ files: { 'src/a.js': 'export const a = 1;\n', 'bigcode.js': null }, skipped: [{ path: 'bigcode.js', reason: 'larger than the 10 byte cap' }] }));
  assert.equal(st.state, 'pass');
  assert.ok(st.findings.some((f) => f.kind === 'not-scanned' && /bigcode\.js: larger than/.test(f.message)));
  assert.match(st.reason, /NOT examined/);
  const dep = dependencyResult('d', checkDependencies({ files: { 'package.json': pkg({}) }, skipped: [{ path: 'sub/package.json', reason: 'unreadable' }] }));
  assert.equal(dep.state, 'fail');
  assert.ok(dep.findings.some((f) => f.kind === 'not-examined'));
  assert.deepEqual(validateCheckResult(dep), []);
});

test('r1 N1/N2/N3: ignored entries are reported once, blank actor or reason is refused, a path with .. is never matched by its prefix', () => {
  const files = { 'src/p.js': `a = "${KEY}"\nb = "${KEY}x"\nc = "${KEY}y"\n` };
  const s = scanSecrets({ files, allowlist: [entry({ path: 'src/p.js' }), entry({ path: 'src/p.js', actor: 'a', reason: 'r' })] });
  assert.equal(s.ignoredEntries.length, 1, 'one entry, reported once however many hits');
  assert.equal(entryApplies(entry({ actor: '   ' }), { path: 'tests/f.js', rule: 'token-or-high-entropy' }).ok, false);
  assert.equal(entryApplies(entry({ reason: ' \t' }), { path: 'tests/f.js', rule: 'token-or-high-entropy' }).ok, false);
  assert.equal(isFixturePath('tests/../src/prod.js'), false);
  assert.equal(entryApplies(entry({ path: 'tests/../src/prod.js' }), { path: 'tests/../src/prod.js', rule: 'token-or-high-entropy' }).ok, false);
  assert.equal(scanSecrets({ files: { 'tests/../src/prod.js': `a = "${KEY}"\n` }, allowlist: [entry({ path: 'tests/' })] }).hits[0].severity, 'fail');
});

test('r1 N4/N5: a lockfile whose consistency could not be checked (no packages root) cannot support a pass, and advisories are not claimed matched when nothing could be compared', () => {
  const v1 = JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: '9.9.9' } } });
  const r = checkDependencies({ files: { 'package.json': pkg({ a: '^1.0.0' }), 'package-lock.json': v1 }, advisories: [{ name: 'a', version: '1.0.0', id: 'L' }] });
  assert.equal(dependencyResult('d', r).state, 'fail');
  assert.equal(r.findings.find((f) => f.kind === 'lockfile-not-checkable').severity, 'fail');
  assert.ok(r.findings.some((f) => f.kind === 'advisory-list' && /NO lockfile could be compared/.test(f.message)));
  assert.ok(!r.findings.some((f) => /matched exact installed versions/.test(f.message)));
});

test('r1 N6: open ranges and indirect sources are flagged: 1.x, 1.*, x.y, workspace:*, npm: aliases, || *; ordinary ^ and ~ ranges are not', () => {
  const kinds = (spec) => checkDependencies({ files: { 'package.json': pkg({ a: spec }), 'package-lock.json': lock({ a: spec }) } }).findings.map((f) => f.kind);
  for (const spec of ['1.x', '1.*', '1.2.x', 'x.1', '^1.0.0 || *', '* || 1.0.0', '1.0.0 || >=2.0.0']) assert.ok(kinds(spec).includes('wildcard-version'), spec);
  for (const spec of ['workspace:*', 'npm:other@^1.0.0', 'patch:a@1.0.0']) assert.ok(kinds(spec).includes('unpinned-source'), spec);
  for (const spec of ['^1.2.3', '~1.2', '1.2.3', '>=1.0.0 <2.0.0', '^1.0.0 || ^2.0.0', '1.0.0 - 2.0.0']) assert.ok(!kinds(spec).some((k) => ['wildcard-version', 'unpinned-source'].includes(k)), `bounded range is not flagged: ${spec}`);
});

test('r1 N7/N8: more spellings are found (globalThis.eval, vm.runInNewContext, setTimeout("code"), Python exec, PHP eval, Function("...")), and only rules that applied to an examined file count as evaluated', () => {
  const one = (file, line) => scanStaticRisks({ files: { [file]: line } }).hits.map((h) => h.rule);
  assert.deepEqual(one('a.js', 'globalThis.eval(x)'), ['eval']);
  assert.deepEqual(one('a.js', 'vm.runInNewContext(code, ctx)'), ['vm-run']);
  assert.deepEqual(one('a.js', 'setTimeout("doIt()", 10)'), ['string-timer']);
  assert.deepEqual(one('a.py', 'exec(code)'), ['py-exec']);
  assert.deepEqual(one('a.php', 'eval($x);'), ['eval']);
  assert.deepEqual(one('a.js', 'const f = Function("a", body)'), ['new-function']);
  assert.deepEqual(one('a.js', 'obj.eval(1); setTimeout(fn, 10); const evaluate = 1; myexec(1)'), []);
  const js = scanStaticRisks({ files: { 'a.js': 'export const a = 1;\n' } });
  assert.ok(!js.rules.includes('py-exec') && js.rules.includes('eval'), 'go/php/python-only rules are not evaluated on a JS-only tree');
  assert.equal(staticGateResult('g', js).counts.total, js.rules.length);
});

test('r1 N9: the real-path containment check and the maxFiles cap are each pinned', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-'));
  for (const f of ['a.js', 'b.js', 'c.js', 'd.js']) fs.writeFileSync(path.join(root, f), 'x\n');
  const out = readTreeForScan(root, { realpath: (p) => (p.endsWith('b.js') ? '/somewhere/else/b.js' : fs.realpathSync(p)) });
  assert.ok(!('b.js' in out.files), 'a file whose real path leaves the root is not read');
  assert.ok(out.skipped.some((s) => s.path === 'b.js' && /outside the root/.test(s.reason)));
  assert.ok('a.js' in out.files);
  const capped = readTreeForScan(root, { maxFiles: 2 });
  assert.equal(Object.keys(capped.files).length, 2);
  assert.ok(capped.skipped.some((s) => /stopped at 2 files/.test(s.reason)));
  const r = secretScanResult('s', scanSecrets({ files: capped.files, skipped: capped.skipped }));
  assert.ok(r.findings.some((f) => f.kind === 'not-scanned' && /stopped at 2 files/.test(f.message)), 'the cap reaches the result');
});

test('r1 B5: a requirements.txt line holding a token prints no part of it, and an unexaminable manifest reads sensibly', () => {
  const tok = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const r = checkDependencies({ files: { 'requirements.txt': `${tok}\nflask==2.0.1\n` } });
  const res = dependencyResult('d', r);
  assert.equal(res.state, 'fail');
  assert.ok(r.findings.some((f) => f.kind === 'unpinned-requirement' && /line 1/.test(f.message)));
  for (const frag of [tok, tok.slice(0, 8), tok.slice(0, 4)]) assert.ok(!dump(r).includes(frag) && !dump(res).includes(frag), `no fragment of the requirement text: ${frag}`);
  const only = dependencyResult('d', checkDependencies({ files: {}, skipped: [{ path: 'package.json', reason: 'unreadable' }] }));
  assert.equal(only.state, 'fail');
  assert.doesNotMatch(only.reason, /1 of 0/);
});

test('r1 R8: a stat failure on a file is listed as unreadable and does not abort the read path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qst-'));
  fs.writeFileSync(path.join(root, 'a.js'), 'x\n'); fs.writeFileSync(path.join(root, 'b.js'), 'y\n');
  const out = readTreeForScan(root, { stat: (p) => { if (p.endsWith('b.js')) throw new Error('EIO'); return fs.statSync(p); } });
  assert.equal(out.files['a.js'], 'x\n');
  assert.equal(out.files['b.js'], null);
  assert.ok(out.skipped.some((s) => s.path === 'b.js' && s.reason === 'unreadable'));
});
