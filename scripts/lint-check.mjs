// Real lint gate for the V5 pure-JS package. Two controls, each gated against
// a checked-in baseline; ANY new finding fails. Legacy findings are cataloged
// in docs/TEST_EVIDENCE/P0/ as documented debt, never hidden.
//  1) tsc allowJs+checkJs (scripts/lint-baseline.txt)
//  2) eslint, architecture-aware load-order config (scripts/eslint-baseline.txt)
// Finding keys are portable: path.relative + forward slashes (B1 fix), so the
// gate works on Windows and in any folder name.
import { execFileSync } from 'node:child_process';
import { NODE } from './cli.mjs';
import { readFileSync } from 'node:fs';
import { relKey, findingKey } from './lint-lib.mjs';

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
  if (fresh.length) { console.error(`NEW ${name} FINDINGS (fail):`); fresh.slice(0, 20).forEach(l => console.error('  ' + l)); fail = 1; }
}
gate('tsc', NODE, ['node_modules/typescript/bin/tsc', '--noEmit'], 'scripts/lint-baseline.txt',
  o => o.split('\n').filter(l => l.includes('error TS')).sort());
gate('eslint', NODE, ['node_modules/eslint/bin/eslint.js', '.', '--format', 'json'], 'scripts/eslint-baseline.txt', o => {
  try {
    const data = JSON.parse(o.slice(o.indexOf('[')));
    const lines = [];
    for (const f of data) for (const m of f.messages)
      lines.push(findingKey(relKey(f.filePath), m.line, m.column, m.ruleId, m.message));
    return lines.sort();
  } catch { return ['<eslint output unparseable>']; }
});
if (fail) process.exit(1);
console.log('lint PASS: no new findings beyond documented legacy baselines (tsc 93, eslint 6)');
