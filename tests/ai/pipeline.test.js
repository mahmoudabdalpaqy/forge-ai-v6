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

// The second ask move: app13's goldfish review. The reference is a fixture file holding the wrapper byte for byte as it shipped
// (git 4b436f8:app13.js), and the step under test is the real block sliced out of app13.js, so both sides are shipped code.
function app13AskStepBlock() {
  const src = read('app13.js');
  const start = src.indexOf("Forge.ai.pipeline.use('ask','goldfish-review'");
  const end = src.indexOf("ask=Forge.ai.bind('ask');", start);
  assert.ok(start >= 0 && end > start, 'app13.js still holds the ask step where this test expects it');
  return src.slice(start, end + "ask=Forge.ai.bind('ask');".length);
}

const SYS_TEXT13 = 'You are Forge, the engineer. '.repeat(4);

function goldfishStubs(root, trace) {
  root.SYS = { slice: () => SYS_TEXT13.slice(0, 60) };
  root.GOLDFISH_SYS = 'You are a GOLDFISH reviewer.';
  root.lastWho = { key: '0|m', label: 'model-one' };
  root.avoidKey = '';
  root.add = (kind, text) => trace.added.push([kind, text]);
  root.$ = () => ({ value: trace.mode });
}

test('pipeline: the goldfish review step agrees with the wrapper it replaced', async () => {
  const DOCS = { 'RULES.md': 'rules', 'spec.md': 'the spec', 'plan.md': 'the plan', 'tasks.md': '- [ ] T1: do it' };
  const cases = [
    { name: 'not the main chat turn', sys: 'plain system text', mode: 'spec', last: '/review', files: DOCS },
    { name: 'a list request', sys: SYS_TEXT13, mode: 'spec', last: '/review', files: DOCS, list: true },
    { name: 'build mode', sys: SYS_TEXT13, mode: 'build', last: '/review', files: DOCS },
    { name: 'no /review', sys: SYS_TEXT13, mode: 'spec', last: 'write the plan', files: DOCS },
    { name: 'review with no spec.md yet', sys: SYS_TEXT13, mode: 'spec', last: '/review', files: { 'RULES.md': 'rules' } },
    { name: 'review with the documents', sys: SYS_TEXT13, mode: 'spec', last: '/review', files: DOCS },
    { name: 'review, mode tag on the user turn', sys: SYS_TEXT13, mode: 'spec', last: '[MODE build] /review', files: DOCS },
  ];
  for (const c of cases) {
    // BEFORE: the shipped wrapper, from the fixture.
    const bt = { added: [], mode: c.mode, calls: [], hintDuring: null };
    const before = { console, setTimeout, clearTimeout, Promise };
    before.window = before; before.globalThis = before;
    goldfishStubs(before, bt);
    before.files = c.files;
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt, before.avoidKey]); return { ok: true, out: 'base' }; };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app13-ask-before.js'), before, { filename: 'app13-ask-before.js' });
    const bMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: c.last }];
    const bD = { textContent: '' }; const bOpt = { list: !!c.list };
    const oldRes = await before.ask(bMsgs, bD, bOpt);
    const oldHintAfter = before.avoidKey;

    // AFTER: the real step from app13.js over the same base.
    const at = { added: [], mode: c.mode, calls: [], hintDuring: null };
    const after = withPipeline('');
    goldfishStubs(after, at);
    after.files = c.files;
    after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt, after.avoidKey]); return { ok: true, out: 'base' }; };
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app13AskStepBlock(), after, { filename: 'app13-ask-step.js' });
    const aMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: c.last }];
    const aD = { textContent: '' }; const aOpt = { list: !!c.list };
    const newRes = await after.ask(aMsgs, aD, aOpt);
    const newHintAfter = after.avoidKey;

    const label = `case "${c.name}"`;
    assert.equal(at.calls.length, bt.calls.length, `${label}: same number of calls to the base`);
    assert.equal(newRes.ok, oldRes.ok, `${label}: same result flag`);
    assert.equal(newRes.out, oldRes.out, `${label}: same result text`);
    assert.equal(newRes.stopped, oldRes.stopped, `${label}: same stopped flag`);
    assert.equal(aD.textContent, bD.textContent, `${label}: same card text`);
    assert.equal(newHintAfter, oldHintAfter, `${label}: avoidKey left the same way`);
    assert.equal(at.added.length, bt.added.length, `${label}: same number of chat lines added`);
    if (bt.calls.length) {
      // Whether the call passes the caller's own messages through or builds a reviewer message set is part of the contract.
      const passThrough = bt.calls[0][0] === bMsgs;
      assert.equal(at.calls[0][0] === aMsgs, passThrough, `${label}: passes the caller's messages through the same way`);
      if (passThrough) assert.equal(at.calls[0][0], aMsgs, `${label}: the caller's own messages object reaches the base`);
      assert.equal(at.calls[0][3], bt.calls[0][3], `${label}: avoidKey during the call matches`);
      // When the review runs, the base must get the documents and not the chat.
      if (!passThrough) {
        assert.equal(at.calls[0][0][0].content, bt.calls[0][0][0].content, `${label}: same reviewer system prompt`);
        assert.equal(at.calls[0][0][1].content, bt.calls[0][0][1].content, `${label}: same documents`);
      }
    }
    if (bt.added.length) assert.equal(at.added[0][0], bt.added[0][0], `${label}: same line kind`);
  }
});

