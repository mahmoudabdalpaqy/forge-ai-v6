// P7 post-10, idea 4, slice 1: the approval preset and its rule engine.
// Every test here is a claim the engine has to keep: what each preset asks, what it allows on its own, what no preset may ever
// allow (money, a host the record does not name, a path nobody can read), who may change it, and what it writes down.
import test from 'node:test';
import assert from 'node:assert/strict';

import { PRESETS, DEFAULT_PRESET, PAID_HOSTS, resolveProjectPath, decide, createPresetEngine, createPresetAuthority, normalizeHost } from '../../packages/approvals/preset.js';
import { ONLINE_PROVIDER_HOSTS } from '../../packages/model/online-transport.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { recordFromDefinition, validateManifest, validateRecord } from '../../packages/tool-runtime/manifest.js';
import { buildTable } from '../../scripts/generate-tool-records.mjs';
import fs from 'node:fs';

/** A record shaped like the ones the runtime builds, with only the field under test changed. */
const rec = (over = {}) => ({
  id: 'demo.tool',
  group: 'demo',
  tier: 'browser',
  risk: 'read',
  capabilities: ['files'],
  egress: { needs: false, hosts: [] },
  spends: false,
  enabled: true,
  ...over,
});

test('presets: the vocabulary is four names, and an unknown name falls back to the shipped default', () => {
  // ask-all is the shipped default, with one refusal kept inside it: ordinary run and write tools ask, and the tools that run a
  // program or change files on the user's own computer are refused until the opt-out is written. The other names keep the
  // meanings they were tested with.
  assert.deepEqual([...PRESETS], ['deny-dangerous', 'ask-all', 'safe-auto', 'full-auto']);
  assert.equal(DEFAULT_PRESET, 'ask-all');
  const engine = createPresetEngine({ preset: 'yolo' });
  assert.equal(engine.preset(), 'ask-all', 'an unknown preset name is not a preset');
  assert.equal(decide({ record: rec({ risk: 'write' }), call: { path: 'a.txt' }, preset: 'yolo' }).decision, 'ask', 'and it falls back to the default, which asks for a write rather than letting it run');
});

test('presets: ask-all asks for every write and every run', () => {
  for (const risk of ['write', 'run']) {
    const answer = decide({ record: rec({ risk }), call: { path: 'src/a.js' }, preset: 'ask-all' });
    assert.equal(answer.decision, 'ask', `ask-all must ask for a ${risk}`);
    assert.equal(answer.why, 'ask-all');
  }
});

test('presets: ask-all runs a plain local read without asking, as V5 does today', () => {
  const answer = decide({ record: rec(), call: {}, preset: 'ask-all' });
  assert.equal(answer.decision, 'allow');
  assert.equal(answer.why, 'read-local');
});

test('presets: safe-auto allows a project write and asks for a write outside the project', () => {
  const inside = decide({ record: rec({ risk: 'write' }), call: { path: 'src/notes/a.md' }, preset: 'safe-auto' });
  assert.equal(inside.decision, 'allow');
  assert.equal(inside.why, 'project-write');
  const outside = decide({ record: rec({ risk: 'write' }), call: { path: '../outside.md' }, preset: 'safe-auto' });
  assert.equal(outside.decision, 'ask');
  assert.equal(outside.why, 'outside-project');
});

test('presets: safe-auto asks for a write that names no path at all', () => {
  const answer = decide({ record: rec({ risk: 'write' }), call: {}, preset: 'safe-auto' });
  assert.equal(answer.decision, 'ask', 'a write with no destination is not "inside the project" by default');
  assert.equal(answer.why, 'ask-all');
});

test('presets: safe-auto asks for anything with egress, and for every run', () => {
  const egress = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: ['example.com'] } }), call: { path: 'a.txt', hosts: ['example.com'] }, preset: 'safe-auto' });
  assert.equal(egress.decision, 'ask');
  assert.equal(egress.why, 'egress');
  const run = decide({ record: rec({ risk: 'run' }), call: { path: 'scripts/build.mjs' }, preset: 'safe-auto' });
  assert.equal(run.decision, 'ask');
  assert.equal(run.why, 'run');
});

