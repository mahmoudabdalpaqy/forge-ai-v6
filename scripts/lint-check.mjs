// Real lint gate for the V5 pure-JS package. Two controls, each gated against
// a checked-in baseline; ANY new finding fails. Legacy findings are cataloged
// in docs/TEST_EVIDENCE/P0/ as documented debt, never hidden.
//  1) tsc allowJs+checkJs (scripts/lint-baseline.txt)      — 218 legacy
//  2) eslint flat config, evidence-derived globals          — 222 legacy
//     (scripts/eslint-baseline.txt)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
let fail = 0;
function gate(name, cmd, args, baselinePath, parse) {
  let out = '';
  try { out = execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe' }); }
  catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
  const current = parse(out);
  const baseline = new Set(readFileSync(baselinePath, 'utf8').split('\n').filter(Boolean));
  const curSet = new Set(current);
  const fresh = current.filter(l => !baseline.has(l));
  const fixed = [...baseline].filter(l => !curSet.has(l));
  console.log(`[${name}] findings: ${current.length} total, ${baseline.size} baselined, ${fresh.length} new, ${fixed.length} fixed`);
  if (fresh.length) { console.error(`NEW ${name} FINDINGS (fail):`); fresh.slice(0,20).forEach(l => console.error('  ' + l)); fail = 1; }
}
gate('tsc', 'npx', ['tsc', '--noEmit'], 'scripts/lint-baseline.txt',
  o => o.split('\n').filter(l => l.includes('error TS')).sort());
gate('eslint', 'npx', ['eslint', '.', '--format', 'json'], 'scripts/eslint-baseline.txt', o => {
  try {
    const data = JSON.parse(o.slice(o.indexOf('[')));
    const lines = [];
    for (const f of data) for (const m of f.messages) lines.push(`${f.filePath.replace(/^.*forge-ai\//,'')}:${m.line}:${m.column}: ${m.ruleId}: ${m.message.split('\n')[0]}`);
    return lines.sort();
  } catch { return ['<eslint output unparseable>']; }
});
if (fail) process.exit(1);
console.log('lint PASS: no new findings beyond documented legacy baselines (tsc 218, eslint 222 cataloged)');
