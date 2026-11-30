import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import cp from 'node:child_process';

const FILES = ['core/forge-tools.js', 'core/forge-agent.js', 'core/forge-helper-client.js', 'tools/game-templates.js', 'tools/game-tools.js'];
function world() {
  const ls = {}; const store = { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; } };
  const ctx = { Forge: { modules: { register() {} } }, localStorage: store, console, setTimeout, clearTimeout };
  ctx.globalThis = ctx; vm.createContext(ctx);
  for (const f of FILES) vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: f });
  return ctx.Forge;
}
const has = p => cp.spawnSync(p, ['--version']).status === 0;
function materialize(F, name) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'game-')); for (const [f, c] of Object.entries(F.gameTemplates[name].files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); } return d; }

test('four templates exist and every file is non-empty, no stock images or downloads inside', () => {
  const F = world(); const T = F.gameTemplates;
  assert.deepEqual(Object.keys(T).sort(), ['cpp-cmake', 'godot-2d', 'pygame', 'web-canvas']);
  for (const [n, t] of Object.entries(T)) for (const [f, c] of Object.entries(t.files)) { assert.ok(c.length > (path.basename(f).startsWith('.') ? 3 : 20), n + '/' + f); assert.ok(!/https?:\/\//.test(c) && !/\.(png|jpg|jpeg|gif)\b/i.test(c), n + '/' + f + ' has a link or image'); }
});
test('web-canvas: game.js parses and index.html loads it', () => {
  const F = world(), d = materialize(F, 'web-canvas');
  assert.equal(cp.spawnSync('node', ['--check', path.join(d, 'game.js')]).status, 0);
  assert.match(fs.readFileSync(path.join(d, 'index.html'), 'utf8'), /game\.js/);
});
test('godot-2d: project file, scene reference and script are consistent; scripts use tabs only', () => {
  const F = world(), d = materialize(F, 'godot-2d');
  const proj = fs.readFileSync(path.join(d, 'project.godot'), 'utf8');
  assert.match(proj, /config_version=5/);
  const main = /run\/main_scene="res:\/\/([^"]+)"/.exec(proj)[1]; assert.ok(fs.existsSync(path.join(d, main)));
  const scene = fs.readFileSync(path.join(d, main), 'utf8');
  const sp = /path="res:\/\/([^"]+)"/.exec(scene)[1]; assert.ok(fs.existsSync(path.join(d, sp)));
  const gd = fs.readFileSync(path.join(d, 'main.gd'), 'utf8');
  assert.ok(!/^ +\S/m.test(gd), 'no space indentation in GDScript'); assert.match(gd, /^extends Node2D/);
  assert.ok(gd.split('\n').filter(l => /:\s*$/.test(l) && /^(func|if|elif|else|for|while)/.test(l.trim())).length > 5);
});
test('pygame: compiles, and the game logic passes its own tests (with a small stand-in for pygame)', () => {
  const py = has('python3') ? 'python3' : (has('python') ? 'python' : null);
  if (!py) return;
  const F = world(), d = materialize(F, 'pygame');
  for (const f of ['main.py', 'test_game.py']) assert.equal(cp.spawnSync(py, ['-m', 'py_compile', path.join(d, f)]).status, 0, f);
  fs.mkdirSync(path.join(d, 'stub'));
  fs.writeFileSync(path.join(d, 'stub', 'pygame.py'), 'class Rect:\n    def __init__(s,x,y,w,h): s.x,s.y,s.w,s.h=x,y,w,h\n    @property\n    def top(s): return s.y\n    def colliderect(s,o): return s.x<o.x+o.w and o.x<s.x+s.w and s.y<o.y+o.h and o.y<s.y+s.h\n    def __getattr__(s,n): raise AttributeError(n)\n');
  const r = cp.spawnSync(py, ['-c', 'import sys;sys.path[:0]=["stub","."];import pygame,main,test_game;import inspect\nfor n,f in inspect.getmembers(test_game,inspect.isfunction):\n    if n.startswith("test_"): f()\nprint("ok")'], { cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /ok/);
});
test('cpp-cmake: configures, builds with warnings on, test passes, game plays from piped input', () => {
  if (!has('cmake')) return;
  const F = world(), d = materialize(F, 'cpp-cmake');
  const run = (c, a) => cp.spawnSync(c, a, { cwd: d, encoding: 'utf8' });
  assert.equal(run('cmake', ['-S', '.', '-B', 'build']).status, 0);
  const b = run('cmake', ['--build', 'build', '--config', 'Debug']); assert.equal(b.status, 0, b.stdout + b.stderr); assert.ok(!/warning/i.test(b.stdout + b.stderr), 'no warnings');
  const t = run('ctest', ['--test-dir', 'build', '-C', 'Debug', '--output-on-failure']); assert.equal(t.status, 0, t.stdout);
  const exe = [path.join(d, 'build', 'guess'), path.join(d, 'build', 'guess.exe'), path.join(d, 'build', 'Debug', 'guess.exe'), path.join(d, 'build', 'Release', 'guess.exe')].find(p => fs.existsSync(p));
  assert.ok(exe, 'built game executable exists');
  const g = cp.spawnSync(exe, { input: Array.from({ length: 100 }, (_, i) => i + 1).join('\n') + '\n', encoding: 'utf8', timeout: 10000 });
  assert.equal(g.status, 0); assert.match(g.stdout, /Correct in \d+ tries/);
});
test('sprites and palettes: deterministic, valid, no scripts, bad input refused', async () => {
  const F = world(); const T = F.tools;
  for (const k of ['ship', 'coin', 'heart', 'star', 'tile', 'slime', 'gem']) { const r = await T.run('game.sprite', { kind: k, color: '#ff8800' }); assert.equal(r.ok, true, k); assert.match(r.result, /^<svg [^>]*viewBox="0 0 64 64"/); assert.ok(!/script|onload|href/i.test(r.result)); }
  assert.equal((await T.run('game.sprite', { kind: 'dragon' })).ok, false);
  assert.equal((await T.run('game.sprite', { kind: 'ship', color: 'red" onload="x' })).ok, false);
  const a = await T.run('game.palette', { seed: 'forest' }), b = await T.run('game.palette', { seed: 'forest' }), c = await T.run('game.palette', { seed: 'desert' });
  assert.equal(JSON.stringify(a.result), JSON.stringify(b.result)); assert.notEqual(JSON.stringify(a.result), JSON.stringify(c.result));
  for (const v of Object.values(a.result)) assert.match(v, /^#[0-9a-f]{6}$/);
});
test('scaffold writes every file through the helper, refuses bad names and unknown templates', async () => {
  const F = world(); const writes = [];
  F.helper.connected = () => true;
  F.helper.call = async (p, b) => { writes.push([p, b.path]); return { path: '/proj/' + b.path, undoId: 'u' + writes.length, created: true }; };
  const r = await F.tools.run('game.scaffold', { template: 'pygame', name: 'my-game' });
  assert.equal(r.ok, true); assert.ok(writes.every(w => w[0] === '/fs/write' && w[1].startsWith('my-game/')));
  assert.equal(writes.length, Object.keys(F.gameTemplates.pygame.files).length);
  for (const n of ['../x', 'a b', '-rf', 'a/b', '']) assert.equal((await F.tools.run('game.scaffold', { template: 'pygame', name: n })).ok, false, n);
  assert.equal((await F.tools.run('game.scaffold', { template: 'nope', name: 'x' })).ok, false);
});
test('verify picks real checks for the folder and reports the real output', async () => {
  const F = world(); const ran = [];
  F.helper.connected = () => true;
  F.helper.call = async (p) => p === '/fs/list' ? { entries: [{ name: 'main.py' }, { name: 'CMakeLists.txt' }, { name: 'game.js' }, { name: '-evil.py' }] } : { tools: { python: '3', cmake: '3', ctest: '3', node: '1' } };
  F.helper.run = async (prog, args) => { ran.push(prog + ' ' + args.join(' ')); return { exit: 0, output: 'fine' }; };
  const r = await F.tools.run('game.verify', { project: 'g' });
  assert.equal(r.ok, true); assert.ok(ran.includes('python -m py_compile main.py') && ran.some(x => x.startsWith('cmake --build')) && ran.includes('node --check game.js'));
  assert.ok(!ran.some(x => x.includes('-evil')), 'dash-leading file names are never passed');
  assert.match(r.result, /exit 0/);
});
