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

test('journal: a torn last line (crash mid-write) is repaired on open; the prefix is trusted', () => {
  const st = mem(); const j = createJournal({ storage: st, hash: sha }); j.append('a', 1); j.append('b', 2);
  st.lines.push(st.lines[1].slice(0, 20));
  const j2 = createJournal({ storage: st, hash: sha });
  assert.equal(j2.verify().ok, true);
  assert.equal(j2.verify().tornTail, false, 'no torn tail is left behind');
  assert.equal(j2.verify().count, 3, 'the two real records plus the tail-repair record');
  assert.equal(j2.records()[2].type, 'tail-repair');
  assert.equal(j2.repairedTails(), 1, 'the torn tail was repaired on open, not left in place');
  assert.equal(j2.append('c', 3).seq, 4, 'the repair record holds the torn slot; the next record continues the chain');
  assert.equal(createJournal({ storage: st, hash: sha }).verify().ok, true, 'continuing after a repair keeps the journal openable');

  // a storage that can rewrite gets the torn line dropped instead of a repair record
  const rw = mem(); const j3 = createJournal({ storage: rw, hash: sha }); j3.append('a', 1); j3.append('b', 2);
  rw.lines.push(rw.lines[1].slice(0, 20));
  rw.rewrite = (lines) => { rw.lines = lines; };
  const j4 = createJournal({ storage: rw, hash: sha });
  assert.equal(rw.lines.length, 2, 'rewrite drops the torn line');
  assert.equal(j4.repairedTails(), 1);
  assert.equal(j4.append('c', 3).seq, 3);
  assert.equal(createJournal({ storage: rw, hash: sha }).verify().ok, true);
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

test('review B1: crash -> resume -> continue -> reopen at EVERY prefix, on append-only and rewrite storage', () => {
  const plan = createPlan([T('a', [], { writes: ['out/a.txt'] }), T('b', ['a'], { reads: ['out/a.txt'], writes: ['out/b.txt'] })]);
  const mkStorage = (kind) => { const st = mem(); if (kind === 'rewrite') st.rewrite = (lines) => { st.lines = lines; }; return st; };
  const drive = (r, files) => {
    for (let guard = 0; guard < 10 && !r.isFinished(); guard += 1) {
      for (const id of r.next()) { files[`out/${id}.txt`] = `data-${id}`; r.complete(id, { [`out/${id}.txt`]: sha(`data-${id}`) }); }
    }
  };
  for (const kind of ['append-only', 'rewrite']) {
    const gfiles = {};
    const golden = mkStorage(kind);
    drive(openRun({ plan, storage: golden, hash: sha, hashOf: (p) => (p in gfiles ? sha(gfiles[p]) : null) }), gfiles);
    const full = [...golden.lines];
    assert.ok(full.length > 3);
    for (let cut = 1; cut <= full.length; cut += 1) {
      for (const torn of [false, true]) {
        if (torn && cut === full.length) continue;
        const lines = full.slice(0, cut);
        if (torn) lines.push(full[cut].slice(0, Math.max(1, full[cut].length >> 1)));
        const st = mkStorage(kind); st.lines = lines;
        const files = {};
        const hashOf = (p) => (p in files ? sha(files[p]) : null);
        let r = openRun({ plan, storage: st, hash: sha, hashOf });
        r.resume();
        drive(r, files);
        assert.equal(r.isFinished(), true, `${kind} cut=${cut} torn=${torn}: the run finishes after resume`);
        // the case that used to be permanently unopenable: keep working, then reopen
        r = openRun({ plan, storage: st, hash: sha, hashOf });
        assert.equal(r.journal.verify().ok, true, `${kind} cut=${cut} torn=${torn}: journal still opens after continue`);
        assert.equal(r.journal.verify().tornTail, false, `${kind} cut=${cut} torn=${torn}: no torn tail left behind`);
      }
    }
  }
});

test('review S1: a stale task and its dependants re-run without tripping over their own old inputs', () => {
  const files = { x: 'v1' };
  const st = mem();
  const plan = createPlan([T('a', [], { writes: ['x'] }), T('b', ['a'], { reads: ['x'] })]);
  const hashOf = (p) => (p in files ? sha(files[p]) : null);
  let r = openRun({ plan, storage: st, hash: sha, hashOf });
  r.next(); r.complete('a', { x: sha('v1') }); r.next(); r.complete('b', {});
  assert.equal(r.isFinished(), true);
  files.x = 'v2'; // someone edits the file on disk
  r = openRun({ plan, storage: st, hash: sha, hashOf });
  assert.deepEqual(r.resume().stale, ['a']);
  assert.deepEqual(r.next(), ['a']);
  r.complete('a', { x: sha('v2') });
  assert.deepEqual(r.next(), ['b'], 'b re-runs: its recorded input hash was cleared with the cascade');
  assert.equal(r.status('b'), 'running');
  r.complete('b', {});
  assert.equal(r.isFinished(), true, 'the run finishes instead of leaving b stuck in conflict');
});

test('review S3: a non-object line ("null", "[]", "") is reported as corruption, never a TypeError', () => {
  const build = () => { const st = mem(); const j = createJournal({ storage: st, hash: sha }); for (let i = 0; i < 4; i += 1) j.append('e', { i }); return st.lines; };
  const open = (lines) => { try { createJournal({ storage: mem(lines), hash: sha }); return null; } catch (e) { return e; } };
  for (const bad of ['null', '[]', '', '   ', 'garbage']) {
    const lines = build(); lines[2] = bad;
    const err = open(lines);
    assert.ok(err, `line ${JSON.stringify(bad)} must be refused`);
    assert.match(err.message, /journal is corrupt at seq 3/, `line ${JSON.stringify(bad)} reports the failing seq`);
  }
  // a trailing empty line is not a record and is not corruption
  // review R4: a trailing blank line is not a record, and it is repaired on open so a later append cannot
  // turn it into a middle blank line
  const trailing = build(); trailing.push('');
  const st4 = mem(trailing);
  const j = createJournal({ storage: st4, hash: sha });
  assert.equal(j.verify().ok, true);
  assert.equal(j.verify().count, 5, 'four records plus the tail-repair record that covers the blank line');
  assert.equal(j.records()[4].type, 'tail-repair');
  j.append('after', {});
  assert.equal(createJournal({ storage: st4, hash: sha }).verify().ok, true, 'append after the repair still opens');
  const again = createJournal({ storage: st4, hash: sha });
  assert.equal(again.repairedTails(), 0, 'a second open needs no further repair (idempotent)');
});

test('review S7: a throwing hashOf fails what it started instead of leaving tasks running', () => {
  const st = mem();
  const plan = createPlan([T('a', [], { reads: ['f'] })]);
  const r = openRun({ plan, storage: st, hash: sha, hashOf: () => { throw new Error('disk gone'); } });
  assert.throws(() => r.next());
  assert.equal(r.status('a'), 'pending', 'the task is not left running with no executor');
  assert.equal(r.journal.verify().ok, true);
  const r2 = openRun({ plan, storage: st, hash: sha, hashOf: () => null });
  assert.equal(r2.status('a'), 'pending');
});

test('review S8: a journal that does not start with run-created is refused', () => {
  const st = mem();
  const j = createJournal({ storage: st, hash: sha });
  j.append('sched', { type: 'task-started', taskId: 'a', attempt: 1 });
  assert.throws(() => openRun({ plan: createPlan([T('a')]), storage: st, hash: sha, hashOf: () => null }), (e) => e.code === 'E_CONFLICT');
});

test('review S2/S9: the chain documents what it does not detect, and canonical refuses non-JSON data', () => {
  const st = mem(); const j = createJournal({ storage: st, hash: sha }); for (let i = 0; i < 5; i += 1) j.append('e', { i });
  // NOT detected (by design, stated in docs/PLANNING.md): rollback to a prefix of a valid chain
  assert.equal(createJournal({ storage: mem(st.lines.slice(0, 3)), hash: sha }).verify().ok, true);
  // NOT detected: extra fields on a record (they sit outside the hash)
  const extra = [...st.lines]; const r0 = JSON.parse(extra[1]); extra[1] = JSON.stringify({ ...r0, admin: true });
  assert.equal(createJournal({ storage: mem(extra), hash: sha }).verify().ok, true);
  // canonical refuses values JSON cannot represent faithfully instead of silently mapping them to null
  assert.throws(() => canonical({ a: NaN }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.throws(() => canonical({ a: Infinity }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.throws(() => canonical({ a: new Date(0) }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.throws(() => canonical({ a: 1n }), (e) => e.code === 'E_CONTRACT_INVALID');
  const circ = {}; circ.self = circ;
  assert.throws(() => canonical(circ), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.equal(canonical({ a: undefined, b: 1 }), canonical({ b: 1 }), 'undefined members are dropped like JSON.stringify');
  assert.equal(canonical({ a: [undefined] }), canonical({ a: [null] }));
});

test('review R1: a crash DURING the repair append leaves two torn lines and still opens', () => {
  const st = mem(); const j = createJournal({ storage: st, hash: sha }); j.append('a', 1); j.append('b', 2);
  st.lines.push(st.lines[1].slice(0, 20), '{"seq":3,"ty');
  const j2 = createJournal({ storage: st, hash: sha });
  assert.equal(j2.verify().ok, true, 'the run of two torn lines is covered by one repair record');
  assert.equal(j2.repairedTails(), 1);
  assert.equal(j2.records()[2].type, 'tail-repair');
  j2.append('c', 3);
  assert.equal(createJournal({ storage: st, hash: sha }).verify().ok, true, 'append after the double repair still opens');
});

test('review R2: complete() refuses output paths outside the task writes and non-string hashes', () => {
  const st = mem();
  const plan = createPlan([T('a', [], { writes: ['out/'] }), T('b', [], { writes: ['out/b.txt'] })]);
  const r = openRun({ plan, storage: st, hash: sha, hashOf: () => null });
  r.next();
  assert.throws(() => r.complete('a', { '../../../etc/shadow': sha('x') }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.throws(() => r.complete('a', { 'out/a.txt': 123 }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.throws(() => r.complete('a', { 'other/a.txt': sha('x') }), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.equal(r.status('a'), 'running', 'a refused report does not change the run');
  r.complete('a', { 'out/a.txt': sha('x') });
  assert.equal(r.status('a'), 'done');
  r.next();
  r.complete('b', { 'out/b.txt': sha('y') });
  assert.equal(r.status('b'), 'done');
});

test('review R5: canonical refuses Map, Set, typed arrays, boxed values and symbol keys', () => {
  for (const bad of [new Map(), new Set([1]), new Uint8Array([1, 2]), Object(Symbol('x')), Object(1), /re/]) {
    assert.throws(() => canonical({ a: bad }), (e) => e.code === 'E_CONTRACT_INVALID', `${Object.prototype.toString.call(bad)} must be refused`);
  }
  const sym = { a: 1 }; sym[Symbol('hidden')] = 2;
  assert.throws(() => canonical(sym), (e) => e.code === 'E_CONTRACT_INVALID');
  assert.equal(canonical({ a: [1, { b: null }] }), '{"a":[1,{"b":null}]}', 'plain data still encodes');
});
