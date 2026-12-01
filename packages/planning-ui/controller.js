// @ts-check
// Forge V6 planning UI - controller (P3 UI slice). Holds the project spec, task drafts, plan and durable run and
// persists them through an injected storage ({ getItem, setItem }). No DOM here; panel.js renders it.
// This is a MANAGER, not an executor: it does not run models or tools. A person (or a later executor) reports each
// started task as done or failed; the run journal records it.
import * as P from '../planning/index.js';
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

const KEY = 'forge.v6.planning';

/**
 * @param {{ storage: { getItem: (k: string) => string | null, setItem: (k: string, v: string) => void }, hash: (t: string) => string, hashOf?: (path: string) => string | null }} deps
 */
const defaults = () => ({ spec: P.spec.createSpec({ id: 'project', title: 'Untitled project' }), drafts: /** @type {any[]} */ ([]), journal: /** @type {string[]} */ ([]), planId: /** @type {string | null} */ (null) });

/**
 * Shape-check what was stored before using it. A hand-edited or half-written entry (`{"spec":null}`, a string where a
 * list belongs, a journal that is not a list of strings) must never take the panel down: it falls back to defaults and
 * says so in the notice.
 * @param {string} raw
 */
function sanitizeStored(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('stored plan state is not an object');
  const spec = parsed.spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('stored spec is missing or not an object');
  for (const key of ['requirements', 'assumptions', 'clarifications']) {
    if (!Array.isArray(spec[key])) throw new Error(`stored spec has no ${key} list`);
  }
  if (typeof spec.title !== 'string') throw new Error('stored spec has no title');
  const drafts = parsed.drafts === undefined ? [] : parsed.drafts;
  if (!Array.isArray(drafts)) throw new Error('stored task drafts are not a list');
  const journal = parsed.journal === undefined ? [] : parsed.journal;
  if (!Array.isArray(journal) || journal.some((/** @type {any} */ l) => typeof l !== 'string')) throw new Error('stored journal is not a list of records');
  return { spec, drafts, journal, planId: typeof parsed.planId === 'string' ? parsed.planId : null };
}

