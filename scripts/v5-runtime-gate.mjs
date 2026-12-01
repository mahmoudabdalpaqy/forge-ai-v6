// P6 slice 7 (ADR-P6-07): the built-runtime half of the V5 regression gate. Run it AFTER `npm run build`.
// It fails when a V5 script the manifest lists is missing from dist, or a mapped global is declared nowhere in the
// built runtime. The manifest half (entries, markers, baseline, minimum set) runs inside npm test; this half needs the
// built tree, so it is its own step and refuses to run without one instead of passing quietly.
import fs from 'node:fs';
import path from 'node:path';
import { checkRuntime, describe } from '../packages/quality/v5-manifest.js';
import { loadRepo } from './v5-manifest-repo.mjs';

const root = process.cwd();
const dist = path.join(root, 'dist');
if (!fs.existsSync(dist)) {
  console.error('v5 runtime gate: FAIL - no built runtime (dist is absent). Run npm run build first.');
  process.exit(1);
}
const walk = (abs, rel, out = []) => {
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(abs, e.name), r, out);
    else out.push(r);
  }
  return out;
};
const present = new Set(walk(dist, ''));
const sources = [...present].filter((f) => f.endsWith('.js')).map((f) => ({ file: f, text: fs.readFileSync(path.join(dist, f), 'utf8') }));
const repo = loadRepo(root);
const { problems } = checkRuntime({ manifest: repo.manifest, present, sources });
const scripts = repo.manifest.scripts.length;
const globals = repo.manifest.globals.filter((g) => !g.unmapped).length;
if (problems.length) {
  console.error(`v5 runtime gate: FAIL - ${problems.length} problem(s) in the built runtime`);
  for (const line of describe(problems).slice(0, 20)) console.error('  ' + line);
  process.exit(1);
}
console.log(`v5 runtime gate: PASS - ${scripts} V5 scripts present in dist, ${globals} mapped globals declared in the built runtime (${sources.length} dist scripts read)`);
