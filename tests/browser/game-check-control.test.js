// The positive control for the game acceptance check, in the suite.
//
// A check that has never been shown to pass anything is not evidence: if
// tests/browser/game-check.playwright.mjs could not pass a real game, a FAIL it
// reports on a built page would say nothing about the page. These tests run the
// real check against a vendored MIT snake (tests/fixtures/snake-mit, unmodified,
// pinned commit) and require it to PASS, and against pages that only look like
// games and require it to FAIL. Each verdict is read from the check's own
// GAME_RESULT line and exit code, not inferred.
//
// What this proves: the check can distinguish a running game from a drawing, on
// this machine, in this repository. What it does not prove: that the game is fun,
// or that the check's other modes are fair. It needs Chrome, the same way the
// check does; with no Chrome on the machine these tests skip with that cause
// rather than passing quietly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHECK = 'tests/browser/game-check.playwright.mjs';
const VENDORED = 'tests/fixtures/snake-mit/PLAY.html';
const RESTARTABLE = 'tests/fixtures/snake-with-restart.html';
const NO_CHROME = 'no Chrome on this machine';

// A page that draws a snake once and never runs: no loop, no keys, no state hook.
const STATIC = `<!doctype html><html><head><meta charset="utf-8"><title>a static drawing</title></head><body>
<canvas id="c" width="400" height="400"></canvas>
<script>
/* This is the page the check must reject: it puts pixels on a canvas and stops.
   It has no animation frame, no key handler and no state hook, so everything the
   check asks about liveness has to come back false. */
var ctx = document.getElementById('c').getContext('2d');
ctx.fillStyle = '#0f0';
ctx.fillRect(100, 100, 20, 20); ctx.fillRect(120, 100, 20, 20); ctx.fillRect(140, 100, 20, 20);
ctx.fillStyle = '#f00';
ctx.fillRect(220, 220, 20, 20);
</script></body></html>`;

function projectFrom(html) {
  const dir = mkdtempSync(path.join(tmpdir(), 'game-control-'));
  mkdirSync(path.join(dir, 'game'), { recursive: true });
  writeFileSync(path.join(dir, 'game', 'index.html'), html);
  return dir;
}

function run(dir, ...flags) {
  const r = spawnSync(process.execPath, [CHECK, dir, ...flags], { encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return {
    code: r.status,
    result: (out.match(/GAME_RESULT (\w+)/) || [])[1] || null,
    cause: (out.match(/GAME_CAUSE (.*)/) || [])[1] || '',
    out,
  };
}

const skipIfNoChrome = (t, r) => {
  if (r.cause.includes(NO_CHROME)) {
    t.skip(`this machine has no Chrome for the check to drive: ${r.cause}`);
    return true;
  }
  return false;
};

test('the check passes a real vendored snake game', (t) => {
  const vendored = readFileSync(VENDORED, 'utf8');
  assert.ok(vendored.length > 4000, 'the vendored game is the real file, not a placeholder');
  const r = run(projectFrom(vendored), '--asset');
  if (skipIfNoChrome(t, r)) return;
  assert.equal(r.result, 'PASS', `the asset judgement must pass a real game; it said ${r.result} (${r.cause})`);
  assert.equal(r.code, 0, 'and exit zero');
});

test('the check rejects a page that draws once and never runs', (t) => {
  const r = run(projectFrom(STATIC), '--asset');
  if (skipIfNoChrome(t, r)) return;
  assert.equal(r.result, 'FAIL', 'a static drawing must not pass the asset judgement');
  assert.notEqual(r.code, 0, 'and the exit code says so');
});

test('the hook judgement rejects the same page, so the hook is not decoration', (t) => {
  const r = run(projectFrom(STATIC));
  if (skipIfNoChrome(t, r)) return;
  assert.equal(r.result, 'FAIL');
  assert.notEqual(r.code, 0);
});

test('the restart half passes a game that restarts and fails one that cannot', (t) => {
  const pass = run(projectFrom(readFileSync(RESTARTABLE, 'utf8')), '--asset', '--restart');
  if (skipIfNoChrome(t, pass)) return;
  assert.equal(pass.result, 'PASS', `the game that restarts must pass the restart half; it said ${pass.result} (${pass.cause})`);
  const fail = run(projectFrom(readFileSync(VENDORED, 'utf8')), '--asset', '--restart');
  assert.equal(fail.result, 'FAIL', 'the vendored snake has no restart, so the restart half must reject it');
  assert.notEqual(fail.code, 0);
});
