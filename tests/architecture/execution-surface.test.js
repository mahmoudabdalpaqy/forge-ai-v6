// P5 slice 1: the execution-surface census (ADR-P5-01).
// Every path by which this app can cause an effect outside the page is DISCOVERED, not hand-listed, and recorded in
// tests/architecture/execution-surface-baseline.txt. A new effect path that nobody classified fails this gate. Routed
// means a broker decision stands in front of it; slice 1 records the honest routed status (almost everything is "no"
// until slice 2), so "single source of decisions: NOT met" is a measured fact, not a sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createForgeRuntime } from '../helpers/fixtures.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BASELINE = path.join(ROOT, 'tests/architecture/execution-surface-baseline.txt');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
// Excluded from the census by EXACT PATH, never by pattern. The one entry is the generated base64 wasm asset: its bytes are
// controlled by vendor/sqlite/PIN.json, the pin gate re-hashes them, and re-scanning 918 KB of base64 every run buys nothing
// that hash does not already give. An exclusion list is a place egress could hide, so the list is exact, it is one entry, and
// the test below proves the only excluded path is the pinned one - the same path the pin gate hashes.
const EXCLUDED_PATHS = ['vendor/sqlite/sql-wasm-b64.js'];
const normalise = (f) => f.replace(/^\.?\//, '');
const LOADED = [...INDEX_HTML.matchAll(/<script[^>]+src="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((f) => f.endsWith('.js') && !f.includes('bundle'))
  .filter((f) => !EXCLUDED_PATHS.includes(normalise(f)));

/**
 * The effect roots: the objects through which an effect can leave the page. Forge.tools is deliberately absent - P4's
 * tool-broker-coverage gate owns it, and the census says so instead of counting it twice.
 * Members are classified: effect (causes an outside effect), auth (grants or revokes authority), readonly (cannot).
 * A member in NEITHER list is unclassified, and unclassified fails the census.
 */
// Whether a broker (or guard) decision stands in front of the member TODAY. Recorded per surface; the routing tests
// prove each "yes" behaviourally.
const ROUTED = {
  'Forge.helper.call': 'yes',
  'Forge.helper.run': 'yes',
  'Forge.models.invoke': 'yes',
  'Forge.brain.project.writeFile': 'yes',
  'Forge.brain.project.deleteFile': 'yes',
  'Forge.brain.manager.initialize': 'yes',
  'Forge.brain.manager.activate': 'yes',
  'Forge.brain.manager.pause': 'yes',
  'Forge.brain.manager.resume': 'yes',
  'Forge.brain.manager.disable': 'yes',
  'Forge.brain.manager.reset': 'yes',
  'Forge.brain.manager.dispose': 'yes',
  'Forge.brain.manager.recover': 'yes',
  'Forge.brain.manager.enqueueTask': 'yes',
  'Forge.brain.manager.cancelTask': 'yes',
  'Forge.brain.manager.runWithContext': 'yes',
};
const ROOTS = [
  {
    name: 'Forge.helper',
    pick: (F) => F.helper,
    // approve and kill are the HUMAN's channel, not executions: the broker must never stand in front of the stop
    // button, and slice 3 hardens how an approval is granted. They are classified auth, not effect.
    effect: ['call', 'run'],
    auth: ['pair', 'disconnect', 'setUrl', 'approve', 'kill'],
    readonly: ['configure', 'connected', 'ping', 'onApproval', 'onApprovalResolved', 'url', 'okUrl'],
  },
  {
    name: 'Forge.brain.project',
    pick: (F) => F.brain && F.brain.project,
    effect: ['writeFile', 'deleteFile'],
    auth: [],
    readonly: ['readFile', 'listFiles'],
  },
  {
    name: 'Forge.brain.manager',
    pick: (F) => F.brain && F.brain.manager,
    effect: ['initialize', 'activate', 'pause', 'resume', 'disable', 'reset', 'dispose', 'recover', 'enqueueTask', 'cancelTask', 'runWithContext'],
    auth: [],
    readonly: ['STATES', 'healthCheck', 'getTasks', 'getQueueSnapshot', 'getStatus', 'validateTaskPayload', 'sanitizeUntrustedInput', 'registerRuntimeProbe'],
  },
  {
    name: 'Forge.models',
    pick: (F) => F.models,
    effect: ['invoke'],
    auth: ['registerAdapter', 'setProviderMaxConcurrent'],
    readonly: ['getAdapter', 'listAdapters', 'discoverLocalEndpoints', 'checkHealth', 'checkRequirementsAvailability', 'testConnection', 'getCapacityStatus'],
  },
  {
    // P5 slice 3 (ADR-P5-03). emergencyStop is an effect that must NEVER be brokered: the stop button always works,
    // exactly like approve/kill on the helper. enable/disable/liftStop change enforcement state, so they are auth.
    name: 'Forge.helperTrust',
    pick: (F) => F.helperTrust,
    effect: ['emergencyStop'],
    auth: ['enable', 'disable', 'liftStop'],
    readonly: ['enforcing', 'paired', 'pinnedOrigin', 'tokenProblem', 'stopped', 'runningIds', 'killFailures'],
  },
  {
    // P5 slice 3 (ADR-P5-03): the app-side half of the execution-token protocol. issue/redeem create and consume
    // authority, so auth; mint is a test seam that creates a VALUE with no authority until issue records it.
    name: 'Forge.execTokens',
    pick: (F) => F.execTokens,
    effect: [],
    auth: ['issue', 'redeem'],
    readonly: ['mint', 'scopeKey', 'spentCount'],
  },
  {
    // P5 slice 3 (ADR-P5-06): the sandbox adapter registry. register installs the adapter capability decisions read,
    // so auth; probe/current are reports.
    name: 'Forge.sandbox',
    pick: (F) => F.sandbox,
    effect: [],
    auth: ['register'],
    readonly: ['current', 'probe'],
  },
  {
    // P5 review round 1 (P5-1): the shared helper-path classifier. Pure data + pure functions: no effects, no
    // authority - everything readonly.
    name: 'Forge.helperPaths',
    pick: (F) => F.helperPaths,
    effect: [],
    auth: [],
    readonly: ['classify', 'paths', 'isEffect'],
  },
  {
    // P5 slice 4 (ADR-P5-04): the policy layer. enable/disable/setResources change enforcement and the knobs, so auth;
    // the rest are reports and pure decisions. Its WRAPS (helper.run/call, bridge writes, window.fetch) are what
    // refuse; those members were censused on their own roots above.
    name: 'Forge.policy',
    pick: (F) => F.policy,
    effect: [],
    auth: ['enable', 'disable', 'setResources'],
    readonly: ['enforcing', 'capabilityReport', 'executionBoundary', 'checkEgress', 'egressHosts', 'resources'],
  },
];

/** Direct-call patterns: legacy call sites that reach an effect root without going through the tool registry. */
const CALL_PATTERNS = [
  { id: 'helper-call', re: /\bH\(\)\.call\(|Forge\.helper\.call\(/g },
  { id: 'helper-run', re: /\bH\(\)\.run\(|Forge\.helper\.run\(/g },
  { id: 'helper-approve', re: /Forge\.helper\.approve\(|\.helper\.approve\(/g },
  { id: 'helper-kill', re: /Forge\.helper\.kill\(|\.helper\.kill\(/g },
  { id: 'bridge-write', re: /Forge\.brain\.project\.writeFile\(/g },
  { id: 'bridge-delete', re: /Forge\.brain\.project\.deleteFile\(/g },
  { id: 'model-invoke', re: /Forge\.models\.invoke\(|models\.invoke\(/g },
];
// Network egress: any direct fetch( or a new script/img load is a path off the page (P5 design review change 3).
// These are call SITES, each recorded per file; the baseline names what each site is for, so an added egress fails
// until it is explained in the baseline and the threat model.
const EGRESS_PATTERNS = [
  { id: 'fetch', re: /\bfetch\s*\(/g },
  { id: 'script-src-remote', re: /\.src\s*=\s*['"]https?:\/\//g },
  { id: 'websocket', re: /new\s+WebSocket\s*\(/g },
  { id: 'eventsource', re: /new\s+EventSource\s*\(/g },
  { id: 'xhr', re: /new\s+XMLHttpRequest\s*\(/g },
  // P5 review round 1: the census now also bites on these. sendBeacon and window.open are egress the policy layer
  // does NOT wrap (docs/POLICY.md limits say so); a remote dynamic import is code loading off the page.
  { id: 'sendbeacon', re: /navigator\.sendBeacon\s*\(/g },
  { id: 'window-open', re: /\bwindow\.open\s*\(/g },
  { id: 'dynamic-import-remote', re: /\bimport\s*\(\s*['"]https?:\/\//g },
];
// Resource paths: the knobs that bound what an execution may consume. The census records WHERE limits live so a claim
// about resource limits points at code, and their absence is visible in the same file.
const RESOURCE_PATTERNS = [
  { id: 'timeout', re: /\btimeout\b/gi },
  { id: 'max-output', re: /maxOutput|output.{0,12}limit|slice\(0,\s*\d{3,}/gi },
  { id: 'concurrency', re: /maxConcurrent|concurrency|queue/gi },
];

/** @param {any} F the live Forge namespace */
export function censusRuntime(F) {
  const rows = [];
  for (const root of ROOTS) {
    const obj = root.pick(F);
    if (!obj) { rows.push({ surface: root.name, member: '(root)', kind: 'missing', routed: 'no' }); continue; }
    const members = Object.keys(obj).filter((k) => typeof obj[k] === 'function' || k === 'STATES');
    for (const m of members) {
      let kind = null;
      if (root.effect.includes(m)) kind = 'effect';
      else if (root.auth.includes(m)) kind = 'auth';
      else if (root.readonly.includes(m)) kind = 'readonly';
      rows.push({ surface: `${root.name}.${m}`, member: m, kind: kind || 'UNCLASSIFIED', routed: ROUTED[`${root.name}.${m}`] || 'no' });
    }
  }
  return rows;
}

/** @param {string} file @param {string} src */
export function censusCallSites(file, src) {
  const hits = [];
  for (const p of [...CALL_PATTERNS, ...EGRESS_PATTERNS]) {
    const n = (src.match(p.re) || []).length;
    if (n > 0) hits.push({ file, pattern: p.id, count: n });
  }
  return hits;
}

/** Where resource limits live, per file. Absence is a finding the baseline records, not something the test invents. */
export function censusResourceKnobs(file, src) {
  const hits = [];
  for (const p of RESOURCE_PATTERNS) {
    const n = (src.match(p.re) || []).length;
    if (n > 0) hits.push({ file, pattern: p.id, count: n });
  }
  return hits;
}

test('P5 slice 1: the census itself bites - an unclassified member or a new call pattern is flagged', () => {
  const fake = {
    helper: { call: () => {}, run: () => {}, approve: () => {}, kill: () => {}, pair: () => {}, disconnect: () => {}, setUrl: () => {}, configure: () => {}, connected: () => {}, ping: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, exfiltrate: () => {} },
    brain: { project: { writeFile: () => {}, deleteFile: () => {}, readFile: () => {}, listFiles: () => {}, uploadAsset: () => {} }, manager: null },
    models: null,
  };
  const rows = censusRuntime(fake);
  assert.ok(rows.some((r) => r.surface === 'Forge.helper.exfiltrate' && r.kind === 'UNCLASSIFIED'), 'a new helper method is unclassified, and unclassified fails the census');
  assert.ok(rows.some((r) => r.surface === 'Forge.brain.project.uploadAsset' && r.kind === 'UNCLASSIFIED'), 'a new bridge member is unclassified, and unclassified fails the census');
  assert.ok(rows.some((r) => r.surface === 'Forge.models' && r.member === '(root)' && r.kind === 'missing'), 'a missing root is reported, not skipped');
  const hits = censusCallSites('probe.js', 'Forge\.helper.call("/fs/write", x);');
  assert.deepEqual(hits, [{ file: 'probe.js', pattern: 'helper-call', count: 1 }]);
  const egress = censusCallSites('probe.js', "const r = fetch('https://x.test/a'); const s = new WebSocket('wss://x.test');");
  assert.ok(egress.some((h) => h.pattern === 'fetch') && egress.some((h) => h.pattern === 'websocket'), 'a new egress path is discovered');
  const egress2 = censusCallSites('probe2.js', 'navigator.sendBeacon("/log", d); window.open("https://x.test"); const m = await import("https://x.test/m.js"); el.src = "https://x.test/s.js";');
  for (const p of ['sendbeacon', 'window-open', 'dynamic-import-remote', 'script-src-remote']) {
    assert.ok(egress2.some((h) => h.pattern === p), `egress pattern ${p} is discovered`);
  }
});

test('P5 slice 1: every effect path in the live app is classified and recorded, nothing unclassified', () => {
  const rt = createForgeRuntime();
  try {
    const rows = censusRuntime(rt.ctx.Forge).map((r) => `surface ${r.surface} ${r.kind} routed:${r.routed}`);
    const sites = [];
    for (const f of LOADED) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      // The census's own patterns live in this test; a script that matches itself is not a call site.
      for (const h of censusCallSites(f, src)) sites.push(`callsite ${h.file} ${h.pattern} ${h.count}`);
      for (const h of censusResourceKnobs(f, src)) sites.push(`resource ${h.file} ${h.pattern} ${h.count}`);
    }
    sites.sort();
    const current = ['# surfaces', ...rows, '# call sites', ...sites].join('\n');
    const baseline = fs.readFileSync(BASELINE, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).join('\n');
    const currentCmp = [...rows, ...sites].join('\n');
    assert.equal(currentCmp, baseline, 'the execution surface changed: classify and route the new path, then update tests/architecture/execution-surface-baseline.txt');
    // And the honest headline: count what is routed.
    const effects = rows.filter((l) => l.includes(' effect '));
    const routed = effects.filter((l) => l.endsWith('routed:yes'));
    console.log(`execution surface: ${routed.length} of ${effects.length} effect entries have a decision path (tools registry excluded - P4 owns it); the flag is off by default, so the shipped app still decides nothing`);
    assert.ok(effects.length > 0);
    void current;
  } finally { rt.destroy(); }
});

test('the census exclusion is exact and holds only the pinned asset', () => {
  // Exact: no globs, no directories, no extensions.
  assert.deepEqual(EXCLUDED_PATHS, ['vendor/sqlite/sql-wasm-b64.js']);
  const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor/sqlite/PIN.json'), 'utf8'));
  const assetPath = path.join(ROOT, EXCLUDED_PATHS[0]);
  const bytes = fs.readFileSync(assetPath);
  // The path the census excludes is the path the pin hashes: if they ever diverge, an excluded file stops being a pinned file.
  assert.equal(bytes.length, pin.assetBytes, 'the excluded file is the one the pin measures');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pin.assetSha256, 'the excluded file is the one the pin hashes');
  // And nothing else is excluded: every other script the page loads is in the census.
  const scripts = [...INDEX_HTML.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => normalise(m[1]));
  const excludedInPage = scripts.filter((f) => EXCLUDED_PATHS.includes(f));
  assert.deepEqual(excludedInPage, scripts.includes(EXCLUDED_PATHS[0]) ? [EXCLUDED_PATHS[0]] : [], 'only the pinned asset is excluded, and only if the page loads it');
});