test('presets: full-auto still denies a host the record does not name', () => {
  const answer = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: ['example.com'] } }), call: { path: 'a.txt', hosts: ['evil.example'] }, preset: 'full-auto' });
  assert.equal(answer.decision, 'deny');
  assert.equal(answer.why, 'host-not-in-record');
  // And the host it DOES name is allowed without asking, which is what full-auto is for.
  const named = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: ['example.com'] } }), call: { path: 'a.txt', hosts: ['example.com'] }, preset: 'full-auto' });
  assert.equal(named.decision, 'allow');
  assert.equal(named.why, 'full-auto');
});

test('presets: full-auto still refuses a tool whose kill switch is off', () => {
  const answer = decide({ record: rec({ risk: 'write', enabled: false }), call: { path: 'a.txt' }, preset: 'full-auto' });
  assert.equal(answer.decision, 'deny');
  assert.equal(answer.why, 'switched-off');
});

test('presets: every record marked spends is denied under all three presets, and the manifest validator cannot clear the marker', () => {
  const spending = TOOL_RECORDS.filter((r) => r.spends === true);
  // Today no live tool spends, and that is a fact worth pinning rather than a hole: the floor below is proven on records that
  // ARE marked, so the day a tool declares it, the deny is already there.
  assert.equal(spending.length, 0, 'a live tool now declares spends:true; this test must be extended to name it');
  for (const preset of PRESETS) {
    for (const record of [rec({ id: 'pay.charge', risk: 'read', spends: true }), rec({ id: 'pay.write', risk: 'write', spends: true }), { ...TOOL_RECORDS[0], spends: true }]) {
      const answer = decide({ record, call: {}, preset });
      assert.equal(answer.decision, 'deny', `${record.id} must be denied under ${preset}`);
      assert.equal(answer.why, 'spends', `${record.id} is denied for spending, not for something else`);
    }
  }
  // A manifest may mark its own record as spending and may never unmark a built-in.
  const builtin = { ...TOOL_RECORDS[0], spends: true };
  const cleared = validateManifest({ builtins: [builtin], records: [{ ...builtin, spends: false }] });
  assert.equal(cleared.ok, false);
  assert.equal(cleared.refused[0].code, 'E_TOOL_SPENDS_CLEARED');
  const omitted = validateManifest({ builtins: [builtin], records: [{ ...builtin, spends: undefined }] });
  assert.equal(omitted.ok, false, 'omitting the field on a spending built-in is clearing it');
  assert.equal(omitted.refused[0].code, 'E_TOOL_SPENDS_CLEARED');
  const kept = validateManifest({ builtins: [builtin], records: [{ ...builtin, spends: true }] });
  assert.equal(kept.ok, true);
  assert.equal(kept.accepted[0].spends, true);
  // A manifest may raise the marker on a record of its own.
  const raised = validateManifest({ builtins: [{ ...TOOL_RECORDS[0], spends: false }], records: [{ ...TOOL_RECORDS[0], spends: true }] });
  assert.equal(raised.ok, true);
  assert.equal(raised.accepted[0].spends, true, 'an accepted manifest record keeps the marker it raised');
  // And the field is a boolean or nothing at all.
  assert.equal(validateRecord({ ...TOOL_RECORDS[0], spends: 'yes' }).code, 'E_TOOL_SPENDS_INVALID');
});

test('presets: a paid host is denied even when the record forgot to mark itself', () => {
  for (const host of PAID_HOSTS) {
    const answer = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: [host] }, spends: false }), call: { path: 'a.txt', hosts: [host] }, preset: 'full-auto' });
    assert.equal(answer.decision, 'deny', `${host} must be refused whatever the record says about itself`);
    assert.equal(answer.why, 'spends-host');
  }
});

test('presets: the deny-list contains every host in ONLINE_PROVIDER_HOSTS, so the two cannot drift', () => {
  for (const host of ONLINE_PROVIDER_HOSTS) assert.ok(PAID_HOSTS.includes(host), `${host} is a provider host and must be in the paid deny-list`);
  assert.ok(PAID_HOSTS.length > 0);
});

test('presets: a host list that is not a list is refused, not read as an empty one', () => {
  for (const bad of [{ host: 'api.openai.com' }, 42, true, null]) {
    const answer = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: ['api.openai.com'] } }), call: { path: 'a.txt', hosts: bad }, preset: 'full-auto' });
    assert.equal(answer.decision, 'deny', `${JSON.stringify(bad)} must not read as a plain local call`);
    assert.equal(answer.why, 'bad-hosts');
  }
  for (const bad of [[42], [''], [null]]) {
    assert.equal(decide({ record: rec({ risk: 'write' }), call: { path: 'a.txt', hosts: bad }, preset: 'full-auto' }).why, 'bad-hosts');
  }
  // A single string is a one-element list, not a refusal - and it is still judged.
  const one = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: ['example.com'] } }), call: { path: 'a.txt', hosts: 'example.com' }, preset: 'full-auto' });
  assert.equal(one.decision, 'allow');
});

