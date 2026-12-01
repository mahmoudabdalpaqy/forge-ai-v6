// @ts-check
// Forge V6 planning - durable run (P3): scheduler + journal + checkpoint/resume/cancel + hash checks.
// State is never stored separately: it is rebuilt by replaying the journal, so a crash at ANY point leaves
// a consistent run. Resume (1) verifies the hash chain and repairs a torn tail, (2) replays scheduler events,
// (3) turns tasks that were "running" into failed attempts (interrupted), (4) re-checks the recorded output
// hash of every done task against the files now on disk: a changed or missing file marks it - and everything
// behind it - stale, and their recorded read-input hashes are cleared so the re-run does not trip over its
// own old inputs (review S1).
// Before a task starts its file-scope read inputs are compared with the hashes recorded the first time it
// started; a change pauses the task as a conflict instead of silently running on different input. If the
// injected hashOf throws, every task this call started is failed instead of being left running with no
// executor (review S7).
// Limits: hashOf is injected and only literal file scopes are hashed (dir/** scopes are not); cancel is
// cooperative; the journal detects accidental corruption and casual edits, not rollback or forged chains.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';
import { createJournal } from './journal.js';
import { createScheduler, dependantsOf, initialState, reduce } from './scheduler.js';
import { normalizeScope, scopeContains } from './dag.js';

/**
 * @param {{ plan: import('./dag.js').Plan, storage: { append: (l: string) => void, readAll: () => string[], rewrite?: (l: string[]) => void }, hash: (t: string) => string, hashOf: (path: string) => string | null, maxParallel?: number }} deps
 */
export function openRun({ plan, storage, hash, hashOf, maxParallel }) {
  const journal = createJournal({ storage, hash });
  const recs = journal.records();
  const planId = hash(JSON.stringify(plan.tasks));
  // A journal that does not start with run-created is not this run's history (review S8). A leading
  // tail-repair record is not history either: it only covers a torn first line.
  const first = recs.find((r) => r.type !== 'tail-repair');
  if (first && (first.type !== 'run-created' || !first.data || !Array.isArray(first.data.tasks))) {
    throw new ForgeError(ERROR_CODES.CONFLICT, 'journal does not start with run-created', { details: { first: first.type } });
  }
  if (first && first.data.planId !== planId) {
    throw new ForgeError(ERROR_CODES.CONFLICT, 'journal belongs to a different plan', { details: { journal: first.data.planId, plan: planId } });
  }
  if (!first) journal.append('run-created', { planId, tasks: plan.tasks.map((t) => t.id) });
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
      // The stale task and everything behind it re-run; their recorded read-input hashes describe the
      // files as they were before, so they are cleared or the re-run pauses itself as a conflict.
      /** @type {Set<string>} */
      const affected = new Set();
      for (const id of stale) { affected.add(id); for (const d of dependantsOf(plan, id)) affected.add(d); }
      for (const id of affected) if (inputs[id]) { delete inputs[id]; journal.append('inputs-cleared', { taskId: id }); }
      return { interrupted, stale };
    },
    /** Start every task that can start. Tasks whose read inputs changed since first start are paused as conflicts. */
    next() {
      const started = sched.next();
      /** @type {string[]} */
      const go = [];
      try {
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
      } catch (e) {
        // The injected hashOf threw: fail what this call started rather than leave it running with no executor.
        for (const id of started) if (sched.status(id) === 'running') sched.fail(id, `input hashing failed: ${String(/** @type {any} */ (e).message || e)}`);
        throw e instanceof ForgeError ? e : new ForgeError(ERROR_CODES.INTERNAL, `run.next: ${String(/** @type {any} */ (e).message || e)}`, { cause: e });
      }
      return go;
    },
    /**
     * Report a task done. Outputs are checked first (review R2): every key must be a path inside the task's
     * declared write scopes and every value must be a string hash, so nothing unvalidated reaches hashOf.
     * @param {string} id @param {Record<string, string>} [outputs]
     */
    complete(id, outputs) {
      const task = plan.tasks.find((t) => t.id === id);
      if (!task) throw new ForgeError(ERROR_CODES.NOT_FOUND, `unknown task ${id}`, {});
      /** @type {string[]} */
      const problems = [];
      for (const [p, h] of Object.entries(outputs || {})) {
        if (typeof h !== 'string') problems.push(`${p}: output hash must be a string`);
        let inside = false;
        try { inside = task.writes.some((w) => scopeContains(w, p)); } catch (e) { problems.push(`${p}: ${String(/** @type {any} */ (e).message || e)}`); continue; }
        if (!inside) problems.push(`${p}: outside the task's declared writes`);
      }
      if (problems.length) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `task ${id} reported invalid outputs: ${problems.join('; ')}`, { details: problems });
      return sched.complete(id, outputs);
    },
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
