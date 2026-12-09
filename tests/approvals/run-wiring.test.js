// P7 post-10, idea 4, slice 2: the run path consults the preset before anything runs.
// What this proves end to end: allow reaches the executor, deny does not and carries its reason, ask is held as a pending approval
// and does NOT run, and a spending record - marked, or unmarked on a paid host - never reaches the executor under any preset.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createGuardedTools, PENDING_CAP } from '../../packages/tool-runtime/guarded-run.js';
import { createPresetEngine, PRESETS, PAID_HOSTS } from '../../packages/approvals/preset.js';
import { describeVerdict, REASONS } from '../../packages/approvals/words.js';
import { LANGS, t } from '../../packages/tool-runtime/strings.js';

const rec = (over = {}) => ({
  id: 'demo.tool',
  group: 'demo',
  tier: 'browser',
  risk: 'read',
  capabilities: ['files'],
  egress: { needs: false, hosts: [] },
  spends: false,
  ...over,
});

/** A registry that records every call that actually reached the executor, and can be switched off mid-test. */
function registry() {
  const runs = [];
  const state = { on: true };
  return {
    runs,
    configure() {},
    enabled: () => state.on,
    setEnabled: (v) => { state.on = v; },
    async run(id, args) { runs.push({ id, args }); return { ok: true, tool: id }; },
  };
}

const guarded = (preset, records) => {
  const tools = registry();
  const approval = createPresetEngine({ preset, now: () => 1700000000000 });
  const g = createGuardedTools({ tools, records, approval, fetchImpl: async () => ({ ok: false, status: 599 }), mode: 'local-only' });
  return { tools, g, approval };
};

test('run wiring: a local read runs and a write asks, and the ask never reaches the executor', async () => {
  const { tools, g } = guarded('ask-all', [rec({ id: 'a.read' }), rec({ id: 'b.write', risk: 'write' })]);
  const read = await g.run('a.read', {});
  assert.equal(read.ok, true);
  assert.deepEqual(tools.runs.map((r) => r.id), ['a.read']);
  const write = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(write.ok, false);
  assert.equal(write.code, 'E_TOOL_PENDING_APPROVAL');
  assert.equal(write.why, 'ask-all');
  assert.deepEqual(tools.runs.map((r) => r.id), ['a.read'], 'an ask is held, not run');
  assert.equal(g.pending().length, 1);
  assert.equal(g.pending()[0].toolId, 'b.write');
  assert.equal(g.pending()[0].pendingId, undefined);
  assert.equal(write.pendingId, g.pending()[0].id, 'the refusal names the pending approval it created');
});

test('run wiring: safe-auto runs a project write and holds a write outside the project', async () => {
  const { tools, g } = guarded('safe-auto', [rec({ id: 'b.write', risk: 'write' })]);
  const inside = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(inside.ok, true);
  assert.equal(tools.runs.length, 1);
  const outside = await g.run('b.write', { path: '../outside.js' });
  assert.equal(outside.code, 'E_TOOL_PENDING_APPROVAL');
  assert.equal(outside.why, 'outside-project');
  assert.equal(tools.runs.length, 1, 'the outside write did not run');
});

test('run wiring: full-auto runs what the record permits and still refuses what it does not', async () => {
  const { tools, g } = guarded('full-auto', [
    rec({ id: 'b.write', risk: 'write', egress: { needs: true, hosts: ['example.com'] } }),
    rec({ id: 'c.off', risk: 'write', enabled: false }),
  ]);
  const allowed = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(allowed.ok, true);
  const off = await g.run('c.off', { path: 'src/a.js' });
  assert.equal(off.code, 'E_TOOL_DENIED');
  assert.equal(off.why, 'switched-off');
  assert.deepEqual(tools.runs.map((r) => r.id), ['b.write']);
});

test('run wiring: a spending record and an unmarked paid-host record never reach the executor, under all three presets', async () => {
  const paid = PAID_HOSTS[0];
  for (const preset of PRESETS) {
    const marked = guarded(preset, [rec({ id: 'pay.marked', risk: 'write', spends: true })]);
    const markedResult = await marked.g.run('pay.marked', { path: 'src/a.js' });
    assert.equal(markedResult.code, 'E_TOOL_DENIED', `${preset}: a marked spending record is refused`);
    assert.equal(markedResult.why, 'spends');
    assert.equal(marked.tools.runs.length, 0, `${preset}: it did not reach the executor`);

    const unmarked = guarded(preset, [rec({ id: 'pay.unmarked', risk: 'write', spends: false, egress: { needs: true, hosts: [paid] } })]);
    const unmarkedResult = await unmarked.g.run('pay.unmarked', { path: 'src/a.js' });
    assert.equal(unmarkedResult.code, 'E_TOOL_DENIED', `${preset}: an unmarked record naming ${paid} is refused`);
    assert.equal(unmarkedResult.why, 'spends-host');
    assert.equal(unmarked.tools.runs.length, 0, `${preset}: it did not reach the executor`);
  }
});

