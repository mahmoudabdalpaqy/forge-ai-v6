// P7 slice 4 (ADR-P7-04): model profiles, the labelled prompt estimate, the context budget and truncation detection.
// What this proves: a prompt over the profile's budget is refused as E_CONTEXT_BUDGET before any request body exists, the
// body tells the daemon what context it may use instead of letting it choose, and an answer whose reported prompt-token
// count falls short of the estimate by more than the stated tolerance is E_TRUNCATED (unverified), never served.
// What this does NOT prove: that the estimate is a token count. There is no tokenizer in this build. Every number this
// module computes is labelled an ESTIMATE, and the only exact count is the one the daemon reports back after the fact.

import { refused, unverified } from './contract.js';

/**
 * ESTIMATE ONLY (ADR-P7-04). Characters per token, per script band. The design states the Latin and CJK figures; the
 * third band is slice 4's addition: every other non-ASCII script - Arabic, Hebrew, Cyrillic, Devanagari - is denser than
 * Latin in current BPE vocabularies, so counting it as Latin under-counts a prompt by about 40% and a budget built on an
 * under-count truncates. An over-count refuses a prompt that would have fitted, which is visible and fixable; an
 * under-count cuts silently, which is what this slice exists to prevent. Emoji and other astral symbols land in this
 * band and are DENSER than 2.2 characters per token, so an emoji-heavy prompt is under-counted here - which is one of the
 * routes into the context-window check in checkTruncation(), where a prompt that filled the window is never called
 * complete.
 */
export const CHARS_PER_TOKEN = Object.freeze({ latin: 3.6, cjk: 1.8, other: 2.2 });
export const MESSAGE_OVERHEAD_TOKENS = 4;
export const REQUEST_OVERHEAD_TOKENS = 3;
export const TRUNCATION_TOLERANCE = 0.25;
export const ESTIMATE_LABEL = 'estimate';

/** The named default table. Small on purpose: a profile is data, and an entry is added only with evidence. */
export const PROFILE_TABLE = Object.freeze({
  'conservative-4k': Object.freeze({ contextWindow: 4096, maxOutput: 1024 }),
  // A coding answer has to be able to finish the file it is writing. Run 47639634452 measured the old default's cost: with
  // maxOutput 1024 the local model stopped mid-file at 2539 characters ("# Close" and nothing after it), so the program
  // Forge wrote could never run. 3072 output tokens holds the 60-line file (about 800 estimated tokens) and the two-line
  // Arabic explanation with room to spare; 8192 of window keeps a 5120-token prompt budget, above the 3072 the old entry
  // left. The window is the affordability decision, so it stays modest: the KV cache for a 7B model is about 0.06 GB per
  // 1000 tokens, so 8192 costs about 0.47 GB on top of the 4.68 GB the model itself holds.
  'coding-8k': Object.freeze({ contextWindow: 8192, maxOutput: 3072 }),
});
export const DEFAULT_PROFILE_ID = 'conservative-4k';
// The local gateway calls a model on the user's own machine with this entry: a file has to fit in one answer there, and the
// machine has to hold the context. A cloud model keeps DEFAULT_PROFILE_ID.
export const LOCAL_PROFILE_ID = 'coding-8k';

const ROLES = Object.freeze(['system', 'user', 'assistant', 'tool']);

/** @param {number} cp */
function isCjk(cp) {
  return (cp >= 0x2e80 && cp <= 0x9fff)   // CJK radicals, kana, unified ideographs
    || (cp >= 0xac00 && cp <= 0xd7af)     // Hangul syllables
    || (cp >= 0xf900 && cp <= 0xfaff)     // CJK compatibility ideographs
    || (cp >= 0x20000 && cp <= 0x2ffff);  // extension planes
}

/** @param {unknown} value @returns {number|null} */
function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The prompt-size ESTIMATE (never a tokenizer). A string, or a list of chat messages whose `content` is counted with the
 * per-message overhead the request will add.
 * @param {string|readonly {content?: unknown}[]} input
 * @returns {number}
 */
export function estimateTokens(input) {
  let texts;
  if (typeof input === 'string') texts = [input];
  // Content is stringified only for counting: planChatRequest rejects non-string content before this is reached, so
  // nothing is ever sent that was counted from an object (a {a:1} content would count as its 15-character JSON).
  else if (Array.isArray(input)) texts = input.map((m) => String((m && typeof m === 'object' ? m.content : '') ?? ''));
  else throw new Error('model profile: estimateTokens takes a string or a list of messages');
  let total = REQUEST_OVERHEAD_TOKENS;
  for (const text of texts) {
    let cjk = 0;
    let other = 0;
    let latin = 0;
    for (const ch of text) {
      const cp = /** @type {number} */ (ch.codePointAt(0));
      if (isCjk(cp)) cjk += 1;
      else if (cp > 0x7f) other += 1;
      else latin += 1;
    }
    total += MESSAGE_OVERHEAD_TOKENS
      + Math.ceil(cjk / CHARS_PER_TOKEN.cjk)
      + Math.ceil(other / CHARS_PER_TOKEN.other)
      + Math.ceil(latin / CHARS_PER_TOKEN.latin);
  }
  return total;
}