test('pipeline: a base cannot be a pipeline binding, which is how a rebinding loop starts', () => {
  const root = withPipeline(`
    Forge.ai.pipeline.core('h', () => 'h');
    Forge.ai.bind('h');
  `);
  const P = root.Forge.ai.pipeline;
  assert.throws(() => P.core('h', root.Forge.ai.h), /cannot be the pipeline binding for h/);
  // The refusal is specific: a plain function is still accepted as a base.
  assert.equal(P.core('h', () => 'plain')(), 'plain');
});

// The third ask move: app11's spec mode. Same shape - the shipped wrapper is a fixture taken from git history, and the step under
// test is the real block sliced out of app11.js.
function app11AskStepBlock() {
  const src = read('app11.js');
  const start = src.indexOf("Forge.ai.pipeline.use('ask','spec-mode'");
  const bind = "ask=Forge.ai.bind('ask');";
  const end = src.indexOf(bind, start);
  assert.ok(start >= 0 && end > start, 'app11.js still holds the spec-mode step where this test expects it');
  return src.slice(start, end + bind.length);
}

test('pipeline: the spec-mode step agrees with the wrapper it replaced', async () => {
  const STAGES = {
    rules: { file: 'RULES.md', ins: 'write the rules' },
    plan: { file: 'plan.md', ins: 'write the plan' },
  };
  const cases = [
    { name: 'not the main chat turn', sys: 'plain system text', mode: 'spec', last: '/plan do it' },
    { name: 'a list request', sys: SYS_TEXT13, mode: 'spec', last: '/plan do it', list: true },
    { name: 'build mode', sys: SYS_TEXT13, mode: 'build', last: '/plan do it' },
    { name: 'spec mode with /plan', sys: SYS_TEXT13, mode: 'spec', last: '/plan do it' },
    { name: 'spec mode with a mode tag', sys: SYS_TEXT13, mode: 'spec', last: '[MODE spec] /rules keep it short' },
    { name: 'spec mode, plain message', sys: SYS_TEXT13, mode: 'spec', last: 'carry on' },
  ];
  for (const c of cases) {
    const stubs = (trace) => {
      const root = { console, setTimeout, clearTimeout, Promise };
      root.window = root; root.globalThis = root;
      root.SYS = SYS_TEXT13;
      root.ctx = () => ' CTX';
      root.specStage = (raw) => (/^\s*\/rules\b/i.test(raw) ? 'rules' : 'plan');
      root.SPEC_STAGES = STAGES;
      root.add = (kind, text) => trace.added.push([kind, text]);
      root.$ = () => ({ value: trace.mode });
      return root;
    };
    // BEFORE
    const bt = { added: [], mode: c.mode, calls: [] };
    const before = stubs(bt);
    // The fixture opens with `const base=ask;`, so the stub has to be the global ask it captures.
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return { ok: true, out: 'base' }; };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app11-ask-before.js'), before, { filename: 'app11-ask-before.js' });
    const bMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: c.last }];
    const oldRes = await before.ask(bMsgs, { textContent: '' }, { list: !!c.list });

    // AFTER
    const at = { added: [], mode: c.mode, calls: [] };
    const after = withPipeline('');
    Object.assign(after, stubs(at));
    after.base = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return { ok: true, out: 'base' }; };
    after.Forge.ai.pipeline.core('ask', after.base);
    vm.runInContext(app11AskStepBlock(), after, { filename: 'app11-ask-step.js' });
    const aMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: c.last }];
    const newRes = await after.ask(aMsgs, { textContent: '' }, { list: !!c.list });

    const label = `case "${c.name}"`;
    assert.equal(at.calls.length, bt.calls.length, `${label}: same number of calls to the base`);
    assert.equal(newRes.ok, oldRes.ok, `${label}: same result flag`);
    assert.equal(at.added.length, bt.added.length, `${label}: same number of chat lines`);
    if (bt.calls.length) {
      const passThrough = bt.calls[0][0] === bMsgs;
      assert.equal(at.calls[0][0] === aMsgs, passThrough, `${label}: passes the caller's messages through the same way`);
      if (!passThrough) {
        assert.equal(at.calls[0][0][0].content, bt.calls[0][0][0].content, `${label}: same rewritten system prompt`);
        assert.equal(at.calls[0][0][at.calls[0][0].length - 1].content, bt.calls[0][0][bt.calls[0][0].length - 1].content, `${label}: same rewritten user turn`);
        assert.equal(at.calls[0][0].length, bt.calls[0][0].length, `${label}: same message count`);
      }
    }
    if (bt.added.length) assert.equal(at.added[0][1], bt.added[0][1], `${label}: same chat line`);
  }
});

test('only the first file that binds ask registers the base, and the later ones do not', () => {
  const a8 = read('app8.js');
  const a11 = read('app11.js');
  const a12 = read('app12.js');
  const a13 = read('app13.js');
  assert.ok(a8.includes("Forge.ai.pipeline.core('ask',ask);"), 'app8 registers the ask base, because it is the first file in load order that binds ask');
  for (const [name, src] of [['app11', a11], ['app12', a12], ['app13', a13]]) {
    assert.ok(!src.includes("core('ask'"), `${name} must not register the ask base as well: a second registration would take the pipeline binding as its base`);
  }
});