test('presets: a paid host is caught however it is spelled', () => {
  const spellings = [' api.openai.com ', 'api.openai.com.', 'api.openai.com:443', 'https://api.openai.com/v1', 'HTTPS://API.OPENAI.COM/x?y=1', 'api.stripe.com.', 'user@api.paypal.com'];
  for (const spelling of spellings) {
    const host = normalizeHost(spelling);
    assert.ok(PAID_HOSTS.includes(host), `${spelling} normalises to ${host}, which must be on the paid list`);
    for (const preset of PRESETS) {
      const answer = decide({ record: rec({ risk: 'write', egress: { needs: true, hosts: [spelling] }, spends: false }), call: { path: 'a.txt', hosts: [spelling] }, preset });
      assert.equal(answer.decision, 'deny', `${spelling} under ${preset}`);
      assert.equal(answer.why, 'spends-host');
    }
  }
});

test('presets: the paid deny-list is exactly the provider hosts plus the named paid and payment hosts', () => {
  // Pinned on purpose: this list is the second net under the spending marker, and a host quietly leaving it is the failure it
  // exists to prevent. The provider hosts come from the model port; the rest are the paid APIs and payment providers named here.
  const expected = [...new Set([
    ...ONLINE_PROVIDER_HOSTS,
    'api.openai.com', 'api.anthropic.com', 'openai.azure.com',
    'api.stripe.com', 'checkout.stripe.com', 'api.paypal.com', 'www.paypal.com',
  ])].sort();
  assert.deepEqual([...PAID_HOSTS], expected);
});

test('presets: an imported record keeps a spending marker its own manifest raised', () => {
  const imported = { id: 'vendor.pay', group: 'vendor', tier: 'browser', risk: 'read', title: 'pay', description: 'pay', args: {}, capabilities: [], egress: { needs: false, hosts: [] }, spends: true };
  const result = validateManifest({ builtins: TOOL_RECORDS, records: [imported] });
  assert.equal(result.ok, true, JSON.stringify(result.refused));
  assert.equal(result.accepted[0].origin, 'imported');
  assert.equal(result.accepted[0].spends, true, 'a manifest that marks its own tool as spending is taken at its word');
  for (const preset of PRESETS) assert.equal(decide({ record: result.accepted[0], call: {}, preset }).why, 'spends');
});

test('presets: spends travels from the tool definition through recordFromDefinition into the generated table', () => {
  const fromDefinition = recordFromDefinition({ id: 'demo.pay', group: 'demo', tier: 'browser', risk: 'write', title: 'pay', run: () => {} });
  assert.equal(fromDefinition.spends, false, 'a definition that does not say it spends does not spend');
  const declared = recordFromDefinition({ id: 'demo.pay', group: 'demo', tier: 'browser', risk: 'write', title: 'pay', spends: true, run: () => {} });
  assert.equal(declared.spends, true, 'a definition that says it spends is carried into its record');
  // The committed table is the live registry's own output: the field arrives by regeneration, never by hand.
  assert.equal(TOOL_RECORDS.length > 0, true);
  for (const record of TOOL_RECORDS) assert.equal(typeof record.spends, 'boolean', `${record.id} has no spends marker`);
});

test('presets: the committed table is exactly the generator\'s own output, marker included', () => {
  const file = new URL('../../packages/tool-runtime/records.generated.js', import.meta.url);
  assert.equal(fs.readFileSync(file, 'utf8'), buildTable(), 'the committed table is not what the generator writes; re-run node scripts/generate-tool-records.mjs');
});