/** @param {unknown} value @param {string} what @returns {string} */
function requireText(value, what) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`model profile: ${what} is required`);
  return value;
}

/**
 * One field's value and where it came from: `measured` by the runtime, `declared` by the daemon, or `default` from the
 * named table. Nothing else is accepted, and a value that is not a positive number never becomes one.
 * @param {unknown} measuredValue @param {unknown} declaredValue @param {number} defaultValue @param {string} tableId
 */
function provenance(measuredValue, declaredValue, defaultValue, tableId) {
  const m = positiveNumber(measuredValue);
  if (m !== null) return Object.freeze({ value: m, source: 'measured' });
  const d = positiveNumber(declaredValue);
  if (d !== null) return Object.freeze({ value: d, source: 'declared' });
  return Object.freeze({ value: defaultValue, source: 'default', table: tableId });
}

/**
 * A flag (tools, streaming) is `declared` only when the daemon declared a boolean. Otherwise it is the table's `false`:
 * an undeclared capability is never upgraded to true here.
 * @param {any} capability @param {string} tableId
 */
function flag(capability, tableId) {
  if (capability && capability.source === 'declared' && typeof capability.value === 'boolean') {
    return Object.freeze({ value: capability.value, source: 'declared' });
  }
  return Object.freeze({ value: false, source: 'default', table: tableId });
}

/**
 * Resolve the profile the runtime will call a model with. The budget is the context window minus the output cap: the
 * prompt may use what is left, and nothing here ever cuts a prompt to fit.
 * @param {{modelId?: string, capabilities?: any, measured?: any, profileId?: string, aliases?: string[]}} [input]
 */
export function resolveProfile(input) {
  const f = input || {};
  const modelId = requireText(f.modelId, 'a model id').trim();
  const tableId = typeof f.profileId === 'string' && f.profileId.trim() ? f.profileId.trim() : DEFAULT_PROFILE_ID;
  const base = PROFILE_TABLE[tableId];
  if (!base) throw new Error(`model profile: unknown profile table entry ${tableId}`);
  const caps = f.capabilities && typeof f.capabilities === 'object' ? f.capabilities : {};
  const measured = f.measured && typeof f.measured === 'object' ? f.measured : {};
  const declaredValue = (field) => (caps[field] && caps[field].source === 'declared' ? caps[field].value : null);

  const contextWindow = provenance(measured.contextWindow, declaredValue('contextWindow'), base.contextWindow, tableId);
  const declaredOut = positiveNumber(declaredValue('maxOutput'));
  const maxOutput = provenance(
    measured.maxOutput,
    declaredOut,
    Math.max(1, Math.min(base.maxOutput, Math.floor(contextWindow.value / 4))),
    tableId,
  );
  // Slice 5, N1: a DECLARED output cap can eat the prompt. A cap above three quarters of the window is clamped to the
  // default quarter, and the clamp is recorded (`clampedFrom`), so a daemon cannot shrink the prompt budget to nothing
  // while a normal declared cap is left exactly as declared.
  let outputCap = maxOutput;
  if (maxOutput.value > contextWindow.value * 0.75) {
    outputCap = Object.freeze({
      value: Math.max(1, Math.floor(contextWindow.value / 4)),
      source: 'default',
      table: tableId,
      clampedFrom: Object.freeze({ value: maxOutput.value, source: maxOutput.source }),
    });
  }
  const budget = contextWindow.value - outputCap.value;
  if (budget <= 0) throw new Error('model profile: the output cap leaves no room for a prompt');

  const aliases = Object.freeze((Array.isArray(f.aliases) ? f.aliases : [])
    .filter((a) => typeof a === 'string' && a.trim() !== '')
    .map((a) => a.trim()));

  return Object.freeze({
    modelId,
    profileId: tableId,
    contextWindow,
    maxOutput: outputCap,
    tools: flag(caps.tools, tableId),
    streaming: flag(caps.streaming, tableId),
    budget,
    aliases,
  });
}

/**
 * A copy of the caller's messages, with no message dropped and nothing rewritten: the runtime has no truncation path.
 * @param {unknown} messages
 */
function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('model profile: at least one message is required');
  return Object.freeze(messages.map((m) => {
    const message = /** @type {any} */ (m || {});
    const role = requireText(message.role, 'a message role');
    if (!ROLES.includes(role)) throw new Error(`model profile: unknown message role ${role}`);
    if (typeof message.content !== 'string') throw new Error('model profile: a message needs string content');
    return Object.freeze({ role, content: message.content });
  }));
}

/**
 * Build the request body for a chat call, or refuse it as E_CONTEXT_BUDGET before any body exists. The profile's context
 * size is sent explicitly (Ollama `options.num_ctx`) and the output cap as `max_tokens`, so the daemon is told what it may
 * use instead of choosing for itself.
 * @param {{profile?: any, adapter?: string, messages?: any, stream?: boolean}} [input]
 */
