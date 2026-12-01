// @ts-check
// Forge V6 planning - scheduler (P3). Event-sourced: state is a pure reduction of events, so the
// run journal (journal.js) can rebuild it after a crash by replaying the same events. No clock, no I/O.
//
// Guarantees (tested): a task starts only when every dependency is done; two tasks whose file scopes
// conflict (write vs write/read) are never running together; a task is attempted at most 1 + retryLimit
// times; when retries are exhausted the task is failed and every transitive dependant is blocked and
// never starts; maxParallel must be an integer >= 1 (validated, not coerced).
// Cancel is COOPERATIVE: after run-cancelled no new task starts and pending tasks become 'cancelled'
// (a terminal state, so isFinished() can be true), but a task already running is not interrupted - the
// executor decides when to stop, same boundary as P1-D.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';
import { tasksConflict } from './dag.js';

/** @typedef {'pending'|'running'|'done'|'failed'|'blocked'|'conflict'|'cancelled'} TaskStatus */
/** @typedef {'done'|'failed'|'blocked'|'cancelled'} TerminalStatus */
/**
 * @typedef {{ type: 'task-started', taskId: string, attempt: number }
 *  | { type: 'task-done', taskId: string, outputs?: Record<string, string> }
 *  | { type: 'task-failed', taskId: string, error: string }
 *  | { type: 'task-stale', taskId: string, reason: string }
 *  | { type: 'task-conflict', taskId: string, path: string }
 *  | { type: 'conflict-resolved', taskId: string }
 *  | { type: 'run-cancelled' }} SchedulerEvent
 */

/** A null-prototype task map: a task id can never collide with Object.prototype. @param {import('./dag.js').Plan} plan */
export function initialState(plan) {
  /** @type {Record<string, { status: TaskStatus, attempts: number, outputs: Record<string, string>, lastError?: string }>} */
  const tasks = Object.create(null);
  for (const t of plan.tasks) tasks[t.id] = { status: 'pending', attempts: 0, outputs: {} };
  return { tasks, cancelled: false };
}

/** @param {import('./dag.js').Plan} plan @param {string} id @returns {string[]} */
export function dependantsOf(plan, id) {
  const out = new Set();
  const stack = [id];
  while (stack.length) {
    const cur = /** @type {string} */ (stack.pop());
    for (const t of plan.tasks) if (t.deps.includes(cur) && !out.has(t.id)) { out.add(t.id); stack.push(t.id); }
  }
  return [...out];
}

/** @param {ReturnType<typeof initialState>} state */
const copyState = (state) => {
  const tasks = Object.create(null);
  for (const k of Object.keys(state.tasks)) tasks[k] = { ...state.tasks[k], outputs: { ...state.tasks[k].outputs } };
  return { cancelled: state.cancelled, tasks };
};

/**
 * Pure reducer. Returns a new state; throws ForgeError(CONFLICT) on an event that cannot apply.
 * @param {import('./dag.js').Plan} plan
 * @param {ReturnType<typeof initialState>} state
 * @param {SchedulerEvent} ev
 */
export function reduce(plan, state, ev) {
  const s = copyState(state);
  if (ev.type === 'run-cancelled') {
    s.cancelled = true;
    for (const id of Object.keys(s.tasks)) if (s.tasks[id].status === 'pending') s.tasks[id].status = 'cancelled';
    return s;
  }
  const t = s.tasks[ev.taskId];
  if (!t) throw new ForgeError(ERROR_CODES.NOT_FOUND, `unknown task ${ev.taskId}`, {});
  const bad = (/** @type {string} */ why) => new ForgeError(ERROR_CODES.CONFLICT, `${ev.type} ${ev.taskId}: ${why} (status ${t.status})`, {});
  const spec = plan.tasks.find((x) => x.id === ev.taskId);
  switch (ev.type) {
    case 'task-started':
      if (s.cancelled) throw bad('run is cancelled');
      if (t.status !== 'pending') throw bad('not pending');
      if (ev.attempt !== t.attempts + 1) throw bad(`attempt ${ev.attempt} out of order`);
      t.status = 'running'; t.attempts = ev.attempt; return s;
    case 'task-done':
      if (t.status !== 'running') throw bad('not running');
      t.status = 'done'; t.outputs = { ...(ev.outputs || {}) }; delete t.lastError; return s;
    case 'task-failed': {
      if (t.status !== 'running') throw bad('not running');
      t.lastError = ev.error;
      if (s.cancelled || t.attempts >= 1 + /** @type {number} */ (spec?.retryLimit)) {
        t.status = 'failed';
        for (const d of dependantsOf(plan, ev.taskId)) if (s.tasks[d].status === 'pending') s.tasks[d].status = 'blocked';
      } else t.status = 'pending';
      return s;
    }
    case 'task-stale': {
      // a task whose recorded inputs/outputs changed on disk: re-run it and everything behind it, whether
      // those dependants are done, running, failed or blocked (review S6)
      if (!['done', 'running', 'failed', 'blocked', 'conflict'].includes(t.status)) throw bad('only a finished or running task can go stale');
      t.status = 'pending'; t.attempts = 0; t.outputs = {}; t.lastError = ev.reason;
      for (const d of dependantsOf(plan, ev.taskId)) {
        const x = s.tasks[d];
        if (x.status === 'cancelled') continue;
        x.status = 'pending'; x.attempts = 0; x.outputs = {};
      }
      return s;
    }
    case 'task-conflict':
      if (t.status !== 'pending' && t.status !== 'running') throw bad('not pending or running');
      if (t.status === 'running') t.attempts -= 1; // the attempt never really ran: do not spend retry budget on a conflict
      t.status = 'conflict'; t.lastError = `file conflict: ${ev.path}`; return s;
    case 'conflict-resolved':
      if (t.status !== 'conflict') throw bad('not in conflict');
      t.status = 'pending'; delete t.lastError; return s;
    default:
      throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'unknown scheduler event', {});
  }
}

