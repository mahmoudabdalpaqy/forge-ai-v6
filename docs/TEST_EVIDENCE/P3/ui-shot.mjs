// docs/TEST_EVIDENCE/P3/ui-shot.mjs
// Reproduces the P3 UI screenshots from the REAL built app: it copies dist/index.html, appends one driver script that
// clicks the app's own Plan tab and drives the panel's controller through the real bundle, then screenshots the result
// with headless Chrome. Nothing here is mocked: dist/ is the output of `npm run build`, and the bundles are the ones
// index.html loads. Requires google-chrome (or CHROME=/path/to/chrome) and a prior `npm run build`.
//
//   node docs/TEST_EVIDENCE/P3/ui-shot.mjs [outdir]
//
// The driver never edits app files; the copy lives at dist/shot-plan.html and is regenerated on every run.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs/TEST_EVIDENCE/P3'));
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';

const DRIVER = `
<script>
(function(){
  function drive(){
    var hx = document.querySelector('#howx'); if (hx) hx.click();
    var nav = document.querySelector('#nav button[data-t="plan"]');
    if (nav) nav.click();
    var P = window.Forge && Forge.v6Planning;
    if (!P) { document.title = 'NO PANEL: ' + (window.Forge && Forge.v6PlanningError); return; }
    var c = P.controller;
    var mode = (location.search.match(/state=([a-z]+)/) || [])[1] || 'spec';
    c.setTitle('Forge V6 planning console');
    c.addRequirement({ id: 'r1', text: 'Plan work as a task DAG with literal write scopes', priority: 'must' });
    c.addRequirement({ id: 'r2', text: 'Record every run in a hash-chained journal that survives a crash', priority: 'must' });
    c.addRequirement({ id: 'r3', text: 'Resume an interrupted run without re-running finished tasks', priority: 'should' });
    c.addAssumption({ id: 'a1', text: 'The app runs from file:// with no network', requirementIds: ['r1'] });
    c.addAssumption({ id: 'a2', text: 'Storage is localStorage when it is usable' });
    c.askClarification({ id: 'c1', question: 'Should a cancelled run be resumable?' });
    if (mode !== 'spec') {
      c.resolveAssumption('a1', 'confirmed');
      c.answerClarification('c1', 'No: a cancelled run stays terminal');
      c.commitSpecVersion();
      c.addTask({ id: 't1', title: 'spec model', writes: ['src/spec.js'] });
      c.addTask({ id: 't2', title: 'dag + scopes', deps: ['t1'], writes: ['src/dag.js'] });
      c.addTask({ id: 't3', title: 'journal', deps: ['t1'], writes: ['src/journal.js'] });
      c.addTask({ id: 't4', title: 'scheduler', deps: ['t2', 't3'], writes: ['src/scheduler.js'] });
      c.buildPlan();
      c.startRun();
      c.step();
      c.complete('t1');
      c.step();
    }
    P.panel.refresh();
  }
  window.addEventListener('load', function(){ setTimeout(drive, 400); });
})();
</script>
</body>`;

const indexPath = path.join(ROOT, 'dist/index.html');
if (!fs.existsSync(indexPath)) {
  console.error('ui-shot: dist/index.html missing - run `npm run build` first');
  process.exit(1);
}
const html = fs.readFileSync(indexPath, 'utf8').replace('</body>', DRIVER, 1);
const page = path.join(ROOT, 'dist/shot-plan.html');
fs.writeFileSync(page, html);

fs.mkdirSync(OUT, { recursive: true });
// Desktop and a narrow phone width: the panel is the only thing that changes, the app chrome is V5's own.
const SHOTS = [
  { name: 'spec', state: 'spec', width: 1180, height: 1500 },
  { name: 'run', state: 'run', width: 1180, height: 1500 },
  { name: 'run-narrow', state: 'run', width: 420, height: 1000 },
];
for (const shot of SHOTS) {
  const png = path.join(OUT, `p3-ui-plan-${shot.name}.png`);
  const profile = path.join('/tmp', `forge-shot-${shot.name}-${process.pid}`);
  execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--allow-file-access-from-files',
    '--force-device-scale-factor=1', `--window-size=${shot.width},${shot.height}`, '--virtual-time-budget=6000',
    `--user-data-dir=${profile}`, `--screenshot=${png}`, `file://${page}?state=${shot.state}`,
  ], { stdio: 'ignore' });
  console.log(`ui-shot: wrote ${path.relative(ROOT, png)} (${shot.width}x${shot.height})`);
}
