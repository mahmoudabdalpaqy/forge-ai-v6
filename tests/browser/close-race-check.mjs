// Runs the reviewer's close probe (p26-close.playwright.mjs) and FAILS unless every write during close() was refused with 'closed', no
// accepted write was lost, and a flush that fails at close made close() throw. Exit 1 otherwise.
import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, ['tests/browser/p26-close.playwright.mjs'], { encoding: 'utf8', timeout: 100000 });
const out = r.stdout + r.stderr; const bad = [];
const s1 = /S1 calls: (\{.*\})/.exec(out); const s1r = /S1 rows after reload: (\[.*?\])/.exec(out); const s4 = /S4 failed flush at close: (\{.*\})/.exec(out);
if (!s1 || !s4 || !s1r) bad.push('probe output missing');
else {
  const c = JSON.parse(s1[1]);
  for (const k of ['b', 'c', 'd', 'e']) if (c[k] !== 'threw closed') bad.push(`S1 ${k}: ${c[k]}`);
  if (JSON.stringify(JSON.parse(s1r[1])) !== '["a"]') bad.push('S1 rows: ' + s1r[1]);
  const f = JSON.parse(s4[1]);
  if (!String(f.closeRes).startsWith('threw')) bad.push('S4 close did not throw: ' + f.closeRes);
  if (f.flushFailure !== 'storage-too-small') bad.push('S4 flushFailure: ' + f.flushFailure);
}
for (const b of bad) console.log('FAIL: ' + b);
console.log(bad.length ? 'CLOSE_RACE: RED' : 'CLOSE_RACE: PASS');
process.exit(bad.length ? 1 : 0);
