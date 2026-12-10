// D3, TD-01: the explicit pipeline, and the equivalence of the first move into it (app13's chainList reordering).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function withPipeline(extra) {
  const root = { console, setTimeout, clearTimeout, Promise };
  root.window = root;
  root.globalThis = root;
  vm.createContext(root);
  vm.runInContext(read('core/forge-ai-pipeline.js'), root, { filename: 'core/forge-ai-pipeline.js' });
  if (extra) vm.runInContext(extra, root, { filename: 'extra.js' });
  return root;
}

test('pipeline: the last middleware registered runs first, so a moved wrapper keeps its place', () => {
  const root = withPipeline(`
    Forge.ai.pipeline.core('f', (x) => 'core:' + x);
    Forge.ai.pipeline.use('f', 'first', (args, next) => 'first(' + next(args) + ')');
    Forge.ai.pipeline.use('f', 'second', (args, next) => 'second(' + next(args) + ')');
  `);
  assert.deepEqual([...root.Forge.ai.pipeline.order('f')], ['first', 'second'], 'the chain can be printed');
  assert.equal(root.Forge.ai.pipeline.run('f', ['x']), 'second(first(core:x))');
  assert.deepEqual(JSON.parse(JSON.stringify(root.Forge.ai.pipeline.describe())), { f: ['first', 'second'] });
});

test('pipeline: a chain is isolated by name, a duplicate id is refused, and a missing base is named', () => {
  const root = withPipeline(`
    Forge.ai.pipeline.core('a', () => 'a');
    Forge.ai.pipeline.use('a', 'only', (args, next) => next(args));
  `);
  const P = root.Forge.ai.pipeline;
  assert.deepEqual([...P.order('b')], [], 'another name has its own chain');
  assert.throws(() => P.use('a', 'only', () => {}), /already has a step called only/);
  assert.throws(() => P.run('nope', []), /no base registered for nope/);
});

test('pipeline: bind gives one stable binding whose behavior comes from the chain', () => {
  const root = withPipeline(`
    Forge.ai.pipeline.core('g', (x) => x * 2);
    Forge.ai.bind('g');
    Forge.ai.pipeline.use('g', 'plus1', (args, next) => next(args) + 1);
  `);
  assert.equal(typeof root.Forge.ai.g, 'function');
  assert.equal(root.Forge.ai.g(3), 7, 'the middleware registered after the binding still applies');
});

// The move itself: app13's chainList reorder. The reference below is the wrapper app13.js had before the move, copied verbatim, so
// the equivalence claim is against the code that shipped rather than against my memory of it. The two assertions on app13.js fail
// loudly if the reassignment pattern comes back.
const REFERENCE_CHAINLIST = `async function (L) {
  if (!avoidKey || L.length < 2) return L;
  const k = (x) => cfg.eps.indexOf(x.e) + '|' + x.m;
  return L.filter((x) => k(x) !== avoidKey).concat(L.filter((x) => k(x) === avoidKey));
}`;

test('app13: chainList is a named pipeline step, not a reassigned global', () => {
  const src = read('app13.js');
  assert.ok(src.includes("Forge.ai.pipeline.use('chainList','avoid-key'"), 'the step is registered by name');
  assert.ok(!src.includes('const _cl13=chainList'), 'the old rebinding is gone');
});

test('pipeline: the chainList step gives the same list as the wrapper it replaced', async () => {
  // The real shape: cfg.eps holds endpoint names and each entry's e is one of those names, so the key is
  // position-in-eps + '|' + model. The avoided entry sits in the MIDDLE of some cases, so a step that forgot to
  // reorder would be caught rather than passing by luck.
  const EPS = ['ep0', 'ep1', 'ep2'];
  const cases = [
    { avoid: '', list: [{ e: 'ep0', m: 'a' }, { e: 'ep1', m: 'b' }] },
    { avoid: '1|b', list: [{ e: 'ep0', m: 'a' }, { e: 'ep1', m: 'b' }] },
    { avoid: '0|a', list: [{ e: 'ep0', m: 'a' }, { e: 'ep1', m: 'b' }, { e: 'ep2', m: 'c' }] },
    { avoid: '1|b', list: [{ e: 'ep0', m: 'a' }, { e: 'ep1', m: 'b' }, { e: 'ep2', m: 'c' }] },
    { avoid: '1|b', list: [{ e: 'ep1', m: 'b' }] },
    { avoid: '9|z', list: [{ e: 'ep0', m: 'a' }, { e: 'ep1', m: 'b' }] },
    { avoid: '0|a', list: [] },
  ];
  const key = (x) => `${x.e}|${x.m}`;
  for (const c of cases) {
    // BEFORE: the wrapper that shipped, called with the base list.
    const before = { cfg: { eps: EPS }, avoidKey: c.avoid };
    before.window = before;
    before.globalThis = before;
    vm.createContext(before);
    const ref = vm.runInContext(`(${REFERENCE_CHAINLIST})`, before, { filename: 'reference-chainlist.js' });
    const oldList = await ref(c.list.slice());

    // AFTER: the registered step over the same base.
    const after = withPipeline(`
      Forge.ai.pipeline.core('chainList', async () => ${JSON.stringify(c.list)}.slice());
    `);
    after.cfg = { eps: EPS };
    after.avoidKey = c.avoid;
    vm.runInContext(`
      Forge.ai.pipeline.use('chainList','avoid-key',async function(args,next){const L=await next(args);if(!avoidKey||L.length<2)return L;
       const k=x=>cfg.eps.indexOf(x.e)+'|'+x.m;return L.filter(x=>k(x)!==avoidKey).concat(L.filter(x=>k(x)===avoidKey))});
    `, after, { filename: 'app13-step.js' });
    const newList = await after.Forge.ai.pipeline.run('chainList', []);

    // Joined strings, because the two lists come from different vm realms and a prototype mismatch would fail a correct result.
    assert.equal(Array.from(newList).map(key).join(','), Array.from(oldList).map(key).join(','), `same order for avoidKey=${JSON.stringify(c.avoid)} over ${c.list.length} entries`);
  }
});

