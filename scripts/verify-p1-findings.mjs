// Re-runs every scenario from the independent P1 review (F1-F7) against the
// current tree. Prints one line per finding; exits 1 if any scenario regresses.
// Run: node scripts/verify-p1-findings.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { FACADE_CONTRACT, STATE_KEYS, createCompatibilityFacade } from '../packages/core/index.js';
import { ERROR_CODES, makeProject, makeSpec, makePlan, makeTask, validatePlan, validateTask } from '../packages/contracts/index.js';
import { createForgeRuntime } from '../tests/helpers/fixtures.js';

const results = [];
const check = (id, name, fn) => {
  try { fn(); results.push([id, 'PASS', name]); }
  catch (err) { results.push([id, 'FAIL', `${name}: ${err && err.message}`]); }
};
const json = (v) => JSON.parse(JSON.stringify(v));
const gate = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeForge() {
  const forge = {};
  for (const [ns, methods] of Object.entries(FACADE_CONTRACT)) {
    forge[ns] = {};
    for (const m of methods) forge[ns][m] = () => 'v5';
  }
  Object.assign(forge.state, { getFiles: () => ({}), replaceFiles: () => ({}), setFiles: () => ({}), setHist: () => [], setMem: () => '', setBusy: () => false, getSummary: () => ({}), setQueue: () => ({ steps: [] }), setCheckpoints: () => [], setActiveFile: () => null, setIde: () => null, setDiagnostics: () => null });
  return forge;
}

// F1 - ambient scope leak: overlapping async scopes must not see or cancel each other.
await (async () => {
  const forge = fakeForge();
  forge.tools.run = (tag) => tag;
  const facade = createCompatibilityFacade(forge);
  const scopeA = facade.createCancellationScope();
  const a = facade.withSignal(scopeA.signal, async (view) => { await gate(30); return view.tools.run('A'); });
  const b = facade.withCorrelation('B', async (view) => { await gate(5); scopeA.cancel('A cancelled'); return view.tools.run('B'); });
  const [ra, rb] = await Promise.allSettled([a, b]);
  check('F1', 'overlapping scopes: sibling survives a cancelled branch', () => {
    if (rb.status !== 'fulfilled' || rb.value !== 'B') throw new Error('healthy branch was blocked');
    if (ra.status !== 'rejected' || ra.reason.code !== ERROR_CODES.CANCELLED) throw new Error('cancelled branch did not fail with E_CANCELLED');
    const log = facade.getCallLog();
    if (log[0].correlationId !== 'B') throw new Error(`call attributed to ${JSON.stringify(log[0].correlationId)}`);
  });
})();

// F2 - ownership bypass: the facade must not publish an ungated state write path.
check('F2', 'facade state is read-only; ownedState gates writes', () => {
  const facade = createCompatibilityFacade(fakeForge(), { owner: 'editor', stateOwners: { editor: ['files'], history: ['hist'] } });
  if (facade.state.setFiles || facade.state.replaceFiles) throw new Error('ungated write method still on the facade');
  let denied = null;
  try { facade.ownedState.setHist([]); } catch (e) { denied = e.code; }
  if (denied !== ERROR_CODES.POLICY_DENIED) throw new Error(`the editor handle wrote hist (${denied})`);
  facade.ownerFor('history').setHist([{ role: 'user' }]);
  let granted = null;
  try { facade.ownedState.setFiles(['x']); } catch (e) { granted = e.code; }
  if (granted !== null) throw new Error(`the files owner could not write files (${granted})`);
  let unknown = null;
  try { facade.ownerFor('intruder'); } catch (e) { unknown = e.code; }
  if (unknown !== ERROR_CODES.NOT_FOUND) throw new Error(`an undeclared owner was accepted (${unknown})`);
});
// F3 - boundary redefinition.
check('F3', 'forge.v6 cannot be replaced or deleted', () => {
  const forge = fakeForge();
  const facade = createCompatibilityFacade(forge);
  Object.defineProperty(forge, 'v6', { value: facade, writable: false, configurable: false });
  let replaced = false;
  let deleted = false;
  try { forge.v6 = null; } catch { replaced = true; }
  try { delete forge.v6; } catch { deleted = true; }
  if (!replaced || !deleted) throw new Error(`replace blocked=${replaced}, delete blocked=${deleted}`);
  if (forge.v6 !== facade) throw new Error('the facade changed');
});

// F4 - doc drift.
check('F4', 'API_CONTRACTS.md DTO rows match the factories', () => {
  const doc = readFileSync('docs/API_CONTRACTS.md', 'utf8');
  const rows = new Map();
  for (const m of doc.matchAll(/^- `([A-Za-z]+) \{([^}]*)\}`/gm)) rows.set(m[1], m[2].split(',').map((f) => f.trim()).filter(Boolean));
  const expected = {
    Project: Object.keys(makeProject({ id: 'p', name: 'n', kind: 'local' })),
    Spec: Object.keys(makeSpec({ id: 's', projectId: 'p', title: 't', acceptance: [] })),
    Plan: Object.keys(makePlan({ id: 'pl', specId: 's', tasks: [] })),
    Task: Object.keys(makeTask({ id: 't', planId: 'pl', title: 'x' })),
  };
  for (const [name, fields] of Object.entries(expected)) {
    if (JSON.stringify(rows.get(name)) !== JSON.stringify(fields)) throw new Error(`${name} row is ${JSON.stringify(rows.get(name))}, factory is ${JSON.stringify(fields)}`);
  }
  if (!doc.includes('dispatchBlockers(schema, env)')) throw new Error('dispatchBlockers signature not documented');
});