// The fifth ask move, and the innermost: app8's architect pass. The reference is the shipped wrapper from git history; the step
// under test is the real block sliced out of app8.js. The planning model, the editor model and the diff applier are stubs, so what
// is compared is the wrapper's own decisions: when it takes over, what it says, what it sends, and what it hands back.
function app8AskStepBlock() {
  const src = read('app8.js');
  const start = src.indexOf("Forge.ai.pipeline.core('ask',ask);");
  const bind = "ask=Forge.ai.bind('ask');";
  const end = src.indexOf(bind, start);
  assert.ok(start >= 0 && end > start, 'app8.js still holds the architect step where this test expects it');
  return src.slice(start, end + bind.length);
}

function architectHarness(root, trace, opts) {
  root.SYS = SYS_TEXT13;
  root.ARCH_SYS = 'You are the ARCHITECT.';
  root.EDIT_FMT = 'EDIT FMT';
  root.ctx = () => ' CTX';
  root.files = opts.files;
  root.LS = { getItem: (k) => (k === 'forge.split' ? opts.split : null) };
  root.$ = () => ({ value: opts.mode });
  root.chainList = async () => [{ m: opts.model || 'model-a', e: 'ep' }];
  root.fmtFor = () => opts.fmt || 'diff';
  root.parseEdits = () => opts.edits || [];
  root.applyEdits = () => opts.apply || { files: {}, changed: [], failed: [] };
  root.parseFiles = () => [];
  root.add = (kind, text) => { trace.added.push([kind, text]); return { appendChild() {} }; };
  const F = root.Forge || (root.Forge = {});
  F.errors = { record: (err, code) => trace.errors.push([code, String(err && err.message || err)]) };
}

test('pipeline: the architect step agrees with the wrapper it replaced', async () => {
  const big = { 'a.js': 'x'.repeat(1600) };
  const cases = [
    { name: 'not the main chat turn', sys: 'plain', mode: 'build', files: big, split: null, replies: [] },
    { name: 'a list request', sys: SYS_TEXT13, mode: 'build', files: big, split: null, list: true, replies: [] },
    { name: 'not build mode', sys: SYS_TEXT13, mode: 'discuss', files: big, split: null, replies: [] },
    { name: 'no files yet', sys: SYS_TEXT13, mode: 'build', files: {}, split: null, replies: [] },
    { name: 'files too small to split', sys: SYS_TEXT13, mode: 'build', files: { 'a.js': 'tiny' }, split: null, replies: [] },
    { name: 'split switched off', sys: SYS_TEXT13, mode: 'build', files: big, split: 'off', replies: [] },
    { name: 'the architect answered nothing', sys: SYS_TEXT13, mode: 'build', files: big, split: null, replies: [{ ok: true, out: '   ' }] },
    { name: 'plan then a whole-file answer', sys: SYS_TEXT13, mode: 'build', files: big, split: null, fmt: 'whole', replies: [{ ok: true, out: 'the plan', who: 'model-a' }, { ok: true, out: 'files here' }] },
    { name: 'plan then applied edits', sys: SYS_TEXT13, mode: 'build', files: big, split: null, replies: [{ ok: true, out: 'the plan', who: 'model-a' }, { ok: true, out: 'prose\n```edit:a.js\n@@\n```' }], edits: [{ path: 'a.js' }], apply: { files: { 'a.js': 'NEW' }, changed: ['a.js'], failed: [] } },
  ];
  for (const c of cases) {
    const mk = (trace) => {
      const root = { console, setTimeout, clearTimeout, Promise };
      root.window = root; root.globalThis = root;
      architectHarness(root, trace, c);
      root.pendingCarry = null;
      return root;
    };
    // BEFORE
    const bt = { added: [], errors: [], calls: [] };
    const before = mk(bt);
    let bi = 0;
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.replies[Math.min(bi++, c.replies.length - 1)] || { ok: true, out: 'base' })); };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app8-ask-before.js'), before, { filename: 'app8-ask-before.js' });
    const bMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: 'build it' }];
    const bD = { textContent: '' };
    const oldRes = await before.ask(bMsgs, bD, { list: !!c.list });

    // AFTER
    const at = { added: [], errors: [], calls: [] };
    const after = mk(at);
    let ai = 0;
    after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.replies[Math.min(ai++, c.replies.length - 1)] || { ok: true, out: 'base' })); };
    vm.createContext(after);
    vm.runInContext(read('core/forge-ai-pipeline.js'), after, { filename: 'core/forge-ai-pipeline.js' });
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app8AskStepBlock(), after, { filename: 'app8-ask-step.js' });
    const aMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: 'build it' }];
    const aD = { textContent: '' };
    const newRes = await after.ask(aMsgs, aD, { list: !!c.list });

    const label = `case "${c.name}"`;
    assert.equal(at.calls.length, bt.calls.length, `${label}: same number of calls to the previous binding`);
    assert.equal(at.added.length, bt.added.length, `${label}: same number of chat lines`);
    assert.equal(at.added.map((x) => x[0]).join(','), bt.added.map((x) => x[0]).join(','), `${label}: same line kinds`);
    assert.equal(at.added.map((x) => x[1]).join('|'), bt.added.map((x) => x[1]).join('|'), `${label}: same line text`);
    assert.equal(aD.textContent, bD.textContent, `${label}: same card text`);
    assert.equal(String(newRes.out), String(oldRes.out), `${label}: same reply text`);
    assert.equal(at.errors.length, bt.errors.length, `${label}: same errors recorded`);
    if (bt.calls.length) {
      assert.equal(at.calls[0][0][0].content, bt.calls[0][0][0].content, `${label}: same first message to the base`);
    }
  }
});

