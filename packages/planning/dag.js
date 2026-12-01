// @ts-check
// Forge V6 planning - Task DAG, WBS levels, file scopes (P3). Pure module: no I/O, no clock.
//
// Scopes are LITERAL PATHS and DIR/** ONLY (review P3-B2). Anything else - globs (src/*.js, **, src/**/),
// "..", absolute paths, "~", drive letters, percent-encoding, a leading/trailing space, a trailing dot - is
// rejected by validatePlan with code bad-scope, and scopesOverlap treats an invalid scope as overlapping
// everything (fail safe: a plan we cannot reason about is a plan we do not run in parallel).
// Two scopes name the same file when their normalized, NFC-normalized, case-folded forms are equal, so
// "Src/a.js" and "src/a.js" (Windows/macOS) and NFC vs NFD forms of the same name do overlap.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

/**
 * @typedef {object} TaskSpec
 * @property {string} id
 * @property {string} [title]
 * @property {string[]} [deps]
 * @property {string[]} [reads]   file scopes read (literal path or dir/**)
 * @property {string[]} [writes]  file scopes written
 * @property {number} [retryLimit] retries after the first attempt (default 2)
 */

/** Ids that would collide with object internals in any map keyed by id. @type {Set<string>} */
const RESERVED_IDS = new Set(['__proto__', 'prototype', 'constructor']);

/** Comparison key for a scope path: NFC, case-folded (the filesystems we target are case-insensitive). @param {string} p */
function scopeKey(p) {
  return p.normalize('NFC').toLowerCase();
}

/** What is wrong with this scope string, or null. @param {unknown} s @returns {string | null} */
export function scopeProblem(s) {
  if (typeof s !== 'string' || !s.trim()) return 'empty scope';
  if (s !== s.trim()) return `scope has leading or trailing whitespace: "${s}"`;
  if (/[\u0000-\u001f]/.test(s)) return 'scope contains control characters';
  if (s.includes('%')) return `scope must be a literal path (percent-encoding not accepted): ${s}`;
  const p = s.replace(/\\/g, '/');
  if (p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p)) return `absolute scope: ${s}`;
  if (p.includes(':')) return `scope must be a literal path: ${s}`;
  const isDirGlob = p.endsWith('/**');
  const body = isDirGlob ? p.slice(0, -3) : p;
  if (/[*?[\]{}!]/.test(body)) return `scope must be a literal path or dir/** (glob not accepted): ${s}`;
  const segs = body.split('/').filter((x) => x !== '' && x !== '.');
  if (segs.includes('..')) return `scope escapes the project: ${s}`;
  if (isDirGlob && segs.length === 0) return `dir/** needs a directory name: ${s}`;
  const last = segs[segs.length - 1] || '';
  if (last.endsWith('.') || last.endsWith(' ')) return `scope ends with a dot or a space: ${s}`;
  return null;
}

/**
 * Normalize a valid scope. Throws ForgeError(CONTRACT_INVALID) on anything scopeProblem reports.
 * The returned path keeps its case (it is used to look files up); comparison uses scopeKey().
 * @param {string} s @returns {{ path: string, dir: boolean }}
 */
export function normalizeScope(s) {
  const problem = scopeProblem(s);
  if (problem) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, problem, { details: { scope: String(s) } });
  const p = String(s).replace(/\\/g, '/');
  const dir = p.endsWith('/**') || p.endsWith('/');
  const body = p.endsWith('/**') ? p.slice(0, -3) : p;
  const segs = body.split('/').filter((x) => x !== '' && x !== '.');
  const path = segs.join('/');
  return { path, dir: dir || path === '' };
}

/**
 * True when two scopes name the same file or one contains the other. An invalid scope is treated as
 * overlapping everything (fail safe) instead of throwing.
 * @param {string} a @param {string} b
 */
export function scopesOverlap(a, b) {
  let x; let y;
  try { x = normalizeScope(a); y = normalizeScope(b); } catch { return true; }
  if (x.path === '' || y.path === '') return true; // the project root overlaps everything
  const xp = scopeKey(x.path); const yp = scopeKey(y.path);
  if (xp === yp) return true;
  if (x.dir && yp.startsWith(`${xp}/`)) return true;
  if (y.dir && xp.startsWith(`${yp}/`)) return true;
  return false;
}