export function createPlanningController({ storage, hash, hashOf = () => null }) {
  /** @type {{ spec: any, drafts: any[], journal: string[], planId: string | null }} */
  let data = defaults();
  let notice = '';
  /** @type {string} */
  let storageWarning = '';
  try {
    const raw = storage.getItem(KEY);
    if (raw) data = sanitizeStored(raw);
  } catch (err) {
    // Corrupt or unusable stored state: start clean, keep the panel alive, and say what happened.
    notice = `stored plan state was unreadable (${String((err && /** @type {any} */ (err).message) || err)}); started a clean plan`;
  }
  /** @type {ReturnType<typeof P.openRun> | null} */
  let run = null;
  /** @type {ReturnType<typeof P.createPlan> | null} */
  let plan = null;
  // A full or blocked storage must not throw out of a click handler: the change stays in memory and the panel says so.
  const save = () => {
    try { storage.setItem(KEY, JSON.stringify(data)); storageWarning = ''; }
    catch (err) { storageWarning = `storage is not accepting writes (${String((err && /** @type {any} */ (err).message) || err)}); this change is in memory only and is lost on reload`; }
  };
  const journalStorage = { append: (/** @type {string} */ l) => { data.journal.push(l); save(); }, readAll: () => data.journal.slice() };
  /** @template T @param {() => T} fn @returns {T | undefined} */
  const guard = (fn) => { try { notice = ''; const r = fn(); save(); return r; } catch (e) { notice = e instanceof ForgeError ? `${e.code}: ${e.message}` : String(e && /** @type {any} */ (e).message || e); return undefined; } };

  const tryOpen = () => {
    if (!data.drafts.length) return;
    const v = P.validatePlan(data.drafts);
    if (!v.valid) { plan = null; run = null; return; }
    plan = P.createPlan(data.drafts);
    if (data.journal.length) { run = P.openRun({ plan, storage: journalStorage, hash, hashOf }); }
  };
  const loadNotice = notice;
  guard(tryOpen);
  // guard() clears the notice before it runs, so a message about the stored state has to be put back afterwards.
  if (loadNotice) notice = loadNotice;

  return {
    getNotice: () => notice,
    view() {
      const spec = data.spec;
      const validation = data.drafts.length ? P.validatePlan(data.drafts) : { valid: false, errors: [], order: [], levels: [] };
      const snap = run ? run.snapshot() : null;
      return {
        spec, readiness: P.spec.readiness(spec), drafts: data.drafts, validation,
        tasks: (plan ? plan.tasks : []).map((t) => ({ ...t, status: snap ? snap.tasks[t.id].status : 'pending', attempts: snap ? snap.tasks[t.id].attempts : 0, lastError: snap ? snap.tasks[t.id].lastError : undefined })),
        levels: plan ? plan.levels : [], cancelled: !!(snap && snap.cancelled), finished: !!(run && run.isFinished()),
        timeline: run ? run.journal.records().map((/** @type {any} */ r) => ({ seq: r.seq, type: r.type, summary: summarize(r) })) : [],
        hasRun: !!run, journalOk: run ? run.journal.verify().ok : true, notice, storageWarning,
      };
    },
    /** @param {string} title */
    setTitle(title) { guard(() => { data.spec = { ...data.spec, title: String(title).trim() || data.spec.title }; }); },
    /** @param {{ id: string, text: string, priority?: string }} r */
    addRequirement(r) { guard(() => { data.spec = P.spec.addRequirement(data.spec, /** @type {any} */ (r)); }); },
    /** @param {{ id: string, text: string, requirementIds?: string[] }} a */
    addAssumption(a) { guard(() => { data.spec = P.spec.addAssumption(data.spec, a); }); },
    /** @param {string} id @param {'confirmed'|'rejected'} status */
    resolveAssumption(id, status) { guard(() => { data.spec = P.spec.resolveAssumption(data.spec, id, status, { by: 'user' }); }); },
    /** @param {{ id: string, question: string, blocks?: string[] }} c */
    askClarification(c) { guard(() => { data.spec = P.spec.askClarification(data.spec, c); }); },
    /** @param {string} id @param {string} answer */
    answerClarification(id, answer) { guard(() => { data.spec = P.spec.answerClarification(data.spec, id, answer); }); },
    commitSpecVersion() { guard(() => { data.spec = P.spec.commitVersion(data.spec, { hash, note: 'ui' }); }); },
    /** @param {{ id: string, title?: string, deps?: string[], reads?: string[], writes?: string[], retryLimit?: number }} t */
    addTask(t) {
      guard(() => {
        if (data.journal.length) throw new ForgeError(ERROR_CODES.CONFLICT, 'a run already exists for this plan; reset the run before changing tasks', {});
        if (!t || !t.id) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'task id required', {});
        if (data.drafts.some((d) => d.id === t.id)) throw new ForgeError(ERROR_CODES.CONFLICT, `task ${t.id} already exists`, {});
        const draft = { id: t.id, title: t.title || t.id, deps: t.deps || [], reads: t.reads || [], writes: t.writes || [], ...(t.retryLimit === undefined ? {} : { retryLimit: t.retryLimit }) };
        const next = [...data.drafts, draft];
        // A draft is validated as it is added, so a typo cannot sit in storage and brick Build plan with no way back.
        const v = P.validatePlan(next);
        if (!v.valid) {
          const first = /** @type {any} */ (v.errors[0]) || { message: 'invalid task' };
          throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `draft ${t.id} refused: ${first.message}`, {});
        }
        data.drafts = next;
        // Changing the drafts invalidates a plan that was built from the old ones (review follow-up: Clear drafts left a
        // live plan behind, so Start run launched the old plan and the task rows answered E_CONFLICT).
        plan = null;
      });
    },
    /** @param {string} id */
    removeDraft(id) {
      guard(() => {
        if (data.journal.length) throw new ForgeError(ERROR_CODES.CONFLICT, 'a run already exists for this plan; reset the run before changing tasks', {});
        const next = data.drafts.filter((d) => d.id !== id);
        if (next.length === data.drafts.length) throw new ForgeError(ERROR_CODES.CONFLICT, `no task draft ${id}`, {});
        data.drafts = next;
        plan = null;
      });
    },
    clearDrafts() {
      guard(() => {
        if (data.journal.length) throw new ForgeError(ERROR_CODES.CONFLICT, 'a run already exists for this plan; reset the run before changing tasks', {});
        data.drafts = [];
        plan = null;
      });
    },
    /** Validate drafts and, if the spec is ready, build the plan. */
    buildPlan() {
      guard(() => {
        const rd = P.spec.readiness(data.spec);
        if (!rd.ready) throw new ForgeError(ERROR_CODES.CONFLICT, `spec is not ready: ${rd.blockers.join('; ')}`, {});
        plan = P.createPlan(data.drafts);
      });
    },
    startRun() {
      guard(() => {
        if (!plan) throw new ForgeError(ERROR_CODES.CONFLICT, 'build the plan first', {});
        run = P.openRun({ plan, storage: journalStorage, hash, hashOf });
        run.resume();
      });
    },
    /** Start every task that can start now (nothing is executed; they are reported as running). */
    step() { guard(() => { if (!run) throw new ForgeError(ERROR_CODES.CONFLICT, 'no run', {}); run.next(); }); },
    /** @param {string} id */
    complete(id) { guard(() => { if (!run) throw new ForgeError(ERROR_CODES.CONFLICT, 'no run', {}); run.complete(id, {}); }); },
    /** @param {string} id @param {string} [why] */
    fail(id, why) { guard(() => { if (!run) throw new ForgeError(ERROR_CODES.CONFLICT, 'no run', {}); run.fail(id, why || 'failed by user'); }); },
    cancel() { guard(() => { if (!run) throw new ForgeError(ERROR_CODES.CONFLICT, 'no run', {}); run.cancel(); }); },
    /** Re-open the run from the saved journal (what happens after a page reload / crash). */
    resume() { guard(() => { if (!plan) throw new ForgeError(ERROR_CODES.CONFLICT, 'no plan', {}); run = P.openRun({ plan, storage: journalStorage, hash, hashOf }); const r = run.resume(); notice = `resumed: ${r.interrupted.length} interrupted, ${r.stale.length} stale`; }); },
    /** @param {string} id */
    resolveConflict(id) { guard(() => { if (!run) throw new ForgeError(ERROR_CODES.CONFLICT, 'no run', {}); run.resolveConflict(id); }); },
    resetRun() { guard(() => { data.journal = []; run = null; }); },
  };
}

/** @param {any} r */
function summarize(r) {
  if (r.type === 'sched') { const d = r.data; return `${d.type}${d.taskId ? ` ${d.taskId}` : ''}${d.attempt ? ` (attempt ${d.attempt})` : ''}${d.error ? `: ${d.error}` : ''}${d.path ? `: ${d.path}` : ''}`; }
  if (r.type === 'run-created') return `run created (${r.data.tasks.length} tasks)`;
  if (r.type === 'inputs') return `inputs recorded for ${r.data.taskId}`;
  return r.type;
}