export function planChatRequest(input) {
  const f = input || {};
  const profile = f.profile;
  const fieldValue = (field) => (field && typeof field.value === 'number' && Number.isFinite(field.value) && field.value > 0 ? field.value : null);
  const contextValue = profile ? fieldValue(profile.contextWindow) : null;
  const outputValue = profile ? fieldValue(profile.maxOutput) : null;
  if (!profile || !profile.modelId || contextValue === null || outputValue === null) {
    throw new Error('model profile: a resolved profile is required (contextWindow and maxOutput must carry a positive numeric value)');
  }
  const adapter = f.adapter === 'ollama' || f.adapter === 'lmstudio' ? f.adapter : null;
  if (!adapter) throw new Error('model profile: the adapter kind must be ollama or lmstudio');
  const messages = normalizeMessages(f.messages);
  const estimate = estimateTokens(messages);
  const budget = contextValue - outputValue;
  if (estimate > budget) {
    return refused('E_CONTEXT_BUDGET',
      `the prompt is an estimated ${estimate} tokens, over the ${budget} this profile allows (${profile.contextWindow.value} context minus ${profile.maxOutput.value} output); the runtime refuses rather than truncate`,
      { estimate, budget, contextWindow: contextValue, maxOutput: outputValue, profileId: profile.profileId, estimateLabel: ESTIMATE_LABEL });
  }
  const body = { model: profile.modelId, messages, stream: f.stream === true, max_tokens: outputValue };
  if (adapter === 'ollama') body.options = { num_ctx: contextValue };
  return Object.freeze({ ok: true, adapter, estimate, budget, estimateLabel: ESTIMATE_LABEL, body: Object.freeze(body) });
}

/** @param {any} usage @returns {number|null} the prompt tokens the daemon says it processed */
export function promptTokensFromUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  for (const key of ['prompt_tokens', 'prompt_eval_count']) {
    const n = usage[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/**
 * Truncation, detected after the fact from the daemon's own prompt-token count. A shortfall against the ESTIMATE beyond
 * the stated tolerance means the prompt was probably cut, so the answer is `unverified` E_TRUNCATED - never served. A
 * daemon that reports no count cannot be checked this way: that is E_NO_USAGE when the caller required the check.
 * @param {{estimate?: number, usage?: any, required?: boolean, contextWindow?: number}} [input]
 */
export function checkTruncation(input) {
  const f = input || {};
  const estimate = positiveNumber(f.estimate);
  if (estimate === null) throw new Error('model profile: an estimate is required to check truncation');
  const reported = promptTokensFromUsage(f.usage);
  if (reported === null) {
    if (f.required === true) {
      return unverified('E_NO_USAGE', 'the daemon reported no prompt-token count, so truncation cannot be checked', { estimate, estimateLabel: ESTIMATE_LABEL });
    }
    return Object.freeze({ ok: true, checked: false, estimate, reported: null });
  }
  const shortfall = (estimate - reported) / estimate;
  const contextWindow = positiveNumber(f.contextWindow);
  if (contextWindow !== null && reported >= contextWindow) {
    return unverified('E_TRUNCATED',
      `the daemon processed ${reported} prompt tokens against a ${contextWindow}-token context window: the prompt filled the window, so it was probably cut and the answer is not presented as complete`,
      { estimate, reported, shortfall, contextWindow, tolerance: TRUNCATION_TOLERANCE, estimateLabel: ESTIMATE_LABEL });
  }
  if (shortfall > TRUNCATION_TOLERANCE) {
    return unverified('E_TRUNCATED',
      `the daemon processed ${reported} prompt tokens against an estimated ${estimate}: a shortfall of ${Math.round(shortfall * 100)}%, beyond the ${Math.round(TRUNCATION_TOLERANCE * 100)}% tolerance, so the prompt was probably cut and the answer is not presented as complete`,
      { estimate, reported, shortfall, tolerance: TRUNCATION_TOLERANCE, estimateLabel: ESTIMATE_LABEL });
  }
  return Object.freeze({ ok: true, checked: true, estimate, reported, shortfall });
}

/**
 * The model that answered must be the model that was asked for, unless the profile declares that alias.
 * @param {{requestedModelId?: string, servedModelId?: string, aliases?: readonly string[]}} [input]
 */
export function checkModelIdentity(input) {
  const f = input || {};
  const requested = requireText(f.requestedModelId, 'the requested model id');
  const served = f.servedModelId;
  if (typeof served !== 'string' || served.trim() === '') {
    // The daemon answered without saying which model answered. That is neither a substitution nor a served result:
    // it is the table's E_NO_MODEL_ID (unverified), so slice 5 reports an honest "cannot tell" instead of a throw.
    return unverified('E_NO_MODEL_ID', 'the daemon answered without a model id, so the runtime cannot tell which model answered', { requestedModelId: requested });
  }
  if (requested === served) return Object.freeze({ ok: true, alias: false });
  const aliases = Array.isArray(f.aliases) ? f.aliases : [];
  if (aliases.includes(served)) return Object.freeze({ ok: true, alias: true });
  return refused('E_MODEL_MISMATCH', `asked for ${requested}, ${served} answered`, { requestedModelId: requested, servedModelId: served });
}