test('run wiring: no engine means the shipped default, so a dangerous call is refused and an ordinary one waits', async () => {
  // The default is ask-all with the dangerous refusal kept inside it: an ordinary write is held for an answer, and the tools that
  // run a program or change files on the user's own computer are refused until the opt-out is written. The guarantee that matters
  // is the same one as before: a call nobody allowed does not run.
  const tools = registry();
  const g = createGuardedTools({
    tools,
    records: [rec({ id: 'b.write', risk: 'write' }), rec({ id: 'b.pc', tier: 'pc', risk: 'write' })],
    fetchImpl: async () => ({}),
    mode: 'local-only',
  });
  const danger = await g.run('b.pc', { path: 'src/a.js' });
  assert.equal(danger.code, 'E_TOOL_DENIED');
  assert.equal(danger.why, 'dangerous-tool');
  assert.equal(tools.runs.length, 0, 'the dangerous call never reached the tool');
  const plain = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(plain.code, 'E_TOOL_PENDING_APPROVAL', 'and an ordinary write waits for an answer instead of running');
  assert.equal(tools.runs.length, 0, 'so nothing ran without an answer');
});

test('run wiring: a granted call runs once, cannot be replayed, and a refused one never runs', async () => {
  const { tools, g } = guarded('ask-all', [rec({ id: 'b.write', risk: 'write' })]);
  const held = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(held.code, 'E_TOOL_PENDING_APPROVAL');
  const granted = await g.resolvePending(held.pendingId, 'grant');
  assert.equal(granted.ok, true);
  assert.equal(granted.granted, true);
  assert.deepEqual(tools.runs.map((r) => r.id), ['b.write'], 'the granted call ran exactly once');
  assert.equal(g.pending().length, 0, 'the entry left the list');
  const replay = await g.resolvePending(held.pendingId, 'grant');
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'E_PENDING_UNKNOWN', 'an answer cannot be replayed');
  assert.equal(tools.runs.length, 1);

  const held2 = await g.run('b.write', { path: 'src/b.js' });
  const refused = await g.resolvePending(held2.pendingId, 'refuse');
  assert.equal(refused.ok, true);
  assert.equal(refused.granted, false);
  assert.equal(tools.runs.length, 1, 'a refused call never reaches the executor');
  // A grant is one call, not a standing permission: the next call asks again.
  const held3 = await g.run('b.write', { path: 'src/c.js' });
  assert.equal(held3.code, 'E_TOOL_PENDING_APPROVAL');
});

test('run wiring: an unrecorded tool never reaches the executor', async () => {
  const { tools, g } = guarded('full-auto', []);
  const result = await g.run('ghost.tool', {});
  assert.equal(result.code, 'E_TOOL_UNRECORDED');
  assert.equal(tools.runs.length, 0);
});

test('run wiring: every reason the engine can give has a plain sentence in both languages', () => {
  for (const lang of LANGS) {
    for (const why of REASONS) {
      const denied = describeVerdict(lang, { decision: 'deny', why });
      const held = describeVerdict(lang, { decision: 'ask', why });
      assert.equal(typeof denied, 'string');
      assert.ok(denied.length > 10, `${lang}/${why}: the denial sentence is a sentence`);
      assert.ok(held.length > 10, `${lang}/${why}: the held sentence is a sentence`);
      assert.ok(!denied.includes('{'), `${lang}/${why}: no placeholder is left unfilled`);
      assert.ok(!held.includes('{'), `${lang}/${why}: no placeholder is left unfilled`);
    }
  }
  // The two decisions read differently, or a person cannot tell "not run" from "waiting for you".
  assert.notEqual(describeVerdict('en', { decision: 'deny', why: 'spends' }), describeVerdict('en', { decision: 'ask', why: 'spends' }));
});

