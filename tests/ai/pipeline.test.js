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