/**
 * True when `file` is inside the given write scope: the same literal path, or under a dir/** scope.
 * Used to check a task's reported outputs (review R2): an output may not name a path the task did not declare.
 * @param {string} scope @param {string} file
 */
export function scopeContains(scope, file) {
  const w = normalizeScope(scope);
  const f = normalizeScope(file);
  if (f.dir) return false; // an output is a file, not a directory
  if (w.path === '') return true;
  const wp = scopeKey(w.path); const fp = scopeKey(f.path);
  if (!w.dir) return wp === fp;
  return fp === wp || fp.startsWith(`${wp}/`);
}

/** @param {unknown} v @returns {string[]} */
const asList = (v) => (Array.isArray(v) ? v : []);

/**
 * Two tasks conflict when one writes something the other reads or writes.
 * @param {TaskSpec} a @param {TaskSpec} b
 */
export function tasksConflict(a, b) {
  const aw = asList(a.writes); const bw = asList(b.writes);
  const ar = asList(a.reads); const br = asList(b.reads);
  const hit = (/** @type {unknown[]} */ xs, /** @type {unknown[]} */ ys) => xs.some((x) => ys.some((y) => scopesOverlap(/** @type {string} */ (x), /** @type {string} */ (y))));
  return hit(aw, bw) || hit(aw, br) || hit(ar, bw);
}

/**
 * Validate a plan. NEVER throws, whatever the input (review P3-B3): every problem comes back as an error
 * entry, including a task field that is not an array and an id that would collide with object internals.
 * @param {TaskSpec[]} tasks
 * @returns {{ valid: boolean, errors: Array<{ code: string, taskId?: string, message: string, cycle?: string[] }>, order: string[], levels: string[][] }}
 */