test('presets: a preset cannot be set by a manifest, a model reply or a tool call', () => {
  const authority = createPresetAuthority();
  const engine = createPresetEngine({ preset: 'ask-all', authority });
  // Every data-driven path carries VALUES, and no value is a reference to the capability: a string that spells the old source,
  // an object shaped like the capability, and a capability minted elsewhere are all refused.
  for (const forged of ['settings', { authority: 'preset-settings' }, createPresetAuthority(), null, undefined, 1]) {
    const refused = engine.setPreset('full-auto', forged);
    assert.equal(refused.ok, false, `${JSON.stringify(forged)} must not change the preset`);
    assert.equal(refused.code, 'E_PRESET_SOURCE');
    assert.equal(engine.preset(), 'ask-all', 'a refused change leaves the preset where it was');
  }
  // The capability is not readable off the engine: an enumerable property would be a way in for anything that can walk the object.
  assert.deepEqual(Object.keys(engine).sort(), ['evaluate', 'journal', 'preset', 'setPreset', 'trail']);
  assert.equal(JSON.stringify(engine).includes('preset-settings'), false);
  for (const key of Object.keys(engine)) assert.notEqual(engine[key], authority, `${key} is not the capability`);
  // With the capability it works, and an unknown name is still refused.
  assert.equal(engine.setPreset('safe-auto', authority).ok, true);
  assert.equal(engine.preset(), 'safe-auto');
  assert.equal(engine.setPreset('everything', authority).code, 'E_PRESET_UNKNOWN');
  // An engine built without a capability cannot be moved by anyone at all.
  const sealed = createPresetEngine({ preset: 'ask-all' });
  assert.equal(sealed.setPreset('full-auto', createPresetAuthority()).code, 'E_PRESET_SOURCE');
  assert.equal(sealed.preset(), 'ask-all');
});

test('presets: every auto-allow appears in the trail with its preset and rule', () => {
  const engine = createPresetEngine({ preset: 'safe-auto', now: () => 1700000000000 });
  const allowed = engine.evaluate({ record: rec({ risk: 'write' }), call: { path: 'src/a.js', hosts: [] } });
  assert.equal(allowed.decision, 'allow');
  const asked = engine.evaluate({ record: rec({ risk: 'run' }), call: { path: 'scripts/build.mjs' } });
  assert.equal(asked.decision, 'ask');
  const trail = engine.trail();
  assert.equal(trail.length, 1, 'an ask is not an auto-allow and does not enter the trail');
  assert.deepEqual({ ...trail[0] }, { at: 1700000000000, toolId: 'demo.tool', decision: 'allow', preset: 'safe-auto', why: 'project-write', hosts: [] });
  // A read with no egress runs without asking under every preset, and is recorded too: the trail is what happened.
  engine.evaluate({ record: rec(), call: {} });
  assert.equal(engine.trail().length, 2);
  assert.equal(engine.trail()[1].why, 'read-local');
  // No clock injected, no clock read: the engine stamps 0 rather than reaching for the wall clock.
  const timeless = createPresetEngine({ preset: 'ask-all' });
  timeless.evaluate({ record: rec(), call: {} });
  assert.equal(timeless.trail()[0].at, 0, 'the engine does not read the clock');
});

test('presets: switching to ask-all takes effect on the next call', () => {
  const authority = createPresetAuthority();
  const engine = createPresetEngine({ preset: 'full-auto', authority });
  const write = { record: rec({ risk: 'write' }), call: { path: 'src/a.js' } };
  assert.equal(engine.evaluate(write).decision, 'allow');
  const changed = engine.setPreset('ask-all', authority);
  assert.equal(changed.ok, true);
  assert.equal(engine.evaluate(write).decision, 'ask', 'the change applies to the next call, not the next reload');
  assert.equal(engine.trail().length, 1, 'only the call made before the change was auto-allowed');
  assert.deepEqual(engine.journal().map((j) => [j.from, j.to]), [['full-auto', 'ask-all']]);
});

test('presets: a path that climbs out with .. is asked at best and denied when it cannot be trusted', () => {
  assert.deepEqual({ ...resolveProjectPath('a/../b.txt') }, { ok: true, path: 'b.txt' });
  assert.deepEqual({ ...resolveProjectPath('src/../../b.txt') }, { ok: false, why: 'outside' });
  assert.deepEqual({ ...resolveProjectPath('../b.txt') }, { ok: false, why: 'outside' });
  const answer = decide({ record: rec({ risk: 'write' }), call: { path: 'src/../../b.txt' }, preset: 'safe-auto' });
  assert.equal(answer.decision, 'ask');
  assert.equal(answer.why, 'outside-project');
});

test('presets: an absolute path outside the project is asked under safe-auto, never allowed', () => {
  for (const path of ['/etc/passwd', 'C:\\Windows\\system.ini', '//server/share/a.txt']) {
    assert.deepEqual({ ...resolveProjectPath(path) }, { ok: false, why: 'outside' }, `${path} is outside the project`);
    const answer = decide({ record: rec({ risk: 'write' }), call: { path }, preset: 'safe-auto' });
    assert.equal(answer.decision, 'ask', `${path} must not be allowed without asking`);
  }
});

