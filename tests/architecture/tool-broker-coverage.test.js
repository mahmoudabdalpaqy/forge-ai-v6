import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createForgeRuntime } from '../helpers/fixtures.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MODULES = ['core/forge-tools.js', 'tools/game-tools.js', 'tools/pc-tools.js', 'tools/web-tools.js'];
const BASELINE = path.join(ROOT, 'tests/architecture/tool-broker-baseline.txt');

/**
 * The detector: does this source ask the Policy Broker before it can run a tool? It looks for the guard the app exposes
 * (Forge.brain.permissions) - the one decision source P4 is meant to route every tool through.
 * @param {string} source
 */
const asksBroker = (source) => /Forge\.brain\.permissions|brain\.permissions\.(authorize|grant|check)/.test(source);

/**
 * @param {string[]} modules
 * @returns {{ module: string, asksBroker: boolean }[]}
 */
const scan = (modules) => modules.map((m) => ({ module: m, asksBroker: asksBroker(fs.readFileSync(path.join(ROOT, m), 'utf8')) }));

test('P4 adapter: the detector bites - it flags a tool path that asks the broker and one that bypasses it', () => {
  assert.equal(asksBroker('const ok = Forge.brain.permissions.authorize({ brainId, permission });'), true);
  assert.equal(asksBroker('if (!Forge.brain.permissions.check(brainId, "files.write")) return;'), true);
  assert.equal(asksBroker('function run(a){ return fetch(a.url); } // no guard here'), false);
  const bypass = "register({ id: 'x.write', tier: 'browser', risk: 'write', group: 'g', run: (a) => writeFile(a) });";
  assert.equal(asksBroker(bypass), false, 'a direct tool implementation with no guard is reported as a bypass');
});

test('P4 adapter: every registered tool id is enumerable, and the broker coverage matches the recorded baseline', () => {
  const rt = createForgeRuntime();
  try {
    const ids = JSON.parse(JSON.stringify(rt.run('Forge.tools.all().map(function (t) { return t.id; })')));
    assert.ok(Array.isArray(ids) && ids.length > 0, 'the app registers tools');
    const rows = scan(MODULES);
    assert.equal(rows.length, MODULES.length);
    const covered = rows.filter((r) => r.asksBroker).length;
    console.log(`tool-broker coverage: ${covered} of ${rows.length} tool modules ask the Policy Broker; ${ids.length} tools registered`);
    const current = rows.map((r) => `${r.module} ${r.asksBroker ? 'yes' : 'no'}`).join('\n');
    const baseline = fs.readFileSync(BASELINE, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).join('\n');
    assert.equal(current, baseline, 'tool entry points and their broker coverage must match tests/architecture/tool-broker-baseline.txt');
  } finally {
    rt.destroy();
  }
});
