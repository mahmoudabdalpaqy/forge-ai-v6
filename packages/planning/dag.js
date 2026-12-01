// @ts-check
// Forge V6 planning - Task DAG, WBS levels, file scopes (P3). Pure module: no I/O, no clock.
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

/**
 * @typedef {object} TaskSpec
 * @property {string} id
 * @property {string} [title]
 * @property {string[]} [deps]
 * @property {string[]} [reads]   file scopes read (path, dir, or dir/**)
 * @property {string[]} [writes]  file scopes written
 * @property {number} [retryLimit] retries after the first attempt (default 2)
 */

/** Normalize a scope: posix, no leading ./, trailing /** or / means "directory prefix". @param {string} s */
export function normalizeScope(s) {
  let p = String(s).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
  const dir = p.endsWith('/**') || p.endsWith('/');
  p = p.replace(/\/\*\*$/, '').replace(/\/$/, '');
  return { path: p, dir: dir || p === '' };
}

/** @param {string} s */
function scopeProblem(s) {
  if (typeof s !== 'string' || !s.trim()) return 'empty scope';
  const p = s.replace(/\\/g, '/');
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return `absolute scope: ${s}`;
  if (p.split('/').includes('..')) return `scope escapes the project: ${s}`;
  return null;
}

/** True when two scopes name the same path or one contains the other. @param {string} a @param {string} b */
export function scopesOverlap(a, b) {
  const x = normalizeScope(a);
  const y = normalizeScope(b);
  if (x.path === '' || y.path === '') return true; // the project root overlaps everything
  if (x.path === y.path) return true;
  if (x.dir && y.path.startsWith(`${x.path}/`)) return true;
  if (y.dir && x.path.startsWith(`${y.path}/`)) return true;
  return false;
}

/**
 * Two tasks conflict when one writes something the other reads or writes.
 * @param {TaskSpec} a @param {TaskSpec} b
 */
export function tasksConflict(a, b) {
  const aw = a.writes || []; const bw = b.writes || [];
  const ar = a.reads || []; const br = b.reads || [];
  const hit = (/** @type {string[]} */ xs, /** @type {string[]} */ ys) => xs.some((x) => ys.some((y) => scopesOverlap(x, y)));
  return hit(aw, bw) || hit(aw, br) || hit(ar, bw);
}

/**
 * Validate a plan. Never throws on a bad plan: returns every problem so the caller can show them.
 * @param {TaskSpec[]} tasks
 * @returns {{ valid: boolean, errors: Array<{ code: string, taskId?: string, message: string, cycle?: string[] }>, order: string[], levels: string[][] }}
 */
export function validatePlan(tasks) {
  /** @type {Array<{ code: string, taskId?: string, message: string, cycle?: string[] }>} */
  const errors = [];
  if (!Array.isArray(tasks)) return { valid: false, errors: [{ code: 'not-an-array', message: 'tasks must be an array' }], order: [], levels: [] };
  const ids = new Set();
  for (const t of tasks) {
    if (!t || typeof t.id !== 'string' || !t.id) { errors.push({ code: 'bad-id', message: 'every task needs a non-empty string id' }); continue; }
    if (ids.has(t.id)) errors.push({ code: 'duplicate-id', taskId: t.id, message: `duplicate task id: ${t.id}` });
    ids.add(t.id);
    if (t.retryLimit !== undefined && (!Number.isInteger(t.retryLimit) || t.retryLimit < 0 || t.retryLimit > 10)) errors.push({ code: 'bad-retry-limit', taskId: t.id, message: `retryLimit must be an integer 0-10 (task ${t.id})` });
    for (const s of [...(t.reads || []), ...(t.writes || [])]) {
      const prob = scopeProblem(s);
      if (prob) errors.push({ code: 'bad-scope', taskId: t.id, message: `${t.id}: ${prob}` });
    }
  }
  for (const t of tasks) {
    if (!t || !t.id) continue;
    for (const d of t.deps || []) {
      if (d === t.id) errors.push({ code: 'self-dependency', taskId: t.id, message: `${t.id} depends on itself` });
      else if (!ids.has(d)) errors.push({ code: 'unknown-dependency', taskId: t.id, message: `${t.id} depends on unknown task ${d}` });
    }
  }
  // Kahn's algorithm over the valid edges; leftover nodes are on or behind a cycle
  const valid = tasks.filter((t) => t && t.id);
  const deps = new Map(valid.map((t) => [t.id, [...new Set((t.deps || []).filter((d) => ids.has(d) && d !== t.id))]]));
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
  const norm = tasks.map((t) => Object.freeze({
    id: t.id, title: t.title || t.id, deps: Object.freeze([...(t.deps || [])].sort()),
    reads: Object.freeze([...(t.reads || [])]), writes: Object.freeze([...(t.writes || [])]),
    retryLimit: t.retryLimit === undefined ? 2 : t.retryLimit,
  }));
  return Object.freeze({ tasks: Object.freeze(norm), order: Object.freeze(v.order), levels: Object.freeze(v.levels.map((l) => Object.freeze(l))) });
}

/** @typedef {ReturnType<typeof createPlan>} Plan */