// The sixth ask move: app14's reply normaliser. The fixture is the shipped wrapper; the step under test is the real block from
// app14.js. What is compared: the reply text, whether lastNorm was set, and what reaches the previous binding.
function app14AskStepBlock() {
  const src = read('app14.js');
  const start = src.indexOf("  var lastNorm = null;\n  Forge.ai.pipeline.use('ask','normalise-reply'");
  const end = src.indexOf("  ask = Forge.ai.bind('ask');", start);
  assert.ok(start >= 0 && end > start, 'app14.js still holds the normalise-reply step where this test expects it');
  return src.slice(start, end + "  ask = Forge.ai.bind('ask');".length);
}

test('pipeline: the normalise-reply step agrees with the wrapper it replaced', async () => {
  const cases = [
    { name: 'the main chat turn', sys: SYS_TEXT13, reply: { ok: true, out: 'raw reply' } },
    { name: 'a reply that failed', sys: SYS_TEXT13, reply: { ok: false, out: 'raw reply' } },
    { name: 'a list request', sys: SYS_TEXT13, list: true, reply: { ok: true, out: 'raw reply' } },
    { name: 'not the main chat turn', sys: 'plain', reply: { ok: true, out: 'raw reply' } },
    { name: 'a reply with no text', sys: SYS_TEXT13, reply: { ok: true } },
  ];
  for (const c of cases) {
    // BEFORE
    const bt = { calls: [], norm: null };
    const before = { console, setTimeout, clearTimeout, Promise };
    before.window = before; before.globalThis = before;
    before.SYS = SYS_TEXT13;
    before.E = { normalizeReply: (out) => ({ text: 'NORM:' + out, plain: [], truncated: false }) };
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.reply)); };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app14-ask-before.js'), before, { filename: 'app14-ask-before.js' });
    const bMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: 'go' }];
    const oldRes = await before.ask(bMsgs, {}, { list: !!c.list });

    // AFTER
    const at = { calls: [], norm: null };
    const after = { console, setTimeout, clearTimeout, Promise };
    after.window = after; after.globalThis = after;
    vm.createContext(after);
    vm.runInContext(read('core/forge-ai-pipeline.js'), after, { filename: 'core/forge-ai-pipeline.js' });
    after.SYS = SYS_TEXT13;
    after.E = { normalizeReply: (out) => ({ text: 'NORM:' + out, plain: [], truncated: false }) };
    after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.reply)); };
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app14AskStepBlock(), after, { filename: 'app14-ask-step.js' });
    const aMsgs = [{ role: 'system', content: c.sys }, { role: 'user', content: 'go' }];
    const newRes = await after.ask(aMsgs, {}, { list: !!c.list });

    const label = `case "${c.name}"`;
    assert.equal(at.calls.length, bt.calls.length, `${label}: same number of calls to the previous binding`);
    assert.equal(String(newRes.out), String(oldRes.out), `${label}: same reply text`);
    assert.equal(newRes.ok, oldRes.ok, `${label}: same ok flag`);
    assert.equal(Boolean(vm.runInContext('lastNorm', after)), Boolean(vm.runInContext('lastNorm', before)), `${label}: lastNorm set the same way`);
  }
});

test('pipeline: the normalise-reply step clears lastNorm on a call it does not normalise', async () => {
  const run = async (root, useStep) => {
    root.SYS = SYS_TEXT13;
    root.E = { normalizeReply: (out) => ({ text: 'NORM:' + out, plain: [], truncated: false }) };
    let i = 0;
    const replies = [{ ok: true, out: 'first' }, { ok: true, out: 'second' }];
    root.ask = async () => JSON.parse(JSON.stringify(replies[i++]));
    vm.createContext(root);
    if (useStep) {
      vm.runInContext(read('core/forge-ai-pipeline.js'), root, { filename: 'core/forge-ai-pipeline.js' });
      root.Forge.ai.pipeline.core('ask', root.ask);
      vm.runInContext(app14AskStepBlock(), root, { filename: 'app14-ask-step.js' });
    } else {
      vm.runInContext(read('tests/ai/fixtures/app14-ask-before.js'), root, { filename: 'app14-ask-before.js' });
    }
    const main = [{ role: 'system', content: SYS_TEXT13 }, { role: 'user', content: 'go' }];
    await root.ask(main, {}, {});
    const afterFirst = root.lastNorm && root.lastNorm.text;
    await root.ask(main, {}, { list: true });
    return { afterFirst, afterSecond: root.lastNorm };
  };
  const before = await run({ console, setTimeout, clearTimeout, Promise }, false);
  const after = await run({ console, setTimeout, clearTimeout, Promise }, true);
  assert.equal(before.afterFirst, 'NORM:first', 'the first call normalises');
  assert.equal(before.afterSecond, null, 'the list call clears it');
  assert.equal(after.afterFirst, before.afterFirst, 'the step sets the same value on the first call');
  assert.equal(after.afterSecond, before.afterSecond, 'the step clears it the same way on the second call');
});

