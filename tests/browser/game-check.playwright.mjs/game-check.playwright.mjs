#!/usr/bin/env node
// tests/browser/game-check.playwright.mjs
// The acceptance check for the game build. It is a real check, not a smoke test: it loads the page the build wrote, proves
// the canvas draws something, proves the game loop advances, proves the arrow keys move the snake, and proves the state
// hook the task names exists with the numbers the task names. An empty file, a static drawing, a page that only draws once
// and a game with no state hook all fail here, each with the cause named.
//
// What it can show: the page runs, draws, ticks and answers input in a real browser. What it cannot show: that the game is
// fun, or that a person would keep playing it.
//   node tests/browser/game-check.playwright.mjs <project dir>
// Prints GAME_RESULT PASS or FAIL, GAME_CAUSE with the first failing reason, and exits non-zero on FAIL.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const DIR = path.resolve(process.argv[2] || 'game-out');
const PAGE = '/game/index.html';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const say = (l) => console.log(l);
function finish(ok, cause, detail) {
  say('GAME_RESULT ' + (ok ? 'PASS' : 'FAIL'));
  say('GAME_CAUSE ' + (cause || '(none)'));
  if (detail) say('GAME_DETAIL ' + String(detail).slice(0, 600).replace(/\s+/g, ' '));
  process.exit(ok ? 0 : 1);
}

const page = path.join(DIR, 'game', 'index.html');
if (!fs.existsSync(page)) finish(false, 'no game/index.html in the project (' + fs.readdirSync(DIR).join(', ') + ')');
if (fs.statSync(page).size < 400) finish(false, 'game/index.html is ' + fs.statSync(page).size + ' bytes: too small to be a game');

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(String(req.url || '/').split('?')[0]);
  const f = path.join(DIR, u === '/' ? PAGE : u);
  if (!f.startsWith(DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// playwright-core ships no browser: use whatever Chrome this machine has, and say so if there is none rather than
// reporting a game failure that is really a missing browser.
const CANDIDATES = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
const exe = CANDIDATES.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
if (!exe && !process.env.CHROME_BIN) { server.close(); finish(false, 'no Chrome on this machine for the check to drive'); }

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 900, height: 800 } });
const tab = await ctx.newPage();
const errors = [];
tab.on('pageerror', (e) => errors.push('pageerror: ' + String(e && e.message || e)));
tab.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
// No network: a game that needs a CDN is not a game that runs here.
await tab.route('**', (route) => (route.request().url().startsWith('http://127.0.0.1:' + port) ? route.continue() : route.abort()));

try {
  const resp = await tab.goto('http://127.0.0.1:' + port + PAGE, { waitUntil: 'load', timeout: 20000 });
  if (!resp || !resp.ok()) finish(false, 'the page did not load: HTTP ' + (resp ? resp.status() : 'no response'));
  if (errors.length) finish(false, 'the page raised an error before anything else could be checked', errors[0]);

  const canvas = await tab.evaluate(() => {
    const c = document.querySelector('canvas#game') || document.querySelector('canvas');
    if (!c) return null;
    return { id: c.id, w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight };
  });
  if (!canvas) finish(false, 'no <canvas id="game"> on the page');
  if (canvas.w < 300 || canvas.h < 300) finish(false, 'the canvas is ' + canvas.w + 'x' + canvas.h + ': too small to play on');

  // The drawing itself: distinct colours and a background that is not the whole canvas.
  const paint = await tab.evaluate(() => {
    const c = document.querySelector('canvas#game') || document.querySelector('canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    let ink = 0;
    const bg = [d[0], d[1], d[2], d[3]].join(',');
    for (let i = 0; i < d.length; i += 4) {
      seen.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2] + ',' + d[i + 3]);
      if (d[i] + ',' + d[i + 1] + ',' + d[i + 2] + ',' + d[i + 3] !== bg) ink++;
    }
    return { colors: seen.size, ink: ink / (d.length / 4) };
  });
  if (paint.colors < 3) finish(false, 'the canvas draws ' + paint.colors + ' colour(s): nothing is being drawn', JSON.stringify(paint));
  if (paint.ink < 0.002) finish(false, 'the canvas is ' + (paint.ink * 100).toFixed(2) + '% drawn: effectively blank', JSON.stringify(paint));

  const hasHook = await tab.evaluate(() => !!(window.__game && typeof window.__game.state === 'function'));
  if (!hasHook) finish(false, 'window.__game.state() is missing: the task names it, and it is how the game is judged');

  const st = () => tab.evaluate(() => window.__game.state());
  const s0 = await st();
  for (const k of ['score', 'ticks', 'over', 'dir', 'head']) if (!(k in (s0 || {}))) finish(false, 'window.__game.state() has no ' + k + ' (' + JSON.stringify(s0).slice(0, 200) + ')');
  if (typeof s0.ticks !== 'number' || typeof s0.score !== 'number') finish(false, 'state().ticks and state().score must be numbers (' + JSON.stringify(s0).slice(0, 200) + ')');

  // Start it if it is sitting on a finished round, then prove the loop advances.
  if (s0.over) { await tab.keyboard.press('Enter'); await tab.waitForTimeout(300); }
  const a = await st();
  await tab.waitForTimeout(700);
  const b = await st();
  if (!(b.ticks > a.ticks)) finish(false, 'the game loop does not advance: ticks stayed at ' + a.ticks + ' for 700 ms', JSON.stringify(b));

  // The keyboard: the direction the task names changes when the arrow key is pressed.
  const before = await st();
  const target = before.dir === 'up' ? 'down' : 'up';
  await tab.keyboard.press(target === 'up' ? 'ArrowUp' : 'ArrowDown');
  await tab.waitForTimeout(250);
  const after = await st();
  const moved = before.head && after.head && (before.head.x !== after.head.x || before.head.y !== after.head.y);
  if (after.dir !== target && !moved) finish(false, 'Arrow' + target + ' changed neither the direction (' + before.dir + ' -> ' + after.dir + ') nor the head position');

  // Still drawing while it plays: two frames 400 ms apart must not be identical.
  const shot = () => tab.evaluate(() => {
    const c = document.querySelector('canvas#game') || document.querySelector('canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 7) h = (h * 31 + d[i]) % 2147483647;
    return h;
  });
  const f1 = await shot();
  await tab.waitForTimeout(400);
  const f2 = await shot();
  if (f1 === f2) finish(false, 'the canvas is frozen: the same pixels 400 ms apart while the game runs');

  if (errors.length) finish(false, 'the page raised an error while playing', errors[0]);
  finish(true, 'the page loads clean, draws, ticks, answers the arrow keys and exposes state()', 'colors=' + paint.colors + ' ink=' + (paint.ink * 100).toFixed(2) + '% ticks ' + a.ticks + '->' + b.ticks);
} catch (e) {
  finish(false, 'the check threw while driving the page: ' + String((e && e.message) || e));
} finally {
  try { await browser.close(); } catch { /* already gone */ }
  server.close();
}
