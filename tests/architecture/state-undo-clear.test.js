// D3, state ownership: undo, clear and new-project used to assign the project map directly and call save() themselves, which
// contradicts tools/web-tools.js (replaceFiles is documented as the ONE write that keeps the editor, the preview and save() in
// step). These tests run the real handlers from app.js against the real replaceFiles and check the write they now make.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
// The statement that starts at `start`, taken up to the point where its braces balance again: the clear and new-project
// handlers close a block that opened on an earlier line, so a line slice would cut them in half.
const line = (start) => {
  const i = SRC.indexOf(start);
  assert.ok(i >= 0, 'app.js still holds ' + start + ' where this test expects it');
  let depth = 0;
  for (let j = i; j < SRC.length; j++) {
    const ch = SRC[j];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return SRC.slice(i, j + 1); }
  }
  throw new Error('unbalanced statement for ' + start);
};

function harness() {
  const log = { save: 0, render: 0, redraw: 0, events: [] };
  const els = {};
  const ctx = { console };
  ctx.globalThis = ctx;
  ctx.$ = (s) => (els[s] || (els[s] = {}));
  ctx.files = { 'a.js': 'A' };
  ctx.hist = [{ role: 'user', content: 'hi' }];
  ctx.snaps = [{ '.env': 'SECRET' }, { 'b.js': 'B' }]; // the last one is what undo pops
  ctx.sanitizeFilesMap = (m) => { const o = {}; for (const k of Object.keys(m || {})) if (k.charAt(0) !== '.') o[k] = m[k]; return o; };
  ctx.save = () => { log.save++; };
  ctx.render = () => { log.render++; };
  ctx.redraw = () => { log.redraw++; };
  ctx.alert = () => { log.alerted = true; };
  ctx.confirm = () => true;
  ctx.Forge = { state: {}, events: { emit: (n, p) => log.events.push([n, p]) } };
  vm.createContext(ctx);
  vm.runInContext(line('Forge.state.replaceFiles='), ctx, { filename: 'app.js:replaceFiles' });
  vm.runInContext(line("$('#undo').onclick="), ctx, { filename: 'app.js:undo' });
  vm.runInContext(line("$('#clr').onclick="), ctx, { filename: 'app.js:clear' });
  vm.runInContext(line("$('#newp').onclick="), ctx, { filename: 'app.js:newproject' });
  return { ctx, log, els };
}

test('state: undo writes through replaceFiles, so the map is sanitized, saved and announced', () => {
  const { ctx, log, els } = harness();
  els['#undo'].onclick();
  assert.deepEqual(Object.keys(ctx.files), ['b.js'], 'the undone snapshot is sanitized before it becomes the project');
  assert.equal(log.save, 1, 'saved exactly once, by the write');
  // the payload is built inside the vm, so it is compared as plain data rather than across realms
  assert.equal(JSON.stringify(log.events), JSON.stringify([['files:changed', { count: 1, reason: 'undo' }]]), 'the change is announced with its reason');
  assert.equal(log.render, 1, 'the editor is redrawn once');
  assert.equal(ctx.snaps.length, 1, 'the snapshot is consumed');
});

test('state: undo with nothing to undo writes nothing and says so', () => {
  const { ctx, log, els } = harness();
  ctx.snaps = [];
  els['#undo'].onclick();
  assert.equal(log.save, 0, 'no save');
  assert.deepEqual(log.events, [], 'no event');
  assert.equal(log.alerted, true, 'the user is told');
});

test('state: clear and new project empty the project through the same write', () => {
  for (const sel of ['#clr', '#newp']) {
    const { ctx, log, els } = harness();
    els[sel].onclick();
    assert.deepEqual(ctx.files, {}, sel + ': the project map is empty');
    assert.equal(ctx.hist.length, 0, sel + ': the chat is empty');
    assert.equal(ctx.snaps.length, 0, sel + ': the snapshots are gone');
    assert.equal(log.save, 1, sel + ': saved once, by the write');
    assert.equal(JSON.stringify(log.events.map((e) => e[0]).sort()), JSON.stringify(['files:changed', 'project:cleared']), sel + ': both announcements are made');
    assert.equal(log.redraw + log.render, 2, sel + ': the chat and the editor are redrawn');
  }
});