// F5 - id validation on every DTO.
check('F5', 'plan and task ids are validated', () => {
  if (validatePlan({ id: 'bad id!', specId: 'ok', tasks: [] }).ok) throw new Error('plan.id not validated');
  if (validatePlan({ id: 'ok', specId: 'bad id!', tasks: [] }).ok) throw new Error('plan.specId not validated');
  if (validateTask({ id: 'bad id!', planId: 'ok', title: 't' }).ok) throw new Error('task.id not validated');
  if (validateTask({ id: 'ok', planId: 'bad id!', title: 't' }).ok) throw new Error('task.planId not validated');
});

// F6/F7 - fixture fidelity and state adoption, on the real app runtime.
const rt = createForgeRuntime();
try {
  const F = rt.ctx.Forge;
  check('F6', 'the fixture loads every script index.html loads', () => {
    const html = readFileSync('index.html', 'utf8');
    const refs = [...html.matchAll(/<script[^>]*\bsrc\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]).filter((u) => u.endsWith('.js') && !/^(?:https?:)?\/\//.test(u));
    if (rt.scripts.length !== refs.length) throw new Error(`fixture ${rt.scripts.length} vs index.html ${refs.length}`);
    if (!rt.scripts.includes('visuals.js')) throw new Error('visuals.js still missing');
  });
  check('F7', 'all twelve real state keys have a declared owner and one path is migrated', () => {
    const live = Object.keys(F.state).filter((k) => typeof F.state[k] !== 'function').sort();
    if (JSON.stringify(live) !== JSON.stringify([...STATE_KEYS].sort())) throw new Error(`STATE_KEYS ${STATE_KEYS.length} vs live ${live.length}`);
    if (F.v6.ownership.unowned(live).length) throw new Error('unowned state keys remain');
    F.state.replaceFiles({ 'index.html': '<h1>a</h1>' }, 'probe');
    F.ide.workspace.syncFromFiles();
    F.ide.workspace.updateDraft('index.html', '<h1>b</h1>');
    F.ide.workspace.saveFile('index.html');
    if (!F.v6.getCallLog().some((e) => e.service === 'state' && e.method === 'replaceFiles' && e.outcome === 'ok')) throw new Error('the IDE save did not go through ownedState');
  });
} finally { rt.destroy(); }

// F8/F9/F10 - round-2 findings: busy ownership key, per-module handles, site count.
const rt2 = createForgeRuntime();
try {
  const F = rt2.ctx.Forge;
  check('F8', 'setBusy works for the declared writer (gated on the ui key)', () => {
    F.v6write('runtime', 'setBusy', true);
    if (F.state.getSummary().busy !== true) throw new Error('setBusy did not take effect');
    let code = null;
    try { F.v6write('editor', 'setBusy', false); } catch (e) { code = e.code; }
    if (code !== ERROR_CODES.POLICY_DENIED) throw new Error(`editor was not refused busy (${code})`);
  });
  check('F9', 'per-module handles: right owner writes, others are refused', () => {
    F.v6.ownerFor('history').setHist([{ role: 'user', content: 'x' }]);
    if (F.state.hist.length !== 1) throw new Error('the history handle could not write hist');
    for (const [owner, method, arg] of [['editor', 'setHist', []], ['history', 'setMem', 'x'], ['memory', 'setHist', []]]) {
      let code = null;
      try { F.v6.ownerFor(owner)[method](arg); } catch (e) { code = e.code; }
      if (code !== ERROR_CODES.POLICY_DENIED) throw new Error(`${owner}.${method} was not refused (${code})`);
    }
    let missing = null;
    try { F.v6.ownerFor('nobody'); } catch (e) { missing = e.code; }
    if (missing !== ERROR_CODES.NOT_FOUND) throw new Error('unknown owner was not refused');
  });
  check('F10', 'no direct Forge.state write sites remain outside the shim', () => {
    const roots = ['app.js', 'app2.js', 'app3.js', 'app4.js', 'app5.js', 'app6.js', 'app7.js', 'app8.js', 'app9.js',
      'app10.js', 'app11.js', 'app12.js', 'app13.js', 'app14.js', 'app15.js', 'app16.js', 'brain', 'core', 'editor', 'tools'];
    const skip = new Set(['node_modules', 'dist', 'vendor', 'packages', 'tests']);
    const allowed = new Set(['app.js', path.join('editor', 'editor-state.js')]);
    const walk = (target, out = []) => {
      const st = statSync(target);
      if (st.isFile()) { if (target.endsWith('.js')) out.push(target); return out; }
      for (const entry of readdirSync(target)) { if (!skip.has(entry)) walk(path.join(target, entry), out); }
      return out;
    };
    const re = /Forge\.state\.(?:set(?:Files|Hist|Mem|Busy)|replaceFiles)\s*\(/g;
    const offenders = [];
    let migrated = 0;
    for (const file of roots.flatMap((r) => walk(r))) {
      const src = readFileSync(file, 'utf8');
      if (!allowed.has(file)) for (const m of src.matchAll(re)) offenders.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
      migrated += [...src.matchAll(/Forge\.v6write\(/g)].length;
    }
    if (offenders.length) throw new Error(`direct writes remain: ${offenders.join(', ')}`);
    if (migrated < 10) throw new Error(`only ${migrated} migrated call sites`);
  });
} finally { rt2.destroy(); }

let failed = 0;
for (const [id, status, name] of results) {
  if (status === 'FAIL') failed += 1;
  console.log(`${status} ${id} ${name}`);
}
console.log(failed ? `verify-p1-findings: ${failed} FAILED` : 'verify-p1-findings: all scenarios PASS');
process.exit(failed ? 1 : 0);
