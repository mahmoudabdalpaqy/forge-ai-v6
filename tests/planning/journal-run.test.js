import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPlan } from '../../packages/planning/dag.js';
import { createJournal, canonical } from '../../packages/planning/journal.js';
import { openRun } from '../../packages/planning/run.js';

const sha = (t) => createHash('sha256').update(t).digest('hex');
const T = (id, deps = [], extra = {}) => ({ id, deps, ...extra });
const mem = (lines = []) => ({ lines, append(l) { this.lines.push(l); }, readAll() { return [...this.lines]; } });

test('journal: appends chain, verifies, and canonical json ignores key order', () => {
  const st = mem();
  const j = createJournal({ storage: st, hash: sha });
  j.append('a', { x: 1, y: [1, 2] }); j.append('b', null); j.append('c', { z: 'ü' });
  const v = j.verify();
  assert.equal(v.ok, true); assert.equal(v.count, 3);
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }));
  assert.equal(createJournal({ storage: st, hash: sha }).append('d', 1).seq, 4, 'reopening continues the chain');
});

test('journal tamper detection: flipped byte, removed middle line, reordered lines, edited hash-consistent record', () => {
  const build = () => { const st = mem(); const j = createJournal({ storage: st, hash: sha }); for (let i = 0; i < 5; i += 1) j.append('e', { i }); return st.lines; };
  const open = (lines) => { try { createJournal({ storage: mem(lines), hash: sha }); return null; } catch (e) { return e; } };
  const flip = build(); flip[2] = flip[2].replace('"i":2', '"i":9');
  assert.match(open(flip).message, /seq 3/);
  const gap = build(); gap.splice(2, 1);
  assert.match(open(gap).message, /seq 3.*gap/);
  const swap = build(); [swap[1], swap[2]] = [swap[2], swap[1]];
  assert.ok(open(swap));
  const forged = build(); const r = JSON.parse(forged[2]); r.data = { i: 99 }; forged[2] = JSON.stringify(r);
  assert.match(open(forged).message, /hash mismatch/);
});

test('journal: a torn last line (crash mid-write) is tolerated; the prefix is trusted', () => {
  const st = mem(); const j = createJournal({ storage: st, hash: sha }); j.append('a', 1); j.append('b', 2);
  st.lines.push(st.lines[1].slice(0, 20));
  const v = createJournal({ storage: st, hash: sha }).verify();
  assert.equal(v.ok, true); assert.equal(v.tornTail, true); assert.equal(v.count, 2);
});

const plan3 = () => createPlan([T('a', [], { writes: ['out/a.txt'] }), T('b', ['a'], { reads: ['out/a.txt'], writes: ['out/b.txt'] }), T('c', ['b'], { writes: ['out/c.txt'] })]);
const disk = (files) => ({ files, hashOf: (p) => (p in files ? sha(files[p]) : null) });

test('crash/resume at EVERY journal prefix: consistent state, finished work not re-run, run completes', () => {
  const plan = plan3();
  // golden full run
  const gst = mem(); const gd = disk({});
  const g = openRun({ plan, storage: gst, hash: sha, hashOf: gd.hashOf });
  const exec = (r, d, onlyOne) => {
    const ran = [];
    for (let guard = 0; guard < 20 && !r.isFinished(); guard += 1) {
      for (const id of r.next()) { d.files[`out/${id}.txt`] = `data-${id}`; r.complete(id, { [`out/${id}.txt`]: sha(`data-${id}`) }); ran.push(id); if (onlyOne) return ran; }
    }
    return ran;
  };
  exec(g, gd, false);
  assert.equal(g.isFinished(), true);
  const total = gst.lines.length;
  for (let cut = 1; cut <= total; cut += 1) {
    const st = mem(gst.lines.slice(0, cut));
    const d = disk({ ...gd.files }); // files of tasks that had finished by the cut exist; extra files are harmless
    const r = openRun({ plan, storage: st, hash: sha, hashOf: d.hashOf });
    const repaired = r.resume();
    const doneBefore = Object.entries(r.snapshot().tasks).filter(([, t]) => t.status === 'done').map(([id]) => id);
    const ran = exec(r, d, false);
    assert.equal(r.isFinished(), true, `cut ${cut}: run must finish`);
    for (const id of doneBefore) assert.ok(!ran.includes(id), `cut ${cut}: finished task ${id} was re-run`);
    assert.ok(repaired.interrupted.every((id) => !doneBefore.includes(id)));
    assert.equal(createJournal({ storage: st, hash: sha }).verify().ok, true, `cut ${cut}: journal still verifies`);
  }
});

test('resume: a done task whose output file changed or vanished goes stale with its dependants', () => {
  const plan = plan3(); const st = mem(); const d = disk({});
  const r = openRun({ plan, storage: st, hash: sha, hashOf: d.hashOf });
  for (let g = 0; g < 10 && !r.isFinished(); g += 1) for (const id of r.next()) { d.files[`out/${id}.txt`] = `v1-${id}`; r.complete(id, { [`out/${id}.txt`]: sha(`v1-${id}`) }); }
  d.files['out/b.txt'] = 'someone edited this';
  delete d.files['out/c.txt'];
  const r2 = openRun({ plan, storage: st, hash: sha, hashOf: d.hashOf });
  assert.equal(r2.resumed, true);
  const rep = r2.resume();
  assert.deepEqual(rep.stale, ['b'], 'c was already re-queued as a dependant of b');
  assert.equal(r2.status('a'), 'done');
  assert.equal(r2.status('b'), 'pending'); assert.equal(r2.status('c'), 'pending');
});

test('input hash change between attempts pauses the task as a conflict (no silent run on different input)', () => {
  const plan = createPlan([T('a'), T('b', ['a'], { reads: ['src/in.txt'], retryLimit: 1 })]);
  const st = mem(); const d = disk({ 'src/in.txt': 'v1' });
  const r = openRun({ plan, storage: st, hash: sha, hashOf: d.hashOf });
  r.next(); r.complete('a');
  assert.deepEqual(r.next(), ['b']);
  r.fail('b', 'flaky');
  d.files['src/in.txt'] = 'v2';
  assert.deepEqual(r.next(), [], 'retry must not start on changed input');
  assert.equal(r.status('b'), 'conflict');
  assert.equal(r.snapshot().tasks.b.attempts, 1, 'conflict does not spend retry budget');
  r.resolveConflict('b');
  assert.deepEqual(r.next(), ['b'], 'after resolution the new input is accepted');
  // and the conflict + resolution survive a restart
  const r2 = openRun({ plan, storage: st, hash: sha, hashOf: d.hashOf });
  assert.equal(r2.status('b'), 'running');
});

test('a journal from a different plan is refused', () => {
  const st = mem(); openRun({ plan: plan3(), storage: st, hash: sha, hashOf: () => null });
  assert.throws(() => openRun({ plan: createPlan([T('zzz')]), storage: st, hash: sha, hashOf: () => null }), (e) => e.code === 'E_CONFLICT');
});

test('cancel is journaled and survives restart: nothing new starts after resume', () => {
  const plan = plan3(); const st = mem();
  const r = openRun({ plan, storage: st, hash: sha, hashOf: () => null });
  r.cancel();
  const r2 = openRun({ plan, storage: st, hash: sha, hashOf: () => null });
  assert.deepEqual(r2.next(), []);
  assert.equal(r2.snapshot().cancelled, true);
});
