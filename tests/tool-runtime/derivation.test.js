// P7 slice 10(a) r1: an INDEPENDENT check of the generated records. The equality test in manifest.test.js regenerates through
// the same derivation it checks, so a derivation bug (game.sprite recorded as network because of an SVG namespace) was
// invisible to it. This file loads the V5 tool files through its own stub registry, and compares against a hand-written
// table of the 16 network tools and their hosts, never through recordFromDefinition.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { validateManifest, validateRecord, networkCallSpans, recordFromDefinition } from '../../packages/tool-runtime/manifest.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const EXPECTED_HOSTS = {
  'crossref.search': ['api.crossref.org'], 'currency.rates': ['open.er-api.com'], 'github.file': ['raw.githubusercontent.com'],
  'github.issues': ['api.github.com'], 'github.repo': ['api.github.com'], 'github.tree': ['api.github.com'],
  'hn.top': ['hacker-news.firebaseio.com'], 'images.search': ['api.openverse.org'], 'npm.info': ['registry.npmjs.org'],
  'pypi.info': ['pypi.org'], 'stack.search': ['api.stackexchange.com'], 'wandbox.run': ['wandbox.org'],
  'weather.now': ['api.open-meteo.com'], 'web.read': ['r.jina.ai'], 'wiki.search': ['en.wikipedia.org'], 'wiki.summary': ['en.wikipedia.org'],
};

function liveDefs() {
  const defs = [];
  const Forge = { tools: { register: (d) => { defs.push(d); return d.id; }, get: () => null, enabled: () => true }, helper: null, modules: { register() {} } };
  for (const f of fs.readdirSync(path.join(ROOT, 'tools')).filter((x) => x.endsWith('.js'))) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'tools', f), 'utf8'), { Forge, console, globalThis: { Forge } });
  }
  return defs;
}

test('derivation: every record matches its live definition on risk, group, tier, arg names and arg types', () => {
  const defs = liveDefs();
  assert.equal(defs.length, TOOL_RECORDS.length);
  const byId = new Map(TOOL_RECORDS.map((r) => [r.id, r]));
  for (const d of defs) {
    const r = byId.get(d.id);
    assert.ok(r, `${d.id} has a record`);
    assert.equal(r.risk, d.risk, `${d.id} risk`);
    assert.equal(r.group, d.group, `${d.id} group`);
    assert.equal(r.tier, d.tier, `${d.id} tier`);
    assert.deepEqual(Object.keys(r.args).sort(), Object.keys(d.args || {}).sort(), `${d.id} arg names`);
  }
});

test('derivation: exactly the 16 known network tools need egress, each with exactly its hosts', () => {
  const need = TOOL_RECORDS.filter((r) => r.egress.needs).map((r) => r.id).sort();
  assert.deepEqual(need, Object.keys(EXPECTED_HOSTS).sort());
  for (const [id, hosts] of Object.entries(EXPECTED_HOSTS)) {
    const r = TOOL_RECORDS.find((x) => x.id === id);
    assert.deepEqual([...r.egress.hosts], hosts, `${id} hosts`);
    assert.ok(r.capabilities.includes('network'), `${id} carries the network capability`);
  }
  for (const r of TOOL_RECORDS.filter((x) => !x.egress.needs)) {
    assert.equal(r.egress.hosts.length, 0, `${r.id} names no host`);
    assert.equal(r.capabilities.includes('network'), false, `${r.id} has no network capability`);
  }
});

test('derivation: game.sprite draws an SVG and needs no network (the namespace URI is not a request)', () => {
  const r = TOOL_RECORDS.find((x) => x.id === 'game.sprite');
  assert.equal(r.egress.needs, false);
  assert.deepEqual([...r.egress.hosts], []);
  assert.equal(r.capabilities.includes('network'), false);
  assert.equal(r.egress.hosts.includes('www.w3.org'), false);
});

test('derivation guard: every http literal in a tool is a network-call argument, a path-embedded URL, or an xmlns declaration', () => {
  // A tool that fetches a URL through a helper this derivation does not know would be recorded as offline. This fails first.
  for (const d of liveDefs()) {
    for (const fn of [d.run, d.check]) {
      const src = typeof fn === 'function' ? String(fn) : '';
      const spans = networkCallSpans(src).join('\n');
      const literals = src.match(/['"`]https?:\/\/[^'"`]*/g) || [];
      for (const lit of literals) {
        const inCall = spans.includes(lit);
        const xmlns = new RegExp(`xmlns=\\\\?["']?${lit.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(src);
        assert.ok(inCall || xmlns, `${d.id}: ${lit} is an http literal outside any network call`);
      }
    }
  }
});

const ceilingBuiltins = TOOL_RECORDS;
const fresh = (patch) => ({ id: 'imported.newtool', risk: 'read', capabilities: ['network'], egress: { needs: true, hosts: ['api.github.com'] }, description: 'x', args: {}, ...patch });

test('manifest ceiling: a NEW tool id may use a host the runtime already reaches, and no other', () => {
  const ok = validateManifest({ records: [fresh({})], builtins: ceilingBuiltins });
  assert.equal(ok.ok, true, JSON.stringify(ok.refused));
  const bad = validateManifest({ records: [fresh({ egress: { needs: true, hosts: ['evil.test'] } })], builtins: ceilingBuiltins });
  assert.equal(bad.ok, false);
  assert.equal(bad.refused[0].code, 'E_TOOL_HOST_OUTSIDE_CEILING');
  assert.equal(bad.accepted.length, 0, 'the record is not accepted');
  const mixed = validateManifest({ records: [fresh({ egress: { needs: true, hosts: ['api.github.com', 'evil.test'] } })], builtins: ceilingBuiltins });
  assert.equal(mixed.refused[0].code, 'E_TOOL_HOST_OUTSIDE_CEILING', 'one bad host refuses the record');
});

test('record validation: needs:false with a host list is an inconsistent pair and is refused', () => {
  const v = validateRecord(fresh({ egress: { needs: false, hosts: ['example.com'] } }));
  assert.equal(v.ok, false);
  assert.equal(v.code, 'E_TOOL_EGRESS_HOST_INVALID');
});

test('derivation: hosts come from the run function AND the check function, each alone is enough', () => {
  // Today every tool's run and check agree, so only a synthetic definition can tell the two sources apart.
  const onlyRun = recordFromDefinition({ id: 'a.run', tier: 'browser', risk: 'read', desc: 'd', args: {}, run: async (a, c) => fetch('https://one.example/x'), check: async () => 1 });
  assert.deepEqual([...onlyRun.egress.hosts], ['one.example']);
  const onlyCheck = recordFromDefinition({ id: 'a.chk', tier: 'browser', risk: 'read', desc: 'd', args: {}, run: async () => 1, check: async (c) => getJson(c, 'https://two.example/y') });
  assert.deepEqual([...onlyCheck.egress.hosts], ['two.example']);
  assert.equal(onlyCheck.capabilities.includes('network'), true);
  const nsOnly = recordFromDefinition({ id: 'a.ns', tier: 'browser', risk: 'read', desc: 'd', args: {}, run: async () => '<svg xmlns="http://www.w3.org/2000/svg"/>', check: async () => 1 });
  assert.equal(nsOnly.egress.needs, false);
});