// The seventh ask move: app15's unsafe-path filter. The fixture is the shipped wrapper; the step under test is the real block from
// app15.js. What is compared: the reply text, whether UNSAFE_PATH_BLOCKED was recorded, and what reaches the previous binding.
function app15aAskStepBlock() {
  const src = read('app15.js');
  const start = src.indexOf("  Forge.ai.pipeline.use('ask','safe-paths'");
  const bind = "  ask = Forge.ai.bind('ask');";
  const end = src.indexOf(bind, start);
  assert.ok(start >= 0 && end > start, 'app15.js still holds the safe-paths step where this test expects it');
  return src.slice(start, end + bind.length);
}

test('pipeline: the safe-paths step agrees with the wrapper it replaced', async () => {
  const cases = [
    { name: 'a reply with an unsafe path', paths: 'on', reply: { ok: true, out: 'raw' }, dropped: ['../etc/passwd'] },
    { name: 'a reply with no unsafe path', paths: 'on', reply: { ok: true, out: 'raw' }, dropped: [] },
    { name: 'the path filter switched off', paths: 'off', reply: { ok: true, out: 'raw' }, dropped: ['../etc/passwd'] },
    { name: 'a list request', paths: 'on', list: true, reply: { ok: true, out: 'raw' }, dropped: ['../etc/passwd'] },
    { name: 'a reply that failed', paths: 'on', reply: { ok: false, out: 'raw' }, dropped: ['../etc/passwd'] },
  ];
  for (const c of cases) {
    const stubs = (root, trace) => {
      root.on = (n) => (n === 'paths' ? c.paths === 'on' : true);
      root.H = { sanitizeReplyPaths: () => ({ text: 'SANITISED', dropped: c.dropped }) };
      const F = root.Forge || (root.Forge = {});
      F.errors = { record: (err, code, meta) => trace.errors.push([code, meta && meta.count]) };
    };
    // BEFORE
    const bt = { errors: [], calls: [] };
    const before = { console, setTimeout, clearTimeout, Promise };
    before.window = before; before.globalThis = before;
    stubs(before, bt);
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.reply)); };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app15a-ask-before.js'), before, { filename: 'app15a-ask-before.js' });
    const oldRes = await before.ask([{ role: 'user', content: 'go' }], {}, { list: !!c.list });

    // AFTER
    const at = { errors: [], calls: [] };
    const after = { console, setTimeout, clearTimeout, Promise };
    after.window = after; after.globalThis = after;
    vm.createContext(after);
    vm.runInContext(read('core/forge-ai-pipeline.js'), after, { filename: 'core/forge-ai-pipeline.js' });
    stubs(after, at);
    after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.reply)); };
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app15aAskStepBlock(), after, { filename: 'app15a-ask-step.js' });
    const newRes = await after.ask([{ role: 'user', content: 'go' }], {}, { list: !!c.list });

    const label = `case "${c.name}"`;
    assert.equal(at.calls.length, bt.calls.length, `${label}: same number of calls to the previous binding`);
    assert.equal(String(newRes.out), String(oldRes.out), `${label}: same reply text`);
    assert.equal(JSON.stringify(at.errors), JSON.stringify(bt.errors), `${label}: same error records`);
  }
});

// The eighth ask move: app15's reply cap. The fixture is the shipped wrapper; the step under test is the real block from app15.js.
// What is compared: the reply text, the dropped list kept for the after-reply note, and what reaches the previous binding.
function app15bAskStepBlock() {
  const src = read('app15.js');
  const start = src.indexOf("  Forge.ai.pipeline.use('ask','cap-reply'");
  const bind = "  ask = Forge.ai.bind('ask');";
  const end = src.indexOf(bind, start);
  assert.ok(start >= 0 && end > start, 'app15.js still holds the cap-reply step where this test expects it');
  return src.slice(start, end + bind.length);
}

test('pipeline: the cap-reply step agrees with the wrapper it replaced', async () => {
  const cases = [
    { name: 'a reply over the limit', limits: 'on', reply: { ok: true, out: 'raw' }, dropped: ['big.js'] },
    { name: 'a reply inside the limit', limits: 'on', reply: { ok: true, out: 'raw' }, dropped: [] },
    { name: 'the cap switched off', limits: 'off', reply: { ok: true, out: 'raw' }, dropped: ['big.js'] },
    { name: 'a list request', limits: 'on', list: true, reply: { ok: true, out: 'raw' }, dropped: ['big.js'] },
    { name: 'a reply that failed', limits: 'on', reply: { ok: false, out: 'raw' }, dropped: ['big.js'] },
  ];
  for (const c of cases) {
    const stubs = (root) => {
      root.on = (n) => (n === 'limits' ? c.limits === 'on' : true);
      root.files = {};
      root.H = { capReply: () => ({ text: 'CAPPED', dropped: c.dropped }) };
      root.capNote = null; // the app declares this in the same closure; the harness starts it where the app does
    };
    // BEFORE
    const bt = { calls: [] };
    const before = { console, setTimeout, clearTimeout, Promise };
    before.window = before; before.globalThis = before;
    stubs(before);
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.reply)); };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app15b-ask-before.js'), before, { filename: 'app15b-ask-before.js' });
    const oldRes = await before.ask([{ role: 'user', content: 'go' }], {}, { list: !!c.list });

    // AFTER
    const at = { calls: [] };
    const after = { console, setTimeout, clearTimeout, Promise };
    after.window = after; after.globalThis = after;
    vm.createContext(after);
    vm.runInContext(read('core/forge-ai-pipeline.js'), after, { filename: 'core/forge-ai-pipeline.js' });
    stubs(after);
    after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(c.reply)); };
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app15bAskStepBlock(), after, { filename: 'app15b-ask-step.js' });
    const newRes = await after.ask([{ role: 'user', content: 'go' }], {}, { list: !!c.list });

    const label = `case "${c.name}"`;
    assert.equal(at.calls.length, bt.calls.length, `${label}: same number of calls to the previous binding`);
    assert.equal(String(newRes.out), String(oldRes.out), `${label}: same reply text`);
    assert.equal(JSON.stringify(after.capNote), JSON.stringify(before.capNote), `${label}: same capNote`);
  }
});

