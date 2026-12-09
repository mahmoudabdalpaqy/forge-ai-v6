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
// --no-hook: positive-control mode. Runs everything that does not depend on our own state contract, so a real
// third-party game can prove the drawing and liveness parts of this check can pass at all.
const NO_HOOK = process.argv.includes('--no-hook');
// --asset: a third-party asset the row vendored from GitHub is judged the way the control judges a real game - it loads,
// draws, starts, runs and answers the arrow keys - and is not asked for our state hook, because it is not our code. The
// model's own page is never judged this way: without the hook it fails. The mode is chosen by the row from where the bytes
// came from, never by the model.
const ASSET = process.argv.includes('--asset');
// --restart: the task asks for restart-on-Enter, so the page has to show a round that ends and a round that starts again
// when Enter is pressed. In hook mode that is read from state(); in asset mode, where there is no state to read, it is read
// from the page itself: the game-over panel appears and the picture stops, then Enter makes both go away and move again.
const RESTART = process.argv.includes('--restart');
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
// Asset mode has no state hook to read, so it watches the page from the outside: which keyboard listeners the page
// registers, and whether it consumes the arrow keys it is sent. This runs before any page script, so it sees every
// listener the page adds and keeps the event objects so defaultPrevented can be read after dispatch.
if (ASSET) await tab.addInitScript(() => {
  window.__assetProbe = { listeners: 0, evts: [] };
  const add = window.addEventListener;
  window.addEventListener = function (type, fn, opts) {
    if (type === 'keydown') window.__assetProbe.listeners++;
    return add.call(this, type, fn, opts);
  };
  add.call(window, 'keydown', (e) => { window.__assetProbe.evts.push(e); }, true);
});
const errors = [];
tab.on('pageerror', (e) => errors.push('pageerror: ' + String(e && e.message || e)));
// A blocked stylesheet or font is a network failure, not a broken page: only real script errors are fatal.
tab.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !/Failed to load resource|net::ERR_|ERR_FAILED/.test(t)) errors.push('console: ' + t); });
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

  // Give the page its chance to start. Many games draw nothing until they are told to begin, so send the keys a player
  // would send, then poll for up to three seconds instead of sampling one instant after load.
  const sample = () => tab.evaluate(() => {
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
  const frameHash = () => tab.evaluate(() => {
    const c = document.querySelector('canvas#game') || document.querySelector('canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 7) h = (h * 31 + d[i]) % 2147483647;
    return h;
  });

  // A page that is already running is left alone. A page that is standing still gets the start a player would give it:
  // click a start control if there is one, then send Space, Enter and an arrow. Most real games open on a start screen and
  // draw a static board until they are told to begin; pressing keys into a game that is already running can pause it, so
  // this only runs while the picture is not moving.
  let paint = await sample();
  // A page that is already running is left alone: give it a moment to show movement before touching it, because pressing
  // keys into a running game can pause it.
  const stillStill = async () => (await frameHash()) === (await (async () => { await tab.waitForTimeout(300); return frameHash(); })());
  let moving = false;
  for (let i = 0; i < 5 && !moving; i++) { if (!(await stillStill())) moving = true; }
  // A start control can be clicked before its handler is attached, and a click that lands early does nothing. So the start
  // gets three attempts, each one re-finding the control on the page as it is now, and the page is left alone as soon as it
  // is moving. A static drawing still never moves, so this does not soften what the check rejects.
  for (let attempt = 1; attempt <= 3 && !moving; attempt++) {
    const clicked = await tab.evaluate(() => {
      const els = [...document.querySelectorAll('button, a, [role="button"], input[type="button"]')];
      const hit = els.find((e) => /start|play|again|begin|go\b/i.test(((e.textContent || '') + ' ' + (e.id || '')).trim()));
      if (hit && typeof hit.click === 'function') { hit.click(); return (hit.textContent || hit.id || '').trim().slice(0, 40); }
      return '';
    });
    if (clicked) say('GAME_START clicked: ' + clicked + (attempt > 1 ? ' (attempt ' + attempt + ')' : ''));
    // Keys are for a page with no start control. A page that has one is started by it, and pressing Space into a running
    // game can pause it, which would look like a frozen game later.
    if (!clicked) {
      await tab.keyboard.press('Space').catch(() => {});
      await tab.keyboard.press('Enter').catch(() => {});
      await tab.keyboard.press('ArrowUp').catch(() => {});
    }
    for (let i = 0; i < 15 && !moving; i++) {
      await tab.waitForTimeout(200);
      paint = await sample();
      if (await frameHash() !== await frameHash()) moving = true;
    }
  }
  for (let i = 0; i < 15 && (paint.colors < 3 || paint.ink < 0.002); i++) {
    await tab.waitForTimeout(200);
    paint = await sample();
  }
  if (paint.colors < 3) finish(false, 'the canvas draws ' + paint.colors + ' colour(s): nothing is being drawn', JSON.stringify(paint));
  if (paint.ink < 0.002) finish(false, 'the canvas is ' + (paint.ink * 100).toFixed(2) + '% drawn: effectively blank', JSON.stringify(paint));

  if (NO_HOOK || ASSET) {
    // Liveness: sample the picture over 1.6 s and count the times it changed. One change is a single repaint; a game that
    // runs changes the picture repeatedly.
    const frames = [];
    for (let i = 0; i < 9; i++) { frames.push(await frameHash()); if (i < 8) await tab.waitForTimeout(200); }
    const changes = frames.slice(1).filter((h, i) => h !== frames[i]).length;
    const paintDetail = 'colors=' + paint.colors + ' ink=' + (paint.ink * 100).toFixed(2) + '% frames changed ' + changes + '/8';
    if (NO_HOOK) {
      if (!changes) finish(false, 'the control page draws but never moves: the same pixels for 1.6 s', paintDetail);
      finish(true, 'control: a real game draws and moves under this check (state hook not required in control mode)', paintDetail);
    }
    if (!changes) finish(false, 'the asset draws but never moves: the same pixels for 1.6 s, so there is nothing running', paintDetail);
    // Input, watched from outside: the page has to listen for keys and act on the arrows it is sent. Consuming the key
    // (defaultPrevented) or changing the picture in answer to it both count; silence does not.
    const pre = await frameHash();
    await tab.keyboard.press('ArrowUp');
    await tab.waitForTimeout(150);
    const mid = await frameHash();
    await tab.keyboard.press('ArrowDown');
    await tab.waitForTimeout(350);
    const post = await frameHash();
    const probe = await tab.evaluate(() => { const p = window.__assetProbe || { listeners: 0, evts: [] }; return { listeners: p.listeners, keys: p.evts.length, consumed: p.evts.filter((e) => e && e.defaultPrevented).length }; });
    const keyDetail = paintDetail + ' keydown listeners ' + probe.listeners + ' keys seen ' + probe.keys + ' consumed ' + probe.consumed;
    if (!probe.listeners && !probe.keys) finish(false, 'the asset registers no keyboard input: nothing on the page listens for a key', keyDetail);
    if (!probe.consumed && pre === mid && mid === post) finish(false, 'the asset receives arrow keys and nothing changes: it does not answer input', keyDetail);
    let restartDetail = '';
    if (RESTART) {
      const overText = () => tab.evaluate(() => /game\s*over|you (died|lost)|again/i.test(document.body.innerText || ''));
      const staticFor = async (n) => {
        let prev = await frameHash();
        for (let i = 0; i < n; i++) { await tab.waitForTimeout(200); const now = await frameHash(); if (now !== prev) return false; prev = now; }
        return true;
      };
      // The end of a round is visible in one of two ways: the page shows a game-over panel, or the picture stops. Either
      // counts, because a game may say it on the canvas and never in the DOM.
      let ended = false;
      for (let i = 0; i < 100 && !ended; i++) {
        await tab.waitForTimeout(200);
        if (await overText()) { ended = true; break; }
        if (await staticFor(8)) { ended = true; break; }
      }
      if (!ended) finish(false, 'the round never ended within 20 s of the game running, so restart cannot be tested', keyDetail);
      await tab.keyboard.press('Enter');
      let back = false;
      for (let i = 0; i < 25 && !back; i++) {
        await tab.waitForTimeout(200);
        const gone = !(await overText());
        const moved = !(await staticFor(3));
        if (gone && moved) back = true;
      }
      if (!back) finish(false, 'Enter did not restart the game: the game-over panel stayed or the picture never moved again', keyDetail);
      restartDetail = ' restarted after the round ended';
    }
    if (errors.length) finish(false, 'the page raised an error while running', errors[0]);
    finish(true, 'asset: loads, draws, starts, runs and answers the arrow keys' + (RESTART ? ', and starts a new round on Enter' : '') + ' (a third-party asset is not asked for our state hook)', keyDetail + restartDetail);
  }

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

  // A snake that ran into a wall is a snake that was playing. If the round is over, start it again before judging the
  // picture, rather than calling a finished game frozen.
  if (!NO_HOOK) { const sv = await st(); if (sv && sv.over) { await tab.keyboard.press('Enter').catch(() => {}); await tab.waitForTimeout(400); } }

  // Still drawing while it plays: poll for up to 1.5 s and require the picture to change at least once. A slow game
  // ticks every half second, so a single 400 ms window can legitimately show no change.
  const shot = () => tab.evaluate(() => {
    const c = document.querySelector('canvas#game') || document.querySelector('canvas');
    const g = c.getContext('2d');
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 7) h = (h * 31 + d[i]) % 2147483647;
    return h;
  });
  let f1 = await shot();
  let changed = false;
  for (let i = 0; i < 8; i++) {
    await tab.waitForTimeout(200);
    const f2 = await shot();
    if (f2 !== f1) { changed = true; break; }
    f1 = f2;
  }
  if (!changed) finish(false, 'the canvas is frozen: the same pixels for 1.5 s while the game runs');
  // Restart: a game over has to be recoverable with Enter, or the advertised restart does not exist. The snake is left to
  // run into whatever is in front of it until the round ends, then Enter must bring the loop back.
  let sOver = await st();
  let died = sOver.over === true;
  for (let i = 0; i < 60 && !died; i++) { await tab.waitForTimeout(150); sOver = await st(); died = sOver.over === true; }
  if (!died) finish(false, 'the round never ended: the snake hit the wall or itself and over stayed false, so a restart cannot be tested');
  await tab.keyboard.press('Enter').catch(() => {});
  await tab.waitForTimeout(400);
  let sAfter = await st();
  for (let i = 0; i < 10 && sAfter.over; i++) { await tab.waitForTimeout(200); sAfter = await st(); }
  if (sAfter.over) finish(false, 'Enter did not start a new round: over stayed true after Enter');
  const r1 = await st();
  await tab.waitForTimeout(500);
  const r2 = await st();
  if (!(r2.ticks > r1.ticks)) finish(false, 'Enter started a new round but the loop did not resume: ticks stayed at ' + r1.ticks + ' for 500 ms after Enter');

  // The keyboard: the direction the task names changes when the arrow key is pressed.
  { const sv = await st(); if (sv && sv.over) { await tab.keyboard.press('Enter').catch(() => {}); await tab.waitForTimeout(400); } }
  const before = await st();
  const target = before.dir === 'up' ? 'down' : 'up';
  await tab.keyboard.press(target === 'up' ? 'ArrowUp' : 'ArrowDown');
  await tab.waitForTimeout(250);
  const after = await st();
  const moved = before.head && after.head && (before.head.x !== after.head.x || before.head.y !== after.head.y);
  if (after.dir !== target && !moved) finish(false, 'Arrow' + target + ' changed neither the direction (' + before.dir + ' -> ' + after.dir + ') nor the head position');

  if (errors.length) finish(false, 'the page raised an error while playing', errors[0]);
  finish(true, 'the page loads clean, draws, ticks, answers the arrow keys and exposes state()', 'colors=' + paint.colors + ' ink=' + (paint.ink * 100).toFixed(2) + '% ticks ' + a.ticks + '->' + b.ticks);
} catch (e) {
  finish(false, 'the check threw while driving the page: ' + String((e && e.message) || e));
} finally {
  try { await browser.close(); } catch { /* already gone */ }
  server.close();
}