/**
 * @param {import('./dag.js').Plan} plan
 * @param {{ maxParallel?: number, onEvent?: (ev: SchedulerEvent) => void, state?: ReturnType<typeof initialState> }} [opts]
 */
export function createScheduler(plan, opts = {}) {
  const raw = opts.maxParallel;
  if (raw !== undefined && (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1)) {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `maxParallel must be an integer >= 1 (got ${String(raw)})`, { details: { maxParallel: raw } });
  }
  const maxParallel = raw === undefined ? Infinity : raw;
  let state = opts.state || initialState(plan);
  /** @param {SchedulerEvent} ev */
  const emit = (ev) => { state = reduce(plan, state, ev); if (opts.onEvent) opts.onEvent(ev); };
  const spec = (/** @type {string} */ id) => /** @type {any} */ (plan.tasks.find((t) => t.id === id));

  return {
    /** Tasks that can start now, already marked running (one task-started event each). */
    next() {
      if (state.cancelled) return [];
      const running = plan.tasks.filter((t) => state.tasks[t.id].status === 'running');
      /** @type {string[]} */
      const started = [];
      for (const id of plan.order) {
        if (running.length + started.length >= maxParallel) break;
        const t = spec(id);
        if (state.tasks[id].status !== 'pending') continue;
        if (!t.deps.every((/** @type {string} */ d) => state.tasks[d].status === 'done')) continue;
        const active = [...running, ...started.map(spec)];
        if (active.some((a) => tasksConflict(a, t))) continue; // lock: wait for the conflicting task
        emit({ type: 'task-started', taskId: id, attempt: state.tasks[id].attempts + 1 });
        started.push(id);
      }
      return started;
    },
    /** @param {string} id @param {Record<string, string>} [outputs] path -> hash of what the task wrote */
    complete(id, outputs) { emit({ type: 'task-done', taskId: id, outputs }); },
    /** @param {string} id @param {string} error */
    fail(id, error) { emit({ type: 'task-failed', taskId: id, error }); },
    /** Mark a task - and every transitive dependant - stale, so all of them re-run. @param {string} id @param {string} reason */
    markStale(id, reason) {
      for (const x of [id, ...dependantsOf(plan, id)]) {
        if (['done', 'running', 'failed', 'blocked', 'conflict'].includes(state.tasks[x].status)) emit({ type: 'task-stale', taskId: x, reason });
      }
    },
    /** @param {string} id @param {string} path */
    markConflict(id, path) { emit({ type: 'task-conflict', taskId: id, path }); },
    /** @param {string} id */
    resolveConflict(id) { emit({ type: 'conflict-resolved', taskId: id }); },
    cancel() { if (!state.cancelled) emit({ type: 'run-cancelled' }); },
    /** After a crash: anything still "running" was interrupted; count it as a failed attempt. */
    recoverInterrupted() {
      const ids = plan.order.filter((id) => state.tasks[id].status === 'running');
      for (const id of ids) emit({ type: 'task-failed', taskId: id, error: 'interrupted (crash or restart)' });
      return ids;
    },
    snapshot() { return JSON.parse(JSON.stringify(state)); },
    isFinished() { return Object.values(state.tasks).every((t) => ['done', 'failed', 'blocked', 'cancelled'].includes(/** @type {any} */ (t).status)); },
    status: (/** @type {string} */ id) => state.tasks[id] && state.tasks[id].status,
  };
}