// The ninth ask move: app9's pre-write gate. The fixture is the shipped wrapper; the step under test is the real block from
// app9.js. What is compared: the gate's message log, what the repair loop is handed, what the gate writes, the reply text the
// caller gets back, the held patch, and what the Apply anyway button does to the files map.
function app9AskStepBlock() {
  const src = read('app9.js');
  const start = src.indexOf("Forge.ai.pipeline.use('ask','gate'");
  const bind = "ask=Forge.ai.bind('ask');";
  const end = src.indexOf(bind, start);
  assert.ok(start >= 0 && end > start, 'app9.js still holds the gate step where this test expects it');
  return src.slice(start, end + bind.length);
}

function app9Harness(c, log) {
  const root = { console, setTimeout, clearTimeout, Promise };
  root.window = root;
  root.globalThis = root;
  root.SYS = APP9_SYS;
  root.LS = { getItem: (k) => (k === 'forge.gate' ? c.gate : null) };
  root.$ = () => ({ value: c.mode });
  root.parseFiles = (out) => (String(out || '').indexOf('file:') >= 0 ? [{ path: 'a.js', content: 'NEW' }] : []);
  root.add = (k, t) => { log.adds.push([k, String(t)]); return { appendChild() {}, textContent: '', style: {} }; };
  root.files = {};
  root.snaps = [];
  root.save = () => {};
  root.render = () => {};
  root.showCode = () => {};
  root.UNSAFE_KEYS = new Set();
  root.gateRan = 'none';
  root.gateBeh = c.beh || null;
  root.heldPatch = null;
  root.gateCheck = async () => c.errs.slice();
  root.runCheck = () => [];
  root.finishGate = (fs, msgs, r, beh, wf) => { log.finish.push({ paths: (fs || []).map((f) => f.path), writeFailed: !!wf }); };
  root.gateFixRound = async (fs, msgs, r, errs, askFn) => {
    log.fix.push({ paths: (fs || []).map((f) => f.path), errs: errs.slice() });
    const r2 = await askFn([{ role: 'user', content: 'fix it' }]);
    log.fixReply.push(r2 && r2.out);
    return c.round;
  };
  root.probeOnlyErrs = () => !!c.probeOnly;
  root.finalSentence = () => 'FINAL SENTENCE';
  root.gateHead = () => 'GATE HEAD';
  root.cpMake = () => {};
  root.document = { createElement: () => ({ textContent: '', onclick: null, style: {}, appendChild() {} }) };
  root.Forge = {
    state: {},
    ai: { models: ['m1', 'alt'] },
    events: { emit: (n, p) => log.emit.push([n, Object.keys(p || {}).sort()]) },
    v6write: (a, b, v) => { log.v6.push([a, b]); return v; },
    workflow: {},
    storage: { readJson: () => [], writeJson: () => true },
    errors: { record: () => {} },
  };
  root.ForgeToolRuntime = c.runtime;
  return root;
}

const APP9_SYS = 'THE SYSTEM PROMPT FOR THE MAIN CHAT TURN, LONG ENOUGH TO COMPARE SIXTY CHARACTERS';