test('presets: an unresolvable path is denied with why "unresolvable", under every preset', () => {
  for (const path of ['', '   ', 'a\u0000b', null, 42, '.']) {
    assert.deepEqual({ ...resolveProjectPath(path) }, { ok: false, why: 'unresolvable' }, `${JSON.stringify(path)} cannot be read`);
    for (const preset of PRESETS) {
      const answer = decide({ record: rec({ risk: 'write' }), call: { path }, preset });
      assert.equal(answer.decision, 'deny', `${JSON.stringify(path)} must be refused under ${preset}`);
      assert.equal(answer.why, 'unresolvable');
    }
  }
});

test('presets: a read that names a path is judged by that path, exactly as a write is', () => {
  const read = rec({ risk: 'read' });
  // Inside the project it is the everyday local read, under every preset.
  for (const preset of PRESETS) assert.equal(decide({ record: read, call: { path: 'src/a.js' }, preset }).decision, 'allow');
  // Outside it, it asks under ask-all and safe-auto, and runs under full-auto: "the project's files" is a place.
  for (const preset of ['ask-all', 'safe-auto']) {
    assert.equal(decide({ record: read, call: { path: '../outside.js' }, preset }).decision, 'ask', `${preset}: a read outside the project asks`);
  }
  assert.equal(decide({ record: read, call: { path: '/etc/passwd' }, preset: 'safe-auto' }).why, 'outside-project');
  assert.equal(decide({ record: read, call: { path: '../outside.js' }, preset: 'full-auto' }).decision, 'allow');
  // A read that names no path at all is still the plain local read.
  for (const preset of PRESETS) assert.equal(decide({ record: read, call: {}, preset }).decision, 'allow');
  // And one whose path cannot be read is refused, never guessed at.
  for (const preset of PRESETS) {
    const bad = decide({ record: read, call: { path: '' }, preset });
    assert.equal(bad.decision, 'deny', `${preset}: an unreadable read path is refused`);
    assert.equal(bad.why, 'unresolvable');
  }
});

test('presets: a helper read inside the project is allowed under safe-auto and full-auto, and asked under ask-all', () => {
  const helper = rec({ tier: 'pc', risk: 'read', capabilities: ['shell', 'files'] });
  const askAll = decide({ record: helper, call: { path: 'proj/a.txt' }, preset: 'ask-all' });
  assert.equal(askAll.decision, 'ask');
  assert.equal(askAll.why, 'helper-asks');
  for (const preset of ['safe-auto', 'full-auto']) {
    const answer = decide({ record: helper, call: { path: 'proj/a.txt' }, preset });
    assert.equal(answer.decision, 'allow', `${preset}: a file read on his own machine must not prompt every time`);
    // The reason names the rule that decided it: the sandbox under safe-auto, the preset itself under full-auto.
    assert.equal(answer.why, preset === 'safe-auto' ? 'helper-read' : 'helper-full-auto');
  }
});

test('presets: a helper read outside the project is asked under safe-auto and allowed under full-auto', () => {
  const helper = rec({ tier: 'pc', risk: 'read', capabilities: ['shell', 'files'] });
  const outside = decide({ record: helper, call: { path: '/etc/hosts' }, preset: 'safe-auto' });
  assert.equal(outside.decision, 'ask');
  assert.equal(outside.why, 'helper-asks');
  const auto = decide({ record: helper, call: { path: '/etc/hosts' }, preset: 'full-auto' });
  assert.equal(auto.decision, 'allow');
  assert.equal(auto.why, 'helper-full-auto');
  for (const preset of PRESETS) {
    const bad = decide({ record: helper, call: { path: '' }, preset });
    assert.equal(bad.decision, 'deny');
    assert.equal(bad.why, 'unresolvable');
  }
});

