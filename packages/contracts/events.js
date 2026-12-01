// @ts-check
// Forge V6 contracts - event names and payload validators.
// Names are stable strings: changing one is a contract change (docs/API_CONTRACTS.md).
import { validateShape } from './validation.js';

export const EVENTS = Object.freeze({
  PROJECT_CREATED: 'project.created',
  SPEC_APPROVED: 'spec.approved',
  PLAN_READY: 'plan.ready',
  TASK_STATE_CHANGED: 'task.state.changed',
  RUN_STARTED: 'run.started',
  RUN_FINISHED: 'run.finished',
  TOOL_INVOKED: 'tool.invoked',
  POLICY_DENIED: 'policy.denied',
  MODEL_UNAVAILABLE: 'model.unavailable',
});

/** @type {Record<string, (payload: unknown) => { ok: boolean, errors?: string[] }>} */
export const EVENT_PAYLOAD_VALIDATORS = Object.freeze({
  [EVENTS.TASK_STATE_CHANGED]: (payload) => {
    const r = validateShape(payload, {
      taskId: { type: 'string', required: true },
      from: { type: 'string', required: true },
      to: { type: 'string', required: true },
      correlationId: { type: 'string' },
    });
    if (!r.ok) return { ok: false, errors: r.errors || [] };
    return { ok: true };
  },
  [EVENTS.POLICY_DENIED]: (payload) => {
    const r = validateShape(payload, {
      toolId: { type: 'string', required: true },
      reason: { type: 'string', required: true, minLength: 1 },
      correlationId: { type: 'string' },
    });
    if (!r.ok) return { ok: false, errors: r.errors || [] };
    return { ok: true };
  },
  [EVENTS.MODEL_UNAVAILABLE]: (payload) => {
    const r = validateShape(payload, { endpoint: { type: 'string', required: true }, correlationId: { type: 'string' } });
    if (!r.ok) return { ok: false, errors: r.errors || [] };
    return { ok: true };
  },
});

/**
 * @param {string} name
 * @param {unknown} payload
 * @returns {{ ok: boolean, errors?: string[] }}
 */
export function validateEvent(name, payload) {
  const known = Object.values(EVENTS);
  if (!known.includes(/** @type {any} */ (name))) return { ok: false, errors: [`unknown event: ${name}`] };
  const validator = EVENT_PAYLOAD_VALIDATORS[name];
  return validator ? validator(payload) : { ok: true };
}