test('pipeline: the gate step agrees with the wrapper it replaced', async () => {
  const reply = (out) => ({ ok: true, out: out });
  const cases = [
    { name: 'not the main chat turn', msgs: [{ role: 'user', content: 'hello' }], mode: 'build', gate: 'on', errs: [], out: 'file:a.js\nX' },
    { name: 'a list request', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: [], list: true, out: 'file:a.js\nX' },
    { name: 'a reply that failed', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: [], ok: false, out: 'file:a.js\nX' },
    { name: 'the chat is not in Build mode', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'chat', gate: 'on', errs: [], out: 'file:a.js\nX' },
    { name: 'the gate is switched off', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'off', errs: [], out: 'file:a.js\nX' },
    { name: 'a clean gate', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: [], out: 'file:a.js\nX' },
    { name: 'no files and no refusal', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: [], out: 'just words' },
    { name: 'a gate failure repaired', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: ['a.js: bad'], out: 'file:a.js\nX',
      round: { action: 'repaired', fs: [{ path: 'a.js', content: 'FIXED' }], res: { ok: true, out: 'file:a.js\nFIXED' }, errs: [], attempts: 1 } },
    { name: 'a gate failure the write rejected', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: ['a.js: bad'], out: 'file:a.js\nX',
      round: { action: 'write-failed', fs: [{ path: 'a.js', content: 'FIXED' }], res: { ok: true, out: 'file:a.js\nFIXED' }, errs: [], attempts: 1 } },
    { name: 'a held patch', msgs: [{ role: 'user', content: APP9_SYS }], mode: 'build', gate: 'on', errs: ['a.js: bad'], out: 'file:a.js\nX', probeOnly: true,
      round: { action: 'hold', fs: [{ path: 'a.js', content: 'FIXED' }], res: { ok: true, out: 'file:a.js\nFIXED' }, errs: ['behaviour: it did not run'], attempts: 3 } },
  ];
  for (const c of cases) {
    const stubs = (root, log) => {
      const h = app9Harness(c, log);
      Object.assign(root, h);
    };
    // BEFORE
    const bt = { calls: [], adds: [], finish: [], fix: [], fixReply: [], emit: [], v6: [], apply: null };
    const before = { console, setTimeout, clearTimeout, Promise };
    before.window = before; before.globalThis = before;
    stubs(before, bt);
    before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(reply(c.out))); };
    if (c.ok === false) before.ask = async (msgs, d, opt) => { bt.calls.push([msgs, d, opt]); return { ok: false, out: c.out }; };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app9-ask-before.js'), before, { filename: 'app9-ask-before.js' });
    const oldRes = await before.ask(c.msgs, {}, c.list ? { list: true } : {});

    // AFTER
    const at = { calls: [], adds: [], finish: [], fix: [], fixReply: [], emit: [], v6: [], apply: null };
    const after = { console, setTimeout, clearTimeout, Promise };
    after.window = after; after.globalThis = after;
    vm.createContext(after);
    stubs(after, at);
    vm.runInContext(read('core/forge-ai-pipeline.js'), after, { filename: 'core/forge-ai-pipeline.js' });
    after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return JSON.parse(JSON.stringify(reply(c.out))); };
    if (c.ok === false) after.ask = async (msgs, d, opt) => { at.calls.push([msgs, d, opt]); return { ok: false, out: c.out }; };
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app9AskStepBlock(), after, { filename: 'app9-ask-step.js' });
    const newRes = await after.ask(c.msgs, {}, c.list ? { list: true } : {});

    const label = `case "${c.name}"`;
    const shape = (root, log) => JSON.stringify({ calls: log.calls.length, adds: log.adds, finish: log.finish, fix: log.fix, fixReply: log.fixReply, emit: log.emit, v6: log.v6, held: root.heldPatch || null, files: root.files });
    assert.equal(shape(after, at), shape(before, bt), `${label}: same gate behaviour and same calls to the previous binding`);
    assert.equal(String(newRes.out), String(oldRes.out), `${label}: same reply text the caller sees`);
    assert.equal(String(after.heldPatch && after.heldPatch.length), String(before.heldPatch && before.heldPatch.length), `${label}: same held patch`);
  }
});

// The tenth ask move: app16's tool loop. The fixture is the shipped wrapper; the step under test is the real block from
// app16.js. What is compared: every conversation the rest of the chain is handed (so a multi-round loop is compared round by
// round), the tool calls the runtime was asked to run, the messages the loop logs, the changes list, and the reply text.
function app16AskStepBlock() {
  const src = read('app16.js');
  const start = src.indexOf("Forge.ai.pipeline.use('ask','tools-loop'");
  const bind = "  ask = Forge.ai.bind('ask');";
  const end = src.indexOf(bind, start);
  assert.ok(start >= 0 && end > start, 'app16.js still holds the tool-loop step where this test expects it');
  return src.slice(start, end + bind.length);
}

const APP16_SYS = 'THE SYSTEM PROMPT FOR THE MAIN CHAT TURN, LONG ENOUGH TO COMPARE SIXTY CHARACTERS';

function app16Harness(c, log) {
  const root = { console, setTimeout, clearTimeout, Promise };
  root.window = root;
  root.globalThis = root;
  root.SYS = APP16_SYS;
  const store = { 'forge.agent': c.agent, 'forge.toolmode': c.mode };
  root.LS = { getItem: (k) => (k in store ? store[k] : null) };
  root.T = {};
  root.changes = [];
  root.add = (k, t) => { log.adds.push([k, String(t)]); return { appendChild() {} }; };
  root.S16 = (k, v, f) => f;
  root.toolMode = () => (root.LS.getItem('forge.toolmode') === 'act' ? 'act' : 'ask');
  root.agentOn = () => root.LS.getItem('forge.agent') === 'on'; // app16 defines this beside the wrapper; the harness puts it here
  let round = 0;
  root.A = {
    MAX_ROUNDS: c.maxRounds === undefined ? 2 : c.maxRounds,
    instructions: () => (c.instructions === undefined ? 'TOOL INSTRUCTIONS' : c.instructions),
    // a fresh copy per call: the loop writes provenance onto the call objects, so sharing one array between the two runs would
    // let the first run's mutation be read by the second and hide a real difference.
    parseCalls: () => JSON.parse(JSON.stringify(c.callsPerRound[Math.min(round++, c.callsPerRound.length - 1)] || [])),
    runCalls: async (calls, tools, mode, hooks) => {
      log.ran.push(calls.map((x) => x.id + ':' + JSON.stringify(x.args) + (x.args && x.args.fromContent ? '+fromContent' : '')));
      const out = [];
      for (const c2 of calls) {
        if (hooks && hooks.before) hooks.before({ id: c2.id, risk: c2.id === 'run' ? 'run' : 'read' }, c2);
        const r = { ok: true, result: c2.id === 'fs.write' ? { undoId: 'u1', path: 'a.js', created: true } : {} };
        if (hooks && hooks.after) hooks.after({ id: c2.id, risk: 'read' }, c2, r);
        out.push(r);
      }
      return out;
    },
    formatResults: () => (c.resultText || 'TOOL OUTPUT 424242'),
    stripCalls: (out) => (c.stripped === undefined ? 'Stripped answer' : c.stripped),
  };
  root.Forge = { state: {}, events: { emit: () => {} } };
  return root;
}

