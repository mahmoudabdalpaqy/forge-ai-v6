// What turning the policy broker on would refuse, measured against the whole V5 tool registry in one run.
//
// The broker's own decision is the measurement, not a guess: `Forge.broker.decide(id, args)` is the exact call the guarded
// wrapper makes before it lets a tool run, so a refusal here is a refusal in the shipped page once `forge.broker.enforce` is
// on. Nothing is executed: no tool's own run is called, so nothing is written, fetched or run.
//
// Usage: node scripts/measure-broker-refusals.mjs [--json]
import { createForgeRuntime } from '../tests/helpers/fixtures.js';

const rt = createForgeRuntime({});
const raw = rt.run(`JSON.stringify((function () {
  var guard = Forge.brain && Forge.brain.permissions;
  var out = { hasGuard: !!(guard && typeof guard.authorize === 'function'), tools: [] };
  Forge.tools.list().forEach(function (t) {
    var d = Forge.broker.decide(t.id, {});
    out.tools.push({ id: t.id, risk: t.risk || null, allowed: d.allowed === true, code: d.code || null, reason: d.reason || null });
  });
  return out;
})())`);
rt.destroy();

const measured = JSON.parse(raw);
const byCode = {};
for (const t of measured.tools) {
  const key = t.allowed ? 'allowed' : (t.code || 'refused');
  byCode[key] = (byCode[key] || 0) + 1;
}
const summary = {
  tools: measured.tools.length,
  allowed: measured.tools.filter((t) => t.allowed).length,
  refused: measured.tools.filter((t) => !t.allowed).length,
  policyGuardPresent: measured.hasGuard,
  byCode,
  refusedNames: measured.tools.filter((t) => !t.allowed).map((t) => t.id + (t.code ? ' [' + t.code + ']' : '')),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ summary, tools: measured.tools }, null, 2));
} else {
  console.log('BROKER_PROBE tools=' + summary.tools + ' allowed=' + summary.allowed + ' refused=' + summary.refused + ' guard=' + summary.policyGuardPresent);
  console.log('BROKER_PROBE_CODES ' + JSON.stringify(summary.byCode));
  for (const t of measured.tools) {
    console.log((t.allowed ? 'ALLOW ' : 'REFUSE ') + t.id + ' risk=' + t.risk + (t.code ? ' ' + t.code : '') + (t.reason ? ' :: ' + t.reason : ''));
  }
}
