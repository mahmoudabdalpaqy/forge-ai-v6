// @ts-check
// Forge V6 P4 slice 2 - versioned handoff envelope (ADR-P4-02).
// One schema for every role-to-role handoff, validated on both ends, with claims and evidence kept apart so a reviewer
// can reject a claim without rejecting the work. Pure: no ambient globals, no storage, no network; every fact about the
// outside world (which brains exist, what an input hashes to, what the parent allowed) is injected.
import { normalizeScope } from '../planning/dag.js';

/** The one accepted schema version. A change is a version bump, never a silent drift. */
export const SCHEMA_VERSION = '1';

const ENVELOPE_FIELDS = ['schemaVersion', 'runId', 'taskId', 'from', 'to', 'intent', 'inputs', 'constraints', 'claims', 'evidence', 'openQuestions', 'requestedAction'];
const FROM_FIELDS = ['role', 'brainId', 'version', 'checksum'];
const TO_FIELDS = ['role', 'brainId', 'version'];
const INPUT_FIELDS = ['refs', 'hashes'];
const CONSTRAINT_FIELDS = ['scopes', 'budget'];
const BUDGET_FIELDS = ['tokens', 'refs'];
const CLAIM_FIELDS = ['id', 'text', 'confidence'];
const EVIDENCE_FIELDS = ['kind', 'ref', 'note'];
const OPEN_QUESTION_FIELDS = ['id', 'text', 'blocking'];

/** @param {any} v */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {any} v */
const isText = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * @param {any[]} errors @param {string} code @param {string} path @param {string} message
 */
const err = (errors, code, path, message) => { errors.push({ code, path, message }); };

/**
 * Refuse any field the schema does not know. Unknown fields are refused rather than ignored, so a producer cannot think
 * it sent something the consumer never read.
 * @param {any[]} errors @param {any} obj @param {string[]} allowed @param {string} path
 */
function checkFields(errors, obj, allowed, path) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) err(errors, 'unknown-field', `${path}.${key}`, `${path}.${key} is not part of schema ${SCHEMA_VERSION}`);
  }
}

/**
 * True when `child` is inside `parent`: the same literal file, or a path under a `dir/**` parent.
 * @param {string} parent @param {string} child
 */
export function scopeWithin(parent, child) {
  // A malformed scope (a glob, a traversal form, a non-string) is a refusal, never an exception: normalizeScope throws
  // on those, and a validator that throws is a validator a caller cannot report with (review defect 1).
  let p; let c;
  try { p = normalizeScope(parent); c = normalizeScope(child); } catch { return false; }
  if (p.path === '') return true;
  if (!p.dir) return !c.dir && c.path === p.path;
  return c.path === p.path || c.path.startsWith(`${p.path}/`);
}

/**
 * Build a handoff with the schema's defaults filled in. It does not validate: call validateEnvelope (or assertEnvelope)
 * with the same facts the receiver will have.
 * @param {any} input
 */
export function createHandoff(input) {
  const src = isObj(input) ? input : {};
  return Object.freeze({
    schemaVersion: src.schemaVersion || SCHEMA_VERSION,
    runId: src.runId,
    taskId: src.taskId,
    from: Object.freeze({ ...(isObj(src.from) ? src.from : {}) }),
    to: Object.freeze({ ...(isObj(src.to) ? src.to : {}) }),
    intent: src.intent,
    inputs: Object.freeze({ refs: [...(Array.isArray(src.inputs?.refs) ? src.inputs.refs : [])], hashes: Object.freeze({ ...(isObj(src.inputs?.hashes) ? src.inputs.hashes : {}) }) }),
    constraints: Object.freeze({ scopes: [...(Array.isArray(src.constraints?.scopes) ? src.constraints.scopes : [])], budget: Object.freeze({ ...(isObj(src.constraints?.budget) ? src.constraints.budget : {}) }) }),
    claims: Object.freeze([...(Array.isArray(src.claims) ? src.claims : [])]),
    evidence: Object.freeze([...(Array.isArray(src.evidence) ? src.evidence : [])]),
    openQuestions: Object.freeze([...(Array.isArray(src.openQuestions) ? src.openQuestions : [])]),
    requestedAction: src.requestedAction,
  });
}

