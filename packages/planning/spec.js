// @ts-check
// Forge V6 planning - Specification model (P3): requirements, assumptions register, clarification workflow,
// ADR records and immutable spec/plan versions. Pure and immutable: every function returns a NEW spec.
// The hash function is injected (the same one the journal uses).
import { ERROR_CODES, ForgeError } from '../contracts/index.js';
import { canonical } from './journal.js';

const PRIORITIES = ['must', 'should', 'could'];
/** @param {unknown} cond @param {string} msg */
function need(cond, msg) { if (!cond) throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, msg, {}); }
/** @param {Array<{ id: string }>} list @param {string} id @param {string} what */
function unique(list, id, what) { need(typeof id === 'string' && !!id, `${what}: id required`); if (list.some((x) => x.id === id)) throw new ForgeError(ERROR_CODES.CONFLICT, `${what} ${id} already exists`, {}); }
/** @template {{ id: string }} T @param {T[]} list @param {string} id @param {string} what @returns {T} */
function find(list, id, what) { const x = list.find((y) => y.id === id); if (!x) throw new ForgeError(ERROR_CODES.NOT_FOUND, `${what} ${id} not found`, {}); return x; }

/**
 * @typedef {{ id: string, text: string, priority: string }} Requirement
 * @typedef {{ id: string, text: string, requirementIds: string[], status: 'open'|'confirmed'|'rejected', by?: string, note?: string }} Assumption
 * @typedef {{ id: string, question: string, blocks: string[], status: 'open'|'answered', answer?: string }} Clarification
 * @typedef {{ id: string, title: string, decision: string, status: 'proposed'|'accepted'|'superseded', supersedes?: string }} Adr
 * @typedef {{ version: number, supersedes: number|null, contentHash: string, note: string, content: any }} SpecVersion
 * @typedef {{ id: string, title: string, requirements: Requirement[], assumptions: Assumption[], clarifications: Clarification[], adrs: Adr[], versions: SpecVersion[] }} Spec
 */

/** @param {{ id: string, title: string }} init @returns {Spec} */
export function createSpec(init) {
  need(init && init.id && init.title, 'createSpec: id and title required');
  return { id: init.id, title: init.title, requirements: [], assumptions: [], clarifications: [], adrs: [], versions: [] };
}

/** @param {Spec} spec @param {Requirement} r @returns {Spec} */
export function addRequirement(spec, r) {
  need(r && typeof r.text === 'string' && r.text.trim(), 'requirement text required');
  need(PRIORITIES.includes(r.priority || 'should'), `requirement priority must be one of ${PRIORITIES.join(', ')}`);
  unique(spec.requirements, r.id, 'requirement');
  return { ...spec, requirements: [...spec.requirements, { id: r.id, text: r.text.trim(), priority: r.priority || 'should' }] };
}

/** @param {Spec} spec @param {{ id: string, text: string, requirementIds?: string[] }} a @returns {Spec} */
export function addAssumption(spec, a) {
  need(a && typeof a.text === 'string' && a.text.trim(), 'assumption text required');
  unique(spec.assumptions, a.id, 'assumption');
  for (const rid of a.requirementIds || []) find(spec.requirements, rid, 'requirement');
  return { ...spec, assumptions: [...spec.assumptions, { id: a.id, text: a.text.trim(), requirementIds: [...(a.requirementIds || [])], status: 'open' }] };
}

/** @param {Spec} spec @param {string} id @param {'confirmed'|'rejected'} status @param {{ by: string, note?: string }} meta @returns {Spec} */
export function resolveAssumption(spec, id, status, meta) {
  need(status === 'confirmed' || status === 'rejected', 'status must be confirmed or rejected');
  need(meta && meta.by, 'resolveAssumption: who resolved it (by) is required');
  const a = find(spec.assumptions, id, 'assumption');
  if (a.status !== 'open') throw new ForgeError(ERROR_CODES.CONFLICT, `assumption ${id} is already ${a.status}`, {});
  return { ...spec, assumptions: spec.assumptions.map((x) => (x.id === id ? { ...x, status, by: meta.by, ...(meta.note ? { note: meta.note } : {}) } : x)) };
}

/** @param {Spec} spec @param {{ id: string, question: string, blocks?: string[] }} c @returns {Spec} */
export function askClarification(spec, c) {
  need(c && typeof c.question === 'string' && c.question.trim(), 'clarification question required');
  unique(spec.clarifications, c.id, 'clarification');
  for (const rid of c.blocks || []) find(spec.requirements, rid, 'requirement');
  return { ...spec, clarifications: [...spec.clarifications, { id: c.id, question: c.question.trim(), blocks: [...(c.blocks || [])], status: 'open' }] };
}