test('pipeline: the tools-loop step agrees with the wrapper it replaced', async () => {
  const cases = [
    { name: 'the agent loop switched off', agent: 'off', replies: ['plain'] },
    { name: 'not the main chat turn', agent: 'on', msgs: [{ role: 'user', content: 'hello' }], replies: ['plain'] },
    { name: 'a list request', agent: 'on', list: true, replies: ['plain'] },
    { name: 'no tool instructions', agent: 'on', instructions: null, replies: ['plain'] },
    { name: 'one tool round then an answer', agent: 'on', replies: ['has a call', 'final'], callsPerRound: [[{ id: 'fs.read', args: { path: 'a.js' } }], []] },
    { name: 'a run command that echoes earlier tool output', agent: 'on', replies: ['has a call', 'has a call', 'final'], resultText: 'TOOL OUTPUT 424242',
      callsPerRound: [[{ id: 'fs.read', args: { path: 'a.js' } }], [{ id: 'run', args: { cmd: 'TOOL OUTPUT 424242' } }], []] },
    { name: 'a write that records an undo', agent: 'on', replies: ['has a call', 'final'],
      callsPerRound: [[{ id: 'fs.write', args: { path: 'a.js' } }], []] },
    { name: 'the round limit reached', agent: 'on', maxRounds: 1, replies: ['has a call', 'has a call'], callsPerRound: [[{ id: 'fs.read', args: { path: 'a.js' } }]] },
    { name: 'a reply that failed', agent: 'on', fail: true, replies: ['has a call'] },
  ];
  for (const c of cases) {
    const msgsIn = c.msgs || [{ role: 'system', content: APP16_SYS }, { role: 'user', content: 'build it' }];
    const runOne = async (makeRoot, log) => {
      const root = makeRoot();
      let n = 0;
      const chain = async (msgs, d, opt) => {
        log.calls.push(JSON.parse(JSON.stringify(msgs)));
        const reply = c.replies[Math.min(n++, c.replies.length - 1)];
        return c.fail ? { ok: false, out: reply } : { ok: true, out: reply };
      };
      return { root, chain };
    };
    // BEFORE: the fixture replaces the ask binding
    const bt = { calls: [], adds: [], ran: [] };
    const before = { console, setTimeout, clearTimeout, Promise };
    before.window = before; before.globalThis = before;
    Object.assign(before, app16Harness(c, bt));
    before.ask = async (msgs, d, opt) => {
      bt.calls.push(JSON.parse(JSON.stringify(msgs)));
      const reply = c.replies[Math.min(bt.calls.length - 1, c.replies.length - 1)];
      return c.fail ? { ok: false, out: reply } : { ok: true, out: reply };
    };
    vm.createContext(before);
    vm.runInContext(read('tests/ai/fixtures/app16-ask-before.js'), before, { filename: 'app16-ask-before.js' });
    const oldRes = await before.ask(msgsIn, {}, c.list ? { list: true } : {});

    // AFTER: the same chain is the pipeline base
    const at = { calls: [], adds: [], ran: [] };
    const after = { console, setTimeout, clearTimeout, Promise };
    after.window = after; after.globalThis = after;
    vm.createContext(after);
    Object.assign(after, app16Harness(c, at));
    let m = 0;
    after.ask = async (msgs, d, opt) => {
      at.calls.push(JSON.parse(JSON.stringify(msgs)));
      const reply = c.replies[Math.min(m++, c.replies.length - 1)];
      return c.fail ? { ok: false, out: reply } : { ok: true, out: reply };
    };
    vm.runInContext(read('core/forge-ai-pipeline.js'), after, { filename: 'core/forge-ai-pipeline.js' });
    after.Forge.ai.pipeline.core('ask', after.ask);
    vm.runInContext(app16AskStepBlock(), after, { filename: 'app16-ask-step.js' });
    const newRes = await after.ask(msgsIn, {}, c.list ? { list: true } : {});

    const label = `case "${c.name}"`;
    const shape = (log) => JSON.stringify({ calls: log.calls, ran: log.ran, adds: log.adds });
    assert.equal(shape(at), shape(bt), `${label}: same conversations to the chain, same tool calls, same messages`);
    assert.equal(String(newRes.out), String(oldRes.out), `${label}: same reply text`);
    assert.equal(JSON.stringify(after.changes), JSON.stringify(before.changes), `${label}: same changes list`);
  }
});
