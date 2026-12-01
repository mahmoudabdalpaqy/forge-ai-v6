// P7 slice 10(a): the declarative tool record. The generated table must equal the live registry exactly, every record must
// validate, and an imported manifest may only narrow what the runtime already allows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { recordFromDefinition, validateRecord, validateManifest, hostsInSource, MAX_DESCRIPTION_CHARS, CAPABILITIES } from '../../packages/tool-runtime/manifest.js';
import { buildRecords, loadRegistry } from '../../scripts/generate-tool-records.mjs';

const byId = (records) => new Map(records.map((r) => [r.id, r]));

test('manifest: the generated table equals the live registry exactly, and every record validates', () => {
  const live = buildRecords();
  assert.deepEqual(JSON.parse(JSON.stringify(TOOL_RECORDS)), JSON.parse(JSON.stringify(live)), 'the committed table drifted from the live registry; re-run scripts/generate-tool-records.mjs');
  // 83 since the fix loop's slice 3 added project.write: the count is a tripwire, and adding a tool means regenerating the table
  // (node scripts/generate-tool-records.mjs) and saying so here.
  assert.equal(live.length, 83, 'the registry has 83 tools today; a change here is a change to the generated table, not to this number');
  assert.equal(new Set(live.map((r) => r.id)).size, live.length, 'ids are unique');
  for (const record of live) {
    const v = validateRecord(record);
    assert.equal(v.ok, true, `${record.id}: ${v.reason}`);
  }
});

test('manifest: the records say what each tool actually does - hosts from the tool source, capabilities from the tier', () => {
  const records = byId(TOOL_RECORDS);
  const gh = records.get('github.repo');
  assert.equal(gh.egress.needs, true);
  assert.ok(gh.egress.hosts.includes('api.github.com'), 'the host the tool names in its own source');
  assert.deepEqual([...gh.capabilities], ['network']);
  const cargo = records.get('cargo.build');
  assert.equal(cargo.egress.needs, false, 'a local build tool names no host');
  assert.deepEqual([...cargo.capabilities].sort(), ['files', 'shell']);
  assert.equal(cargo.risk, 'run');
  const egressCount = TOOL_RECORDS.filter((r) => r.egress.needs).length;
  assert.ok(egressCount >= 10, `tools that reach the network: ${egressCount}`);
  assert.equal(hostsInSource(async () => { await fetch('https://Example.COM/x'); }).includes('example.com'), true, 'hosts are lowercased');
});

test('manifest: a record that breaks the vocabulary is refused with a named code', () => {
  const base = { id: 'x.tool', group: 'g', tier: 'browser', risk: 'read', description: 'd', args: {}, capabilities: [], egress: { needs: false, hosts: [] } };
  assert.equal(validateRecord(base).ok, true);
  assert.equal(validateRecord({ ...base, id: 'bad id' }).code, 'E_TOOL_ID_INVALID');
  assert.equal(validateRecord({ ...base, risk: 'nuke' }).code, 'E_TOOL_RISK_UNKNOWN');
  assert.equal(validateRecord({ ...base, capabilities: ['telepathy'] }).code, 'E_TOOL_CAPABILITY_UNKNOWN');
  assert.equal(validateRecord({ ...base, description: 'x'.repeat(MAX_DESCRIPTION_CHARS + 1) }).code, 'E_TOOL_DESC_TOO_LONG');
  assert.equal(validateRecord({ ...base, egress: { needs: true, hosts: [] } }).code, 'E_TOOL_EGRESS_HOST_INVALID');
  assert.equal(validateRecord({ ...base, egress: { needs: true, hosts: ['https://api.x.test'] } }).code, 'E_TOOL_EGRESS_HOST_INVALID');
  assert.equal(validateRecord({ ...base, args: { n: 'int' } }).code, 'E_TOOL_ARGS_INVALID');
  assert.deepEqual([...CAPABILITIES], ['files', 'shell', 'network', 'browser']);
});

test('manifest: an imported manifest may narrow, never widen', () => {
  const builtin = { id: 'github.repo', group: 'github', tier: 'browser', risk: 'read', description: 'd', args: {}, capabilities: ['network'], egress: { needs: true, hosts: ['api.github.com'] } };
  const narrowed = { ...builtin, risk: 'write', capabilities: [], egress: { needs: false, hosts: [] } };
  const ok = validateManifest({ records: [narrowed], builtins: [builtin] });
  assert.equal(ok.ok, true, 'raising risk and dropping the host is narrowing');
  assert.equal(ok.accepted.length, 1);

  const widenedHost = validateManifest({ records: [{ ...builtin, egress: { needs: true, hosts: ['api.github.com', 'evil.test'] } }], builtins: [builtin] });
  assert.equal(widenedHost.ok, false);
  assert.equal(widenedHost.refused[0].code, 'E_TOOL_EGRESS_WIDENED');

  const loweredRisk = validateManifest({ records: [{ ...builtin, risk: 'read' }], builtins: [{ ...builtin, risk: 'run' }] });
  assert.equal(loweredRisk.ok, false);
  assert.equal(loweredRisk.refused[0].code, 'E_TOOL_RISK_LOWERED');

  const widenedCaps = validateManifest({ records: [{ ...builtin, capabilities: ['network', 'shell'] }], builtins: [builtin] });
  assert.equal(widenedCaps.ok, false);
  assert.equal(widenedCaps.refused[0].code, 'E_TOOL_CAPABILITY_WIDENED');

  const duplicate = validateManifest({ records: [builtin, builtin], builtins: [builtin] });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.refused[0].code, 'E_TOOL_ID_DUPLICATE');

  const fresh = { ...builtin, id: 'community.new', tier: 'imported' };
  assert.equal(validateManifest({ records: [fresh], builtins: [builtin] }).ok, true, 'a tool the runtime does not have is a new tool, not a widening');
});

test('manifest: the derivation is mechanical, so a hand-written record cannot silently disagree with the tool', () => {
  const defs = loadRegistry();
  const sample = defs.find((d) => d.id === 'wiki.search');
  const record = recordFromDefinition(sample);
  assert.equal(record.id, 'wiki.search');
  assert.equal(record.group, 'knowledge');
  assert.equal(record.risk, 'read');
  assert.deepEqual(Object.keys(record.args), ['query']);
  assert.ok(record.egress.hosts.includes('en.wikipedia.org'));
  assert.equal(record.provenance, 'core/forge-tools.js registration');
});