/** @param {Spec} spec @param {string} id @param {string} answer @returns {Spec} */
export function answerClarification(spec, id, answer) {
  need(typeof answer === 'string' && answer.trim(), 'answer required');
  const c = find(spec.clarifications, id, 'clarification');
  if (c.status !== 'open') throw new ForgeError(ERROR_CODES.CONFLICT, `clarification ${id} is already answered`, {});
  return { ...spec, clarifications: spec.clarifications.map((x) => (x.id === id ? { ...x, status: 'answered', answer: answer.trim() } : x)) };
}

/** @param {Spec} spec @param {{ id: string, title: string, decision: string, supersedes?: string }} adr @returns {Spec} */
export function recordAdr(spec, adr) {
  need(adr && adr.title && adr.decision, 'ADR title and decision required');
  unique(spec.adrs, adr.id, 'adr');
  let adrs = spec.adrs;
  if (adr.supersedes) { find(spec.adrs, adr.supersedes, 'adr'); adrs = adrs.map((x) => (x.id === adr.supersedes ? { ...x, status: /** @type {'superseded'} */ ('superseded') } : x)); }
  return { ...spec, adrs: [...adrs, { id: adr.id, title: adr.title, decision: adr.decision, status: 'accepted', ...(adr.supersedes ? { supersedes: adr.supersedes } : {}) }] };
}

/** What stops this spec from being planned: open clarifications that block requirements, open assumptions under a must-requirement, rejected assumptions still referenced. @param {Spec} spec */
export function readiness(spec) {
  /** @type {string[]} */
  const blockers = [];
  if (!spec.requirements.length) blockers.push('no requirements');
  for (const c of spec.clarifications) if (c.status === 'open' && c.blocks.length) blockers.push(`clarification ${c.id} blocks ${c.blocks.join(', ')}`);
  for (const a of spec.assumptions) {
    const musts = a.requirementIds.filter((rid) => spec.requirements.find((r) => r.id === rid)?.priority === 'must');
    if (a.status === 'open' && musts.length) blockers.push(`assumption ${a.id} is unconfirmed and underpins must-requirement ${musts.join(', ')}`);
    if (a.status === 'rejected' && a.requirementIds.length) blockers.push(`assumption ${a.id} was rejected but requirement ${a.requirementIds.join(', ')} still depends on it`);
  }
  return { ready: blockers.length === 0, blockers };
}

/** @param {Spec} spec */
function content(spec) { const { versions, ...rest } = spec; void versions; return rest; }

/**
 * Freeze the current content as a new immutable version. Refuses a no-op commit.
 * @param {Spec} spec @param {{ hash: (t: string) => string, note?: string }} opts @returns {Spec}
 */
export function commitVersion(spec, opts) {
  need(opts && typeof opts.hash === 'function', 'commitVersion: hash function required');
  const c = content(spec);
  const contentHash = opts.hash(canonical(c));
  const last = spec.versions[spec.versions.length - 1];
  if (last && last.contentHash === contentHash) throw new ForgeError(ERROR_CODES.CONFLICT, 'nothing changed since the last version', {});
  const v = { version: (last ? last.version : 0) + 1, supersedes: last ? last.version : null, contentHash, note: opts.note || '', content: JSON.parse(JSON.stringify(c)) };
  return { ...spec, versions: [...spec.versions, Object.freeze(v)] };
}

/** Requirements added/removed/changed between two versions. @param {Spec} spec @param {number} from @param {number} to */
export function diffVersions(spec, from, to) {
  const a = find(spec.versions.map((v) => ({ id: String(v.version), v })), String(from), 'version').v.content.requirements;
  const b = find(spec.versions.map((v) => ({ id: String(v.version), v })), String(to), 'version').v.content.requirements;
  const ids = (/** @type {Requirement[]} */ l) => new Map(l.map((r) => [r.id, r]));
  const am = ids(a); const bm = ids(b);
  return {
    added: [...bm.keys()].filter((k) => !am.has(k)),
    removed: [...am.keys()].filter((k) => !bm.has(k)),
    changed: [...bm.keys()].filter((k) => am.has(k) && canonical(am.get(k)) !== canonical(bm.get(k))),
  };
}

/** Plans are versioned against the spec version they were built from. @param {Array<{ version: number, planId: string, specVersion: number, supersedes: number|null }>} plans @param {{ planId: string, specVersion: number }} p */
export function addPlanVersion(plans, p) {
  need(p && p.planId && Number.isInteger(p.specVersion), 'plan version needs planId and specVersion');
  const last = plans[plans.length - 1];
  if (last && last.planId === p.planId) throw new ForgeError(ERROR_CODES.CONFLICT, 'plan unchanged', {});
  return [...plans, Object.freeze({ version: (last ? last.version : 0) + 1, planId: p.planId, specVersion: p.specVersion, supersedes: last ? last.version : null })];
}