export function validatePlan(tasks) {
  /** @type {Array<{ code: string, taskId?: string, message: string, cycle?: string[] }>} */
  const errors = [];
  if (!Array.isArray(tasks)) return { valid: false, errors: [{ code: 'not-an-array', message: 'tasks must be an array' }], order: [], levels: [] };
  const ids = new Set();
  for (const t of tasks) {
    if (!t || typeof t !== 'object' || typeof (/** @type {any} */ (t).id) !== 'string' || !(/** @type {any} */ (t).id)) { errors.push({ code: 'bad-id', message: 'every task needs a non-empty string id' }); continue; }
    const task = /** @type {TaskSpec} */ (t);
    if (task.id.length > 200) errors.push({ code: 'bad-id', taskId: task.id, message: `task id is too long: ${task.id.slice(0, 20)}...` });
    if (/[\u0000-\u001f]/.test(task.id)) errors.push({ code: 'bad-id', taskId: task.id, message: 'task id contains control characters' });
    if (RESERVED_IDS.has(task.id)) errors.push({ code: 'bad-id', taskId: task.id, message: `reserved task id: ${task.id}` });
    if (ids.has(task.id)) errors.push({ code: 'duplicate-id', taskId: task.id, message: `duplicate task id: ${task.id}` });
    ids.add(task.id);
    if (task.retryLimit !== undefined && (!Number.isInteger(task.retryLimit) || task.retryLimit < 0 || task.retryLimit > 10)) errors.push({ code: 'bad-retry-limit', taskId: task.id, message: `retryLimit must be an integer 0-10 (task ${task.id})` });
    for (const field of /** @type {const} */ (['deps', 'reads', 'writes'])) {
      const v = task[field];
      if (v !== undefined && !Array.isArray(v)) errors.push({ code: 'bad-field', taskId: task.id, message: `${task.id}: ${field} must be an array` });
    }
    for (const s of [...asList(task.reads), ...asList(task.writes)]) {
      const prob = scopeProblem(s);
      if (prob) errors.push({ code: 'bad-scope', taskId: task.id, message: `${task.id}: ${prob}` });
    }
  }
  for (const t of tasks) {
    if (!t || typeof t !== 'object' || typeof (/** @type {any} */ (t).id) !== 'string' || !(/** @type {any} */ (t).id)) continue;
    for (const d of asList(/** @type {TaskSpec} */ (t).deps)) {
      if (d === /** @type {TaskSpec} */ (t).id) errors.push({ code: 'self-dependency', taskId: /** @type {TaskSpec} */ (t).id, message: `${/** @type {TaskSpec} */ (t).id} depends on itself` });
      else if (!ids.has(d)) errors.push({ code: 'unknown-dependency', taskId: /** @type {TaskSpec} */ (t).id, message: `${/** @type {TaskSpec} */ (t).id} depends on unknown task ${String(d)}` });
    }
  }
  // Kahn's algorithm over the valid edges; leftover nodes are on or behind a cycle
  const valid = tasks.filter((t) => t && typeof t === 'object' && typeof (/** @type {any} */ (t).id) === 'string' && (/** @type {any} */ (t).id));
  const deps = new Map(valid.map((t) => [t.id, [...new Set(asList(t.deps).filter((d) => ids.has(d) && d !== t.id))]]));
  const indeg = new Map([...deps].map(([id, ds]) => [id, ds.length]));
  const dependants = new Map([...deps.keys()].map((id) => [id, /** @type {string[]} */ ([])]));
  for (const [id, ds] of deps) for (const d of ds) /** @type {string[]} */ (dependants.get(d)).push(id);
  /** @type {string[][]} */
  const levels = [];
  /** @type {string[]} */
  const order = [];
  let frontier = [...indeg].filter(([, n]) => n === 0).map(([id]) => id).sort();
  while (frontier.length) {
    levels.push(frontier);
    order.push(...frontier);
    /** @type {string[]} */
    const next = [];
    for (const id of frontier) for (const dep of /** @type {string[]} */ (dependants.get(id))) {
      indeg.set(dep, /** @type {number} */ (indeg.get(dep)) - 1);
      if (indeg.get(dep) === 0) next.push(dep);
    }
    frontier = next.sort();
  }
  if (order.length < deps.size) {
    const stuck = new Set([...deps.keys()].filter((id) => !order.includes(id)));
    const cycle = findCycle(deps, stuck);
    errors.push({ code: 'cycle', message: `dependency cycle: ${cycle.join(' -> ')}`, cycle });
  }
  return { valid: errors.length === 0, errors, order: errors.length ? [] : order, levels: errors.length ? [] : levels };
}

/** Walk dependency edges inside the stuck set until a node repeats. @param {Map<string, string[]>} deps @param {Set<string>} stuck */
function findCycle(deps, stuck) {
  const start = [...stuck].sort()[0];
  /** @type {string[]} */
  const path = [];
  /** @type {Map<string, number>} */
  const seen = new Map();
  let cur = start;
  while (!seen.has(cur)) {
    seen.set(cur, path.length);
    path.push(cur);
    cur = /** @type {string[]} */ (deps.get(cur)).filter((d) => stuck.has(d)).sort()[0];
  }
  return [...path.slice(/** @type {number} */ (seen.get(cur))), cur];
}

/**
 * Validate and freeze a plan, or throw one ForgeError listing every problem.
 * @param {TaskSpec[]} tasks
 */
export function createPlan(tasks) {
  const v = validatePlan(tasks);
  if (!v.valid) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `invalid plan: ${v.errors.map((e) => e.message).join('; ')}`, { details: v.errors });
  const norm = /** @type {TaskSpec[]} */ (tasks).map((t) => Object.freeze({
    id: t.id, title: t.title || t.id, deps: Object.freeze([...asList(t.deps)].sort()),
    reads: Object.freeze([...asList(t.reads)]), writes: Object.freeze([...asList(t.writes)]),
    retryLimit: t.retryLimit === undefined ? 2 : t.retryLimit,
  }));
  return Object.freeze({ tasks: Object.freeze(norm), order: Object.freeze(v.order), levels: Object.freeze(v.levels.map((l) => Object.freeze(l))) });
}

/** @typedef {ReturnType<typeof createPlan>} Plan */