/**
 * The validation matrix from ADR-P4-02. Returns every problem it finds instead of throwing, so a caller can report all of
 * them at once.
 * @param {any} envelope
 * @param {{
 *   acceptedVersions?: string[],
 *   resolveBrain?: (id: string, version?: string) => any,
 *   readInputHash?: (ref: string) => string | null,
 *   parent?: any,
 *   capabilitiesOf?: (role: string) => string[] | null,
 * }} [opts]
 * @returns {{ valid: boolean, errors: { code: string, path: string, message: string }[] }}
 */
export function validateEnvelope(envelope, opts = {}) {
  /** @type {{ code: string, path: string, message: string }[]} */
  const errors = [];
  const acceptedVersions = opts.acceptedVersions || [SCHEMA_VERSION];
  const resolveBrain = opts.resolveBrain || (() => null);
  const readInputHash = opts.readInputHash || (() => null);
  // An injected reader that throws must not take the validator down with it (review residual 2): the throw becomes a
  // typed error and the rest of the checks still run, because a validator that throws is a validator nobody can report with.
  const readerThrew = [];
  const safeResolve = (id, version) => {
    try { return resolveBrain(id, version); } catch { readerThrew.push(`resolveBrain(${id})`); return null; }
  };
  const safeCapabilities = (role) => {
    try { return opts.capabilitiesOf ? opts.capabilitiesOf(role) : null; } catch { readerThrew.push(`capabilitiesOf(${role})`); return null; }
  };
  const safeHash = (ref) => {
    try { return readInputHash(ref); } catch { readerThrew.push(`readInputHash(${ref})`); return null; }
  };

  if (!isObj(envelope)) {
    err(errors, 'bad-type', '', 'an envelope must be an object');
    return { valid: false, errors };
  }
  checkFields(errors, envelope, ENVELOPE_FIELDS, 'envelope');

  if (!isText(envelope.schemaVersion)) err(errors, 'missing-field', 'schemaVersion', 'schemaVersion is required');
  else if (!acceptedVersions.includes(envelope.schemaVersion)) err(errors, 'unsupported-schema-version', 'schemaVersion', `schema version ${envelope.schemaVersion} is not accepted (accepted: ${acceptedVersions.join(', ')})`);

  for (const field of ['runId', 'taskId', 'intent', 'requestedAction']) {
    if (envelope[field] === undefined) err(errors, 'missing-field', field, `${field} is required`);
    else if (!isText(envelope[field])) err(errors, 'empty-string', field, `${field} must be a non-empty string`);
  }

  // from / to
  if (!isObj(envelope.from)) err(errors, 'bad-type', 'from', 'from must be an object');
  else {
    checkFields(errors, envelope.from, FROM_FIELDS, 'from');
    if (!isText(envelope.from.role)) err(errors, 'empty-string', 'from.role', 'from.role must be a non-empty string');
    if (!isText(envelope.from.brainId)) err(errors, 'empty-string', 'from.brainId', 'from.brainId must be a non-empty string');
    if (!isText(envelope.from.version)) err(errors, 'empty-string', 'from.version', 'from.version must be a non-empty string');
    if (!isText(envelope.from.checksum)) err(errors, 'empty-string', 'from.checksum', 'from.checksum must be a non-empty string');
    else {
      const known = safeResolve(String(envelope.from.brainId), String(envelope.from.version));
      if (!known) err(errors, 'unknown-brain', 'from', `brain ${String(envelope.from.brainId)}@${String(envelope.from.version)} does not resolve`);
      else if (known.checksum !== envelope.from.checksum) err(errors, 'checksum-mismatch', 'from.checksum', `checksum for ${String(envelope.from.brainId)}@${String(envelope.from.version)} does not match the registry`);
    }
  }

  let targetBrain = null;
  if (!isObj(envelope.to)) err(errors, 'bad-type', 'to', 'to must be an object');
  else {
    checkFields(errors, envelope.to, TO_FIELDS, 'to');
    if (!isText(envelope.to.role)) err(errors, 'empty-string', 'to.role', 'to.role must be a non-empty string');
    if (envelope.to.version !== undefined && envelope.to.brainId === undefined) err(errors, 'bad-field', 'to.version', 'to.version needs to.brainId to mean anything');
    if (envelope.to.brainId !== undefined) {
      if (!isText(envelope.to.brainId)) err(errors, 'empty-string', 'to.brainId', 'to.brainId must be a non-empty string when given');
      else {
        targetBrain = safeResolve(String(envelope.to.brainId), envelope.to.version === undefined ? undefined : String(envelope.to.version));
        if (!targetBrain) err(errors, 'unknown-brain', 'to', `brain ${String(envelope.to.brainId)} does not resolve`);
        else if (Array.isArray(targetBrain.roles) && !targetBrain.roles.includes(envelope.to.role)) err(errors, 'undeclared-role', 'to.role', `brain ${String(envelope.to.brainId)} does not declare role ${String(envelope.to.role)}`);
      }
    }
  }

  // inputs: every ref needs a hash, and the hash must match what the receiver would read
  if (!isObj(envelope.inputs)) err(errors, 'bad-type', 'inputs', 'inputs must be an object');
  else {
    checkFields(errors, envelope.inputs, INPUT_FIELDS, 'inputs');
    if (!Array.isArray(envelope.inputs.refs)) err(errors, 'bad-type', 'inputs.refs', 'inputs.refs must be an array');
    if (!isObj(envelope.inputs.hashes)) err(errors, 'bad-type', 'inputs.hashes', 'inputs.hashes must be an object');
    if (Array.isArray(envelope.inputs.refs) && isObj(envelope.inputs.hashes)) {
      const seenRefs = new Set();
      for (const ref of envelope.inputs.refs) {
        if (seenRefs.has(ref)) err(errors, 'duplicate-input-ref', 'inputs.refs', `${ref} is listed more than once, so a caller cannot tell which copy was hashed`);
        seenRefs.add(ref);
      }
      for (const key of Object.keys(envelope.inputs.hashes)) {
        if (!envelope.inputs.refs.includes(key)) err(errors, 'unknown-input-hash', `inputs.hashes.${key}`, `a hash was given for ${key}, which is not in inputs.refs`);
      }
      for (const ref of envelope.inputs.refs) {
        if (!isText(ref)) { err(errors, 'empty-string', 'inputs.refs', 'every input ref must be a non-empty string'); continue; }
        const declared = envelope.inputs.hashes[ref];
        if (!isText(declared)) { err(errors, 'missing-input-hash', `inputs.hashes.${ref}`, `input ${ref} has no hash`); continue; }
        // Fail closed: if the receiver cannot read the input, the handoff is refused. An unreadable input is not a pass
        // (review defect 2).
        const actual = safeHash(ref);
        if (actual === null || actual === undefined) err(errors, 'input-hash-unavailable', `inputs.hashes.${ref}`, `input ${ref} cannot be read here, so its hash cannot be checked`);
        else if (actual !== declared) err(errors, 'input-hash-mismatch', `inputs.hashes.${ref}`, `input ${ref} changed since the handoff was written`);
      }
    }
  }

  // constraints: scopes must be inside the parent's, budget must not exceed what is left
  if (!isObj(envelope.constraints)) err(errors, 'bad-type', 'constraints', 'constraints must be an object');
  else {
    checkFields(errors, envelope.constraints, CONSTRAINT_FIELDS, 'constraints');
    if (!Array.isArray(envelope.constraints.scopes)) err(errors, 'bad-type', 'constraints.scopes', 'constraints.scopes must be an array');
    if (!isObj(envelope.constraints.budget)) err(errors, 'bad-type', 'constraints.budget', 'constraints.budget must be an object');
    else {
      checkFields(errors, envelope.constraints.budget, BUDGET_FIELDS, 'constraints.budget');
      for (const key of Object.keys(envelope.constraints.budget)) {
        const v = envelope.constraints.budget[key];
        if (!Number.isFinite(v) || v < 0) err(errors, 'bad-type', `constraints.budget.${key}`, `constraints.budget.${key} must be a non-negative number`);
      }
    }
    const parent = opts.parent;
    if (isObj(parent)) {
      const parentScopes = Array.isArray(parent.constraints?.scopes) ? parent.constraints.scopes : [];
      for (const scope of Array.isArray(envelope.constraints.scopes) ? envelope.constraints.scopes : []) {
        if (!isText(scope)) { err(errors, 'empty-string', 'constraints.scopes', 'every scope must be a non-empty string'); continue; }
        if (!parentScopes.some((/** @type {string} */ p) => scopeWithin(p, scope))) err(errors, 'scope-widening', 'constraints.scopes', `scope ${scope} is wider than anything the parent held`);
      }
      const parentBudget = isObj(parent.constraints?.budget) ? parent.constraints.budget : {};
      if (isObj(envelope.constraints.budget)) {
        for (const key of Object.keys(envelope.constraints.budget)) {
          const limit = parentBudget[key];
          // Fail closed: a parent that never stated this budget cannot authorise any amount of it (review defect 4).
          if (!Number.isFinite(limit)) err(errors, 'budget-unknown', `constraints.budget.${key}`, `the parent never stated a ${key} budget, so ${envelope.constraints.budget[key]} cannot be authorised`);
          else if (envelope.constraints.budget[key] > limit) err(errors, 'budget-exceeded', `constraints.budget.${key}`, `budget ${key} ${envelope.constraints.budget[key]} exceeds the parent's remaining ${limit}`);
        }
      }
    }
  }

  // claims and evidence: separate, and evidence must be identifiable
  if (envelope.claims !== undefined) {
    if (!Array.isArray(envelope.claims)) err(errors, 'bad-type', 'claims', 'claims must be an array');
    else envelope.claims.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
      if (!isObj(c)) { err(errors, 'bad-type', `claims[${i}]`, 'every claim must be an object'); return; }
      checkFields(errors, c, CLAIM_FIELDS, `claims[${i}]`);
      if (!isText(c.text)) err(errors, 'empty-string', `claims[${i}].text`, 'a claim needs text');
    });
  }
  if (envelope.evidence !== undefined) {
    if (!Array.isArray(envelope.evidence)) err(errors, 'bad-type', 'evidence', 'evidence must be an array');
    else envelope.evidence.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
      if (!isObj(e)) { err(errors, 'bad-type', `evidence[${i}]`, 'every evidence entry must be an object'); return; }
      checkFields(errors, e, EVIDENCE_FIELDS, `evidence[${i}]`);
      if (!isText(e.kind)) err(errors, 'evidence-without-ref', `evidence[${i}].kind`, 'evidence needs a kind');
      if (!isText(e.ref)) err(errors, 'evidence-without-ref', `evidence[${i}].ref`, 'evidence needs a ref');
    });
  }
  if (envelope.openQuestions !== undefined) {
    if (!Array.isArray(envelope.openQuestions)) err(errors, 'bad-type', 'openQuestions', 'openQuestions must be an array');
    else envelope.openQuestions.forEach((/** @type {any} */ q, /** @type {number} */ i) => {
      if (!isObj(q)) { err(errors, 'bad-type', `openQuestions[${i}]`, 'every open question must be an object'); return; }
      checkFields(errors, q, OPEN_QUESTION_FIELDS, `openQuestions[${i}]`);
      if (!isText(q.text)) err(errors, 'empty-string', `openQuestions[${i}].text`, 'an open question needs text');
    });
  }

  // requestedAction must be something the target brain declares it can do
  if (isText(envelope.requestedAction)) {
    const caps = targetBrain && Array.isArray(targetBrain.capabilities)
      ? targetBrain.capabilities
      : (opts.capabilitiesOf ? safeCapabilities(String(envelope.to?.role)) : null);
    // Fail closed: if nobody can say what the target may do, the action is not authorised (review defect 3).
    if (!Array.isArray(caps)) err(errors, 'capability-unknown', 'requestedAction', `no capability list for the target, so ${envelope.requestedAction} cannot be authorised`);
    else if (!caps.includes(envelope.requestedAction)) err(errors, 'action-outside-capabilities', 'requestedAction', `requestedAction ${envelope.requestedAction} is not a declared capability of the target`);
  }

  // A reader that threw is a refusal with its own code, reported with everything else rather than replacing it.
  for (const what of readerThrew) err(errors, 'reader-threw', what, `${what} threw instead of answering, so the check it feeds cannot pass`);
  return { valid: errors.length === 0, errors };
}