test('run wiring: a denial never promises an approval it cannot give', () => {
  for (const lang of LANGS) {
    for (const why of REASONS) {
      const denied = describeVerdict(lang, { decision: 'deny', why });
      const held = describeVerdict(lang, { decision: 'ask', why });
      assert.equal(denied.includes(t(lang, 'preset.pending').split('{reason}')[0].trim()), false, `${lang}/${why}: the denial does not carry the held-call wording`);
      assert.equal(/موافقتك|your approval/.test(denied), false, `${lang}/${why}: a denial offers no approval (${denied})`);
    }
  }
  // The held call is the one that asks for a decision, and it says so.
  assert.match(describeVerdict('en', { decision: 'ask', why: 'ask-all' }), /your approval/);
});

test('run wiring: a grant re-reads the record, so a tool switched off while its call waited does not run', async () => {
  const tools = registry();
  const g = createGuardedTools({
    tools,
    records: [rec({ id: 'b.write', risk: 'write' })],
    approval: createPresetEngine({ preset: 'ask-all' }),
    fetchImpl: async () => ({ ok: false, status: 599 }),
    mode: 'local-only',
  });
  const held = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(held.code, 'E_TOOL_PENDING_APPROVAL', 'the write is held');
  tools.setEnabled(false);
  const granted = await g.resolvePending(held.pendingId, 'grant');
  assert.equal(granted.granted, true);
  assert.equal(granted.ok, false, 'the answer does not run a tool that was switched off while the call waited');
  assert.equal(granted.result.why, 'switched-off');
  assert.deepEqual(tools.runs, [], 'nothing reached the executor');
  assert.equal(g.pending().length, 0, 'the answered call leaves the list either way');
});

test('run wiring: a grant re-reads the record, so a host list that stopped reading while the call waited is refused', async () => {
  const tools = registry();
  const record = rec({ id: 'b.read', risk: 'read', egress: { needs: true, hosts: ['api.example.com'] } });
  const g = createGuardedTools({
    tools,
    records: [record],
    approval: createPresetEngine({ preset: 'ask-all' }),
    fetchImpl: async () => ({ ok: false, status: 599 }),
    mode: 'local-only',
  });
  const held = await g.run('b.read', {});
  assert.equal(held.code, 'E_TOOL_PENDING_APPROVAL', 'the egress read is held');
  // The record's host list stops reading as a host list while the call waits: the grant must not run on the old answer alone.
  record.egress.hosts = [''];
  const granted = await g.resolvePending(held.pendingId, 'grant');
  assert.equal(granted.ok, false);
  assert.equal(granted.result.why, 'bad-hosts');
  assert.deepEqual(tools.runs, [], 'nothing reached the executor');
});

test('run wiring: pending ids are stable and the list is capped', async () => {
  const { g } = guarded('ask-all', [rec({ id: 'b.write', risk: 'write' })]);
  const ids = [];
  for (let n = 0; n < PENDING_CAP + 3; n += 1) {
    const result = await g.run('b.write', { path: 'src/a.js' });
    ids.push(result.pendingId);
  }
  assert.equal(new Set(ids).size, ids.length, 'no id is reused, so an answer cannot land on the wrong call');
  assert.equal(g.pending().length, PENDING_CAP, 'the list is capped');
  assert.equal(g.pending()[g.pending().length - 1].id, ids[ids.length - 1], 'the newest call is kept');
});

test('run wiring: an unknown reason is refused loudly rather than printed as a code', () => {
  assert.throws(() => describeVerdict('en', { decision: 'deny', why: 'made-up' }));
});

// A caller that is waiting on a held call has to be able to learn the answer: the entry leaves the pending list when a person
// answers, so the answer itself is recorded, and a refusal is recorded as a refusal rather than as no answer at all.
test('run wiring: the answer to a held call is recorded, so a waiting caller can learn it', async () => {
  const { g } = guarded('ask-all', [rec({ id: 'b.write', risk: 'write' })]);
  const held = await g.run('b.write', { path: 'src/a.js' });
  assert.equal(held.code, 'E_TOOL_PENDING_APPROVAL');
  assert.equal(g.resolution(held.pendingId), null, 'nothing is recorded before a person answers');
  await g.resolvePending(held.pendingId, 'grant');
  const after = g.resolution(held.pendingId);
  assert.ok(after, 'the answer is readable after it is given');
  assert.equal(after.granted, true);
  assert.equal(after.ok, true, 'the granted call really ran');
  const held2 = await g.run('b.write', { path: 'src/b.js' });
  await g.resolvePending(held2.pendingId, 'refuse');
  const refused = g.resolution(held2.pendingId);
  assert.ok(refused, 'a refusal is recorded too');
  assert.equal(refused.granted, false, 'a refusal is recorded as a refusal, not as a missing answer');
});
