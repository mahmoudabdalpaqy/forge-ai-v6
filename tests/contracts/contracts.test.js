// P1-A contracts: error shape, DTO validation, plan DAG, events, tool dispatch gating.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERROR_CODES, ForgeError, toForgeError, isErrorCode,
  validateProject, makeProject, validateSpec, makeSpec,
  makePlan, validatePlan, findPlanCycles, makeTask, validateTask, TASK_STATES,
  EVENTS, validateEvent,
  validateToolSchema, validateToolArgs, dispatchBlockers,
} from '../../packages/contracts/index.js';

test('errors: ForgeError keeps code/message/correlationId', () => {
  const e = new ForgeError(ERROR_CODES.POLICY_DENIED, 'blocked', { correlationId: 'c-1', details: { tool: 'x' } });
  const shape = toForgeError(e);
  assert.equal(shape.code, 'E_POLICY_DENIED');
  assert.equal(shape.correlationId, 'c-1');
  assert.deepEqual(shape.details, { tool: 'x' });
});
test('errors: plain Error and non-Error normalize without throwing', () => {
  assert.equal(toForgeError(new Error('boom')).code, ERROR_CODES.INTERNAL);
  assert.equal(toForgeError('text').message, 'text');
  assert.equal(toForgeError(new Error('x'), { fallbackCode: ERROR_CODES.TOOL_FAILED }).code, 'E_TOOL_FAILED');
});
test('errors: isErrorCode', () => {
  assert.equal(isErrorCode('E_CANCELLED'), true);
  assert.equal(isErrorCode('E_NOPE'), false);
  assert.equal(isErrorCode(42), false);
});
test('project DTO: valid, invalid id, missing fields', () => {
  assert.equal(validateProject(makeProject({ id: 'p1', name: 'Demo', kind: 'web' })).ok, true);
  assert.equal(validateProject({ id: 'bad id!', name: 'x', kind: 'web' }).ok, false);
  assert.equal(validateProject({ name: 'x' }).ok, false);
  assert.equal(validateProject(null).ok, false);
});
test('spec DTO: requires non-empty acceptance strings', () => {
  assert.equal(validateSpec(makeSpec({ id: 's1', projectId: 'p1', title: 'T', acceptance: ['a'] })).ok, true);
  const bad = validateSpec({ id: 's1', projectId: 'p1', title: 'T', acceptance: [''] });
  assert.equal(bad.ok, false);
});
test('plan DTO: acyclic plan passes', () => {
  const plan = makePlan({ id: 'pl1', specId: 's1', tasks: [{ id: 't1', title: 'A' }, { id: 't2', title: 'B', dependsOn: ['t1'] }] });
  assert.deepEqual(findPlanCycles(plan), []);
  assert.equal(validatePlan(plan).ok, true);
});
test('plan DTO: cycles and missing deps are rejected (ADR-004 DAG)', () => {
  const cyclic = { id: 'pl', specId: 's', tasks: [{ id: 'a', title: 'A', dependsOn: ['b'] }, { id: 'b', title: 'B', dependsOn: ['a'] }] };
  assert.equal(findPlanCycles(cyclic).length > 0, true);
  assert.equal(validatePlan(cyclic).ok, false);
  const missing = { id: 'pl', specId: 's', tasks: [{ id: 'a', title: 'A', dependsOn: ['ghost'] }] };
  assert.equal(validatePlan(missing).ok, false);
});
test('plan DTO: duplicate task ids rejected', () => {
  const dup = { id: 'pl', specId: 's', tasks: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] };
  assert.equal(validatePlan(dup).ok, false);
});
test('task DTO: state must be a known state', () => {
  assert.equal(validateTask(makeTask({ id: 't1', planId: 'pl', title: 'A' })).ok, true);
  assert.equal(validateTask({ id: 't1', planId: 'pl', title: 'A', state: 'running' }).ok, true);
  assert.equal(validateTask({ id: 't1', planId: 'pl', title: 'A', state: 'exploded' }).ok, false);
  assert.deepEqual(TASK_STATES.includes('cancelled'), true);
});
test('events: known event with valid payload passes, unknown fails', () => {
  assert.equal(validateEvent(EVENTS.TASK_STATE_CHANGED, { taskId: 't1', from: 'pending', to: 'running' }).ok, true);
  assert.equal(validateEvent(EVENTS.TASK_STATE_CHANGED, { taskId: 't1' }).ok, false);
  assert.equal(validateEvent('nope.event', {}).ok, false);
  assert.equal(validateEvent(EVENTS.RUN_STARTED, { anything: 1 }).ok, true);
});
test('tool schema: shape and arg validation', () => {
  const schema = { id: 'fs.read', description: 'read a file', riskClass: 'read', args: { path: { type: 'string', required: true } } };
  assert.equal(validateToolSchema(schema).ok, true);
  assert.equal(validateToolSchema({ ...schema, riskClass: 'sudo' }).ok, false);
  assert.equal(validateToolArgs(schema, { path: '/tmp/x' }).ok, true);
  assert.equal(validateToolArgs(schema, {}).ok, false);
});
test('tool dispatch gating (ADR-002/006): exec needs isolation, network blocked, write needs approval', () => {
  const read = { id: 'r', description: 'd', riskClass: 'read', args: {} };
  const write = { id: 'w', description: 'd', riskClass: 'write', args: {} };
  const exec = { id: 'x', description: 'd', riskClass: 'exec', args: {} };
  const net = { id: 'n', description: 'd', riskClass: 'network', args: {} };
  assert.deepEqual(dispatchBlockers(read, {}), []);
  assert.equal(dispatchBlockers(write, {}).length, 1);
  assert.deepEqual(dispatchBlockers(write, { approved: true }), []);
  assert.equal(dispatchBlockers(exec, { approved: true }).length, 1);
  assert.deepEqual(dispatchBlockers(exec, { approved: true, isolationBackend: 'wsl2' }), []);
  assert.equal(dispatchBlockers(net, { approved: true, isolationBackend: 'wsl2' }).length, 1);
});

test('plan and task ids are validated like project and spec ids', () => {
  assert.equal(validatePlan({ id: 'bad id!', specId: 'ok', tasks: [] }).ok, false);
  assert.equal(validatePlan({ id: 'ok', specId: 'bad id!', tasks: [] }).ok, false);
  assert.equal(validateTask({ id: 'bad id!', planId: 'ok', title: 't' }).ok, false);
  assert.equal(validateTask({ id: 'ok', planId: 'bad id!', title: 't' }).ok, false);
});

test('dispatchBlockers gates by risk class only; arguments must be validated separately', () => {
  const readTool = { id: 'read', description: 'd', riskClass: 'read', args: { path: { type: 'string', required: true } } };
  assert.deepEqual(dispatchBlockers(readTool, {}), [], 'documented behavior: it does not inspect call arguments');
  assert.equal(validateToolArgs(readTool, { path: 123 }).ok, false);
  assert.equal(validateToolArgs(readTool, { path: 'x' }).ok, true);
  const execTool = { id: 'exec', description: 'd', riskClass: 'exec', args: {} };
  assert.equal(dispatchBlockers(execTool, {}).length > 0, true, 'exec without an isolation backend is blocked');
});
