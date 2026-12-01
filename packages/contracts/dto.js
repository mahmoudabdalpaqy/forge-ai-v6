// @ts-check
// Forge V6 contracts - DTO factories and validators for the project pipeline
// (Project -> Spec -> Plan -> Task, ADR-004). Pure data; no storage, no DOM, no side effects.
import { validateShape, validateId } from './validation.js';

export const TASK_STATES = Object.freeze(['pending', 'running', 'blocked', 'done', 'failed', 'cancelled']);

/**
 * @param {{ id: string, name: string, kind: string, rootPath?: string }} input
 */
export function makeProject(input) {
  return { id: input.id, name: input.name, kind: input.kind, rootPath: input.rootPath || '' };
}

/** @param {unknown} value */
export function validateProject(value) {
  const shape = validateShape(value, {
    id: { type: 'string', required: true, minLength: 1 },
    name: { type: 'string', required: true, minLength: 1 },
    kind: { type: 'string', required: true, minLength: 1 },
    rootPath: { type: 'string' },
  });
  if (!shape.ok) return shape;
  const idErrors = validateId(/** @type {any} */ (value).id, 'project.id');
  return idErrors.length ? { ok: false, errors: idErrors } : { ok: true, value };
}

/**
 * @param {{ id: string, projectId: string, title: string, acceptance: string[] }} input
 */
export function makeSpec(input) {
  return { id: input.id, projectId: input.projectId, title: input.title, acceptance: [...input.acceptance] };
}

/** @param {unknown} value */
export function validateSpec(value) {
  const shape = validateShape(value, {
    id: { type: 'string', required: true },
    projectId: { type: 'string', required: true },
    title: { type: 'string', required: true, minLength: 1 },
    acceptance: { type: 'array', required: true },
  });
  if (!shape.ok) return shape;
  const v = /** @type {any} */ (value);
  const errors = [...validateId(v.id, 'spec.id'), ...validateId(v.projectId, 'spec.projectId')];
  for (const [i, item] of v.acceptance.entries()) if (typeof item !== 'string' || !item) errors.push(`spec.acceptance[${i}]: must be a non-empty string`);
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/**
 * @param {{ id: string, specId: string, tasks: Array<{ id: string, title: string, dependsOn?: string[] }> }} input
 */
export function makePlan(input) {
  return { id: input.id, specId: input.specId, tasks: input.tasks.map(t => ({ id: t.id, title: t.title, dependsOn: [...(t.dependsOn || [])] })) };
}

/**
 * Detect dependency cycles in a plan (ADR-004: a plan must be a DAG).
 * @param {{ tasks: Array<{ id: string, dependsOn?: string[] }> }} plan
 * @returns {string[]} cycle descriptions (empty = acyclic)
 */
export function findPlanCycles(plan) {
  /** @type {Map<string, string[]>} */
  const deps = new Map(plan.tasks.map(t => [t.id, [...(t.dependsOn || [])]]));
  /** @type {string[]} */
  const cycles = [];
  /** @type {Set<string>} */
  const done = new Set();
  /**
   * @param {string} id
   * @param {string[]} stack
   */
  const visit = (id, stack) => {
    if (done.has(id)) return;
    if (stack.includes(id)) { cycles.push([...stack.slice(stack.indexOf(id)), id].join(' -> ')); return; }
    for (const dep of deps.get(id) || []) {
      if (!deps.has(dep)) { cycles.push(`${id} -> ${dep} (missing task)`); continue; }
      visit(dep, [...stack, id]);
    }
    done.add(id);
  };
  for (const t of plan.tasks) visit(t.id, []);
  return cycles;
}

/** @param {unknown} value */
export function validatePlan(value) {
  const shape = validateShape(value, {
    id: { type: 'string', required: true },
    specId: { type: 'string', required: true },
    tasks: { type: 'array', required: true },
  });
  if (!shape.ok) return shape;
  const v = /** @type {any} */ (value);
  /** @type {string[]} */
  const errors = [...validateId(v.id, 'plan.id'), ...validateId(v.specId, 'plan.specId')];
  const seen = new Set();
  for (const [i, t] of v.tasks.entries()) {
    if (!t || typeof t !== 'object') { errors.push(`plan.tasks[${i}]: must be an object`); continue; }
    errors.push(...validateId(t.id, `plan.tasks[${i}].id`));
    if (typeof t.title !== 'string' || !t.title) errors.push(`plan.tasks[${i}].title: must be a non-empty string`);
    if (seen.has(t.id)) errors.push(`plan.tasks[${i}].id: duplicate ${t.id}`);
    seen.add(t.id);
    if (t.dependsOn !== undefined && !Array.isArray(t.dependsOn)) errors.push(`plan.tasks[${i}].dependsOn: must be an array`);
  }
  if (!errors.length) errors.push(...findPlanCycles(v));
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/**
 * @param {{ id: string, planId: string, title: string, state?: string }} input
 */
export function makeTask(input) {
  return { id: input.id, planId: input.planId, title: input.title, state: input.state || 'pending' };
}

/** @param {unknown} value */
export function validateTask(value) {
  const shape = validateShape(value, {
    id: { type: 'string', required: true },
    planId: { type: 'string', required: true },
    title: { type: 'string', required: true, minLength: 1 },
    state: { type: 'string', enum: [...TASK_STATES] },
  });
  if (!shape.ok) return shape;
  const v = /** @type {any} */ (value);
  const errors = [...validateId(v.id, 'task.id'), ...validateId(v.planId, 'task.planId')];
  return errors.length ? { ok: false, errors } : { ok: true, value };
}