test('presets: a helper write inside the project runs on its own under safe-auto, exactly as the app\'s own write does', () => {
  const write = rec({ tier: 'pc', risk: 'write', capabilities: ['shell', 'files'] });
  const appWrite = decide({ record: rec({ risk: 'write' }), call: { path: 'proj/a.txt' }, preset: 'safe-auto' });
  const helperWrite = decide({ record: write, call: { path: 'proj/a.txt' }, preset: 'safe-auto' });
  // The same write must not depend on which tier happens to handle it: a coding agent that asks before every file write is not a
  // product anyone uses, and the project folder is the sandbox for both.
  assert.equal(helperWrite.decision, appWrite.decision, 'the same write asks the same way whichever tier runs it');
  assert.equal(helperWrite.decision, 'allow');
  assert.equal(helperWrite.why, 'project-write');
  // Outside the project it asks, and a path that cannot be read is refused.
  const outside = decide({ record: write, call: { path: '../outside.txt' }, preset: 'safe-auto' });
  assert.equal(outside.decision, 'ask');
  assert.equal(outside.why, 'helper-asks');
  assert.equal(decide({ record: write, call: { path: '' }, preset: 'safe-auto' }).why, 'unresolvable');
  // ask-all refuses it, because this record runs a program or changes files on the user's computer: the shipped default keeps that
  // refusal inside it. With the opt-out written it asks instead. full-auto runs it.
  const askAll = decide({ record: write, call: { path: 'proj/a.txt' }, preset: 'ask-all' });
  assert.equal(askAll.decision, 'deny');
  assert.equal(askAll.why, 'dangerous-tool');
  const askAllAllowed = decide({ record: write, call: { path: 'proj/a.txt' }, preset: 'ask-all', dangerousOptOut: true });
  assert.equal(askAllAllowed.decision, 'ask');
  assert.equal(askAllAllowed.why, 'helper-asks', 'the opt-out turns the refusal into one ask per call, never into an allow');
  const auto = decide({ record: write, call: { path: 'proj/a.txt' }, preset: 'full-auto' });
  assert.equal(auto.decision, 'allow');
  assert.equal(auto.why, 'helper-full-auto');
});

test('presets: a helper command asks under safe-auto and is allowed under full-auto', () => {
  const command = rec({ tier: 'pc', risk: 'run', capabilities: ['shell', 'files'] });
  const asked = decide({ record: command, call: { path: 'proj/a.txt' }, preset: 'safe-auto' });
  assert.equal(asked.decision, 'ask', 'safe-auto asks before a command');
  assert.equal(asked.why, 'helper-asks');
  const auto = decide({ record: command, call: { path: 'proj/a.txt' }, preset: 'full-auto' });
  assert.equal(auto.decision, 'allow');
  assert.equal(auto.why, 'helper-full-auto');
  // A command that names no path at all still asks: the sandbox is a place, and a command is not confined to it.
  assert.equal(decide({ record: command, call: {}, preset: 'safe-auto' }).decision, 'ask');
});

test('presets: a helper call that leaves the machine asks under safe-auto, whatever else it would be allowed', () => {
  const read = rec({ tier: 'pc', risk: 'read', capabilities: ['shell', 'files'], egress: { needs: true, hosts: ['api.example.com'] } });
  const write = rec({ tier: 'pc', risk: 'write', capabilities: ['shell', 'files'], egress: { needs: true, hosts: ['api.example.com'] } });
  for (const record of [read, write]) {
    const answer = decide({ record, call: { path: 'proj/a.txt', hosts: ['api.example.com'] }, preset: 'safe-auto' });
    assert.equal(answer.decision, 'ask', `${record.risk}: a helper call that reaches the network asks`);
    assert.equal(answer.why, 'egress');
    const auto = decide({ record, call: { path: 'proj/a.txt', hosts: ['api.example.com'] }, preset: 'full-auto' });
    assert.equal(auto.decision, 'allow');
  }
});

test('presets: a helper call whose real path lands outside the root is denied, symlink or not', () => {
  const helper = rec({ tier: 'pc', risk: 'read', capabilities: ['shell', 'files'] });
  for (const preset of PRESETS) {
    const answer = decide({ record: helper, call: { path: 'proj/link.txt', realPath: '../outside.txt' }, preset });
    assert.equal(answer.decision, 'deny', `${preset}: a link out of the root is refused`);
    assert.equal(answer.why, 'outside-helper-root');
  }
  const fine = decide({ record: helper, call: { path: 'proj/link.txt', realPath: 'proj/real.txt' }, preset: 'safe-auto' });
  assert.equal(fine.decision, 'allow');
  assert.equal(fine.why, 'helper-read');
});

test('presets: an unrecorded tool is denied under every preset', () => {
  for (const preset of PRESETS) {
    const answer = decide({ record: null, call: {}, preset });
    assert.equal(answer.decision, 'deny');
    assert.equal(answer.why, 'no-record');
  }
});
