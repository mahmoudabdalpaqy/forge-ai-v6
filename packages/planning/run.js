// @ts-check
// Forge V6 planning - durable run (P3): scheduler + journal + checkpoint/resume/cancel + hash checks.
// State is never stored separately: it is rebuilt by replaying the journal, so a crash at ANY point leaves
// a consistent run. Resume (1) verifies the hash chain, (2) replays scheduler events, (3) turns tasks that were
// "running" into failed attempts (interrupted), (4) re-checks the recorded output hash of every done task
// against the files now on disk: a changed or missing file marks it (and everything behind it) stale.
// Before a task starts its file-scope read inputs are compared with the hashes recorded the first time it
// started; a change pauses the task as a conflict instead of silently running on different input.
// Limits: hashOf is injected and only file scopes (not directory scopes) are hashed; cancel is cooperative.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';
import { createJournal } from './journal.js';
import { createScheduler, initialState, reduce } from './scheduler.js';
import { normalizeScope } from './dag.js';

/**
 * @param {{ plan: import('./dag.js').Plan, storage: { append: (l: string) => void, readAll: () => string[] }, hash: (t: string) => string, hashOf: (path: string) => string | null, maxParallel?: number }} deps
 */
export function openRun({ plan, storage, hash, hashOf, maxParallel }) {
  const journal = createJournal({ storage, hash });
  const recs = journal.records();
  const planId = hash(JSON.stringify(plan.tasks));
  if (recs.length && recs[0].type === 'run-created' && recs[0].data.planId !== planId) {
    throw new ForgeError(ERROR_CODES.CONFLICT, 'journal belongs to a different plan', { details: { journal: recs[0].data.planId, plan: planId } });
  }
  if (!recs.length) journal.append('run-created', { planId, tasks: plan.tasks.map((t) => t.id) });
  /** @type {Record<string, Record<string, string | null>>} */
  const inputs = {};
  let state = initialState(plan);
  for (const r of recs) {
    if (r.type === 'sched') state = reduce(plan, state, r.data);
    else if (r.type === 'inputs') inputs[r.data.taskId] = r.data.hashes;
    else if (r.type === 'inputs-cleared') delete inputs[r.data.taskId];
  }
  const sched = createScheduler(plan, { maxParallel, state, onEvent: (ev) => journal.append('sched', ev) });
  const fileReads = (/** @type {string} */ id) => (plan.tasks.find((t) => t.id === id)?.reads || []).map(normalizeScope).filter((s) => !s.dir).map((s) => s.path);

  return {
    resumed: recs.length > 0,
    journal,
    /** Re-establish consistency after a restart. Returns what was repaired. */
    resume() {
      const interrupted = sched.recoverInterrupted();
      /** @type {string[]} */
      const stale = [];
      for (const id of plan.order) {
        if (sched.status(id) !== 'done') continue;
        const outs = sched.snapshot().tasks[id].outputs;
        const bad = Object.entries(outs).find(([p, h]) => hashOf(p) !== h);
        if (bad) { sched.markStale(id, `output ${bad[0]} changed or missing`); stale.push(id); }
      }
      return { interrupted, stale };
    },
    /** Start every task that can start. Tasks whose read inputs changed since first start are paused as conflicts. */
    next() {
      const started = sched.next();
      /** @type {string[]} */
      const go = [];
      for (const id of started) {
        const now = Object.fromEntries(fileReads(id).map((p) => [p, hashOf(p)]));
        const before = inputs[id];
        const changed = before ? Object.keys(now).find((p) => before[p] !== now[p]) : undefined;
        if (changed) {
          sched.markConflict(id, changed); // running -> conflict, journaled; no retry budget spent
        } else {
          if (!before) { inputs[id] = now; journal.append('inputs', { taskId: id, hashes: now }); }
          go.push(id);
        }
      }
      return go;
    },
    /** @param {string} id @param {Record<string, string>} [outputs] */
    complete: (id, outputs) => sched.complete(id, outputs),
    /** @param {string} id @param {string} error */
    fail: (id, error) => sched.fail(id, error),
    cancel: () => sched.cancel(),
    /** @param {string} id */
    resolveConflict(id) { delete inputs[id]; journal.append('inputs-cleared', { taskId: id }); sched.resolveConflict(id); },
    snapshot: () => sched.snapshot(),
    status: (/** @type {string} */ id) => sched.status(id),
    isFinished: () => sched.isFinished(),
  };
}