// The ask chain, step by step. Same shape as the chainList move: the wrapper that shipped is copied verbatim as the reference, the
// registered step must agree with it on every observable - the args it passes on, the hint it sets during the call, the value it
// returns, whether it notes the model, and that the hint is cleared afterwards.
const REFERENCE_ROUTE_HINT = `async function (msgs, d, opt) {
  const sys = msgs && msgs[0] && typeof msgs[0].content === 'string' ? msgs[0].content : '';
  routeHint = /STAGE [14] of 5: (PROJECT RULES|TASKS)/.test(sys) ? 'cheap' : (sys.startsWith(SYS.slice(0, 60)) || sys.startsWith('You are the ARCHITECT') || sys.startsWith('You are a senior debugger') ? 'hard' : '');
  try { const r = await _ask12(msgs, d, opt); if (r && r.ok && typeof lastWho !== 'undefined') noteOk(lastWho); return r } finally { routeHint = '' }
}`;

const SYS_TEXT = 'You are Forge, the engineer. '.repeat(4);

test('app12: the ask route hint is a named pipeline step, not a reassigned global', () => {
  const src = read('app12.js');
  assert.ok(src.includes("Forge.ai.pipeline.use('ask','route-hint'"), 'the step is registered by name');
  assert.ok(!src.includes('const _ask12=ask'), 'the old rebinding is gone');
});

test('pipeline: the route-hint step agrees with the wrapper it replaced', async () => {
  const cases = [
    { name: 'main chat turn', sys: SYS_TEXT, ok: true },
    { name: 'stage 1 of 5', sys: 'STAGE 1 of 5: PROJECT RULES', ok: true },
    { name: 'stage 4 of 5', sys: 'STAGE 4 of 5: TASKS', ok: false },
    { name: 'architect', sys: 'You are the ARCHITECT. Plan it.', ok: true },
    { name: 'debugger', sys: 'You are a senior debugger.', ok: true },
    { name: 'unrelated system text', sys: 'Just a plain instruction.', ok: true },
  ];
  for (const c of cases) {
    const trace = (tag) => {
      const seen = { hintDuringCall: null, args: null, noted: [], hintAfter: null };
      return { seen, tag };
    };
    // BEFORE
    const b = trace('before');
    const before = { SYS: { slice: () => SYS_TEXT.slice(0, 60) }, lastWho: { key: '0|m', label: 'm' }, routeHint: '' };
    before.noteOk = (w) => b.seen.noted.push(w && w.key);
    before._ask12 = async (msgs, d, opt) => { b.seen.hintDuringCall = before.routeHint; b.seen.args = [msgs, d, opt]; return { ok: c.ok, out: 'x' }; };
    before.window = before; before.globalThis = before;
    vm.createContext(before);
    const ref = vm.runInContext(`(${REFERENCE_ROUTE_HINT})`, before, { filename: 'reference-route-hint.js' });
    const msgs = [{ role: 'system', content: c.sys }, { role: 'user', content: 'go' }];
    const d = { textContent: '' }; const opt = { list: false };
    const oldRes = await ref(msgs, d, opt);
    b.seen.hintAfter = before.routeHint;

    // AFTER
    const a = trace('after');
    const after = withPipeline(`Forge.ai.pipeline.core('ask', async (msgs, d, opt) => {
      globalThis.__seen.hintDuringCall = routeHint; globalThis.__seen.args = [msgs, d, opt]; return { ok: ${c.ok}, out: 'x' };
    });`);
    after.__seen = a.seen;
    after.SYS = { slice: () => SYS_TEXT.slice(0, 60) };
    after.lastWho = { key: '0|m', label: 'm' };
    after.routeHint = '';
    after.noteOk = (w) => a.seen.noted.push(w && w.key);
    vm.runInContext(`
      Forge.ai.pipeline.use('ask','route-hint',async function(args,next){const msgs=args[0];const sys=msgs&&msgs[0]&&typeof msgs[0].content==='string'?msgs[0].content:'';
       routeHint=/STAGE [14] of 5: (PROJECT RULES|TASKS)/.test(sys)?'cheap':(sys.startsWith(SYS.slice(0,60))||sys.startsWith('You are the ARCHITECT')||sys.startsWith('You are a senior debugger')?'hard':'');
       try{const r=await next(args);if(r&&r.ok&&typeof lastWho!=='undefined')noteOk(lastWho);return r}finally{routeHint=''}});
    `, after, { filename: 'app12-step.js' });
    const newRes = await after.Forge.ai.pipeline.run('ask', [msgs, d, opt]);
    a.seen.hintAfter = after.routeHint;

    const label = `case "${c.name}"`;
    assert.equal(a.seen.hintDuringCall, b.seen.hintDuringCall, `${label}: same hint during the call`);
    assert.equal(a.seen.hintAfter, b.seen.hintAfter, `${label}: hint cleared the same way`);
    assert.equal(a.seen.args[0], msgs, `${label}: same messages object reaches the base`);
    assert.equal(a.seen.args[1], d, `${label}: same card object reaches the base`);
    assert.equal(a.seen.args[2], opt, `${label}: same options reach the base`);
    assert.equal(newRes.ok, oldRes.ok, `${label}: same result`);
    assert.equal(a.seen.noted.join(','), b.seen.noted.join(','), `${label}: same noteOk calls`);
  }
});
