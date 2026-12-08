// The page talks to Ollama through the OpenAI-compatible endpoint (http://localhost:11434/v1). That endpoint cannot carry a
// context window and does not report why an answer stopped, so the app cannot state the window it asked for and cannot tell
// a finished answer from one the window cut in half. Ollama's own /api/chat takes both: options.num_ctx sets the window,
// options.num_predict caps the output, and the last streamed line carries done_reason, which is 'length' when the model ran
// out of room instead of finishing.
//
// What this proves: the request states its window and its cap, and a caller can read the one field that says the answer was
// cut. What it does NOT prove: that the window is big enough for a given model and machine, or that a model which fits
// produces correct code. Those are measured, not asserted here.

/** Ollama's native chat path. */
export const NATIVE_PATH = '/api/chat';

/** A window big enough for this app's system prompt plus a real file, and an output cap that leaves room inside it. */
export const DEFAULT_NUM_CTX = 8192;
export const DEFAULT_NUM_PREDICT = 4096;
export const DEFAULT_TEMPERATURE = 0.4;
/** The biggest window this app will ask a local model for, whatever the model declares. */
export const MAX_NUM_CTX = 32768;
/** The biggest output cap this app will ask for: a whole file plus the two-line explanation. */
export const MAX_NUM_PREDICT = 8192;
/** The smallest window worth asking for: below this the system prompt and one file do not both fit. */
export const MIN_NUM_CTX = 2048;
/** Windows are rounded down to this step, so the number the app asks for is one a person can read and compare. */
export const NUM_CTX_STEP = 1024;
/** The share of a machine's total memory this app will plan on using. The rest is the OS, the browser and the daemon's own
 * working set. Total, not free-at-this-moment: a model load evicts page cache, so free-now understates what a box can give
 * (a 7B was measured holding 5.07 GB on an 8 GB machine with a browser open). */
export const MEMORY_USABLE_FRACTION = 0.8;
/** The compute buffer, tokenizer and allocator overhead on top of the weight file: Ollama's own loaded size runs above it. */
export const WEIGHT_OVERHEAD_BYTES_FACTOR = 1.1;
/** Ollama keeps its KV cache in f16 unless a machine is told otherwise, so two bytes per element. */
export const KV_BYTES_PER_ELEMENT = 2;

/**
 * How many bytes one token of KV cache costs this model, from the shape the daemon reports in /api/show model_info:
 * block_count, attention.head_count, attention.head_count_kv, embedding_length, and attention.key_length when the model
 * declares it. Keys are architecture-prefixed (qwen2.block_count, llama.block_count), so they are matched by suffix and the
 * same code works for any family. Anything missing returns null: half a shape is not a number, and a guess here is a guess
 * about whether a machine can load the model at all.
 * @param {any} modelInfo
 * @returns {number|null} bytes per token, or null when the metadata does not say
 */
export function kvBytesPerToken(modelInfo) {
  const info = modelInfo && typeof modelInfo === 'object' ? modelInfo : null;
  if (!info) return null;
  const field = (suffix) => {
    const key = Object.keys(info).find((k) => k.toLowerCase().endsWith('.' + suffix));
    return key ? positive(info[key], null) : null;
  };
  const blocks = field('block_count');
  const heads = field('attention.head_count');
  const kvHeads = field('attention.head_count_kv') === null ? heads : field('attention.head_count_kv');
  const embedding = field('embedding_length');
  const declaredKeyLength = field('attention.key_length');
  const headDim = declaredKeyLength === null ? (heads && embedding ? Math.round(embedding / heads) : null) : declaredKeyLength;
  if (!blocks || !kvHeads || !headDim) return null;
  return 2 * kvHeads * headDim * KV_BYTES_PER_ELEMENT * blocks;
}

/**
 * The window and the output cap for one model, from what the daemon declares for it and from what the machine can hold.
 *
 * The declaration sets the ceiling: a model that declares 32768 gets 32768, a 128k model is capped at MAX_NUM_CTX. Memory
 * then sets a second, lower ceiling, and only when all three numbers are known: the weight file's size, the KV bytes one
 * token costs (kvBytesPerToken), and the machine's total memory. The window it can afford is what is left of
 * MEMORY_USABLE_FRACTION of the machine after the weights and WEIGHT_OVERHEAD_BYTES_FACTOR, divided by the KV cost per
 * token, rounded down to NUM_CTX_STEP and never below MIN_NUM_CTX. The answer never goes up, only down, and a machine
 * number that is missing or not a number leaves the old rule exactly as it was.
 *
 * Why it degrades instead of refusing: a smaller window is a working app that writes a shorter file, and the existing 500
 * fallback (fallbackNumCtx) still covers a daemon that cannot allocate even that. A refusal here would be the app declining
 * to try on a machine that might well have done it.
 * @param {{declaredContext?: unknown, modelBytes?: unknown, kvPerTokenBytes?: unknown, totalBytes?: unknown}} [input]
 * @returns {{numCtx: number, numPredict: number, capped: boolean, source: 'declared'|'default', declared: number|null,
 *   memoryCapped?: boolean, memoryNumCtx?: number, usableBytes?: number, requiredBytes?: number}}
 */
export function limitsForModel(input = {}) {
  const i = /** @type {any} */ (input || {});
  const declared = positive(i.declaredContext, null);
  const base = declared === null
    ? { numCtx: DEFAULT_NUM_CTX, numPredict: DEFAULT_NUM_PREDICT, capped: false, source: /** @type {const} */ ('default'), declared: null }
    : (() => {
      const numCtx = Math.min(declared, MAX_NUM_CTX);
      return { numCtx, numPredict: Math.min(MAX_NUM_PREDICT, Math.max(256, Math.floor(numCtx / 4))), capped: declared > MAX_NUM_CTX, source: /** @type {const} */ ('declared'), declared };
    })();

  const modelBytes = positive(i.modelBytes, null);
  const kvPerTokenBytes = positive(i.kvPerTokenBytes, null);
  const totalBytes = positive(i.totalBytes, null);
  if (modelBytes === null || kvPerTokenBytes === null || totalBytes === null) return Object.freeze(base);

  const usableBytes = Math.floor(totalBytes * MEMORY_USABLE_FRACTION);
  const weights = Math.ceil(modelBytes * WEIGHT_OVERHEAD_BYTES_FACTOR);
  const kvBudget = usableBytes - weights;
  const affordable = kvBudget > 0 ? Math.floor(kvBudget / kvPerTokenBytes) : 0;
  const memoryNumCtx = Math.max(MIN_NUM_CTX, Math.min(MAX_NUM_CTX, Math.floor(affordable / NUM_CTX_STEP) * NUM_CTX_STEP));
  const numCtx = Math.min(base.numCtx, memoryNumCtx);
  const numPredict = Math.min(base.numPredict, Math.max(256, Math.floor(numCtx / 4)));
  return Object.freeze({
    numCtx,
    numPredict,
    capped: base.capped,
    source: base.source,
    declared: base.declared,
    memoryCapped: numCtx < base.numCtx,
    memoryNumCtx,
    usableBytes,
    requiredBytes: weights + numCtx * kvPerTokenBytes,
  });
}

/**
 * The native base URL for a configured endpoint: `http://host:11434/v1` becomes `http://host:11434`, and a base that has no
 * `/v1` is returned without a trailing slash. Nothing else about the URL is rewritten.
 * @param {string} url @returns {string}
 */
export function nativeBaseUrl(url) {
  const text = String(url == null ? '' : url).trim().replace(/\/+$/, '');
  return text.replace(/\/v1$/, '');
}

/**
 * The window to retry with when a local model answers 500 on the first request, or null to give up.
 * A window above the app's default is the one part of the request a small machine may not be able to allocate, so it is
 * the one part this gives back: once, only for a 500 (the shape of a load failure), never for a rejected request or a
 * network error, and never to a window larger than the one asked for.
 * @param {{status?: unknown, requestedCtx?: unknown, alreadyRetried?: unknown}} [input]
 * @returns {number|null}
 */
export function fallbackNumCtx(input = {}) {
  const i = /** @type {any} */ (input || {});
  if (Number(i.status) !== 500) return null;
  if (i.alreadyRetried) return null;
  const requested = positive(i.requestedCtx, null);
  if (requested === null || requested <= DEFAULT_NUM_CTX) return null;
  return DEFAULT_NUM_CTX;
}

const positive = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
};

/**
 * The body for `POST <nativeBase>/api/chat`. The window and the output cap are always sent: a request that leaves them to the
 * daemon is the one whose answer nobody can explain afterwards.
 * @param {{model?: string, messages?: any[], numCtx?: number, numPredict?: number, temperature?: number, keepAlive?: string}} [input]
 * @returns {{model: string, messages: any[], stream: boolean, options: {temperature: number, num_ctx: number, num_predict: number}, keep_alive?: string}}
 */
export function nativeChatBody(input = {}) {
  const i = /** @type {any} */ (input || {});
  const temperature = Number.isFinite(Number(i.temperature)) ? Number(i.temperature) : DEFAULT_TEMPERATURE;
  const body = {
    model: String(i.model == null ? '' : i.model),
    messages: Array.isArray(i.messages) ? i.messages : [],
    stream: true,
    options: {
      temperature,
      num_ctx: positive(i.numCtx, DEFAULT_NUM_CTX),
      num_predict: positive(i.numPredict, DEFAULT_NUM_PREDICT),
    },
  };
  if (typeof i.keepAlive === 'string' && i.keepAlive) body.keep_alive = i.keepAlive;
  return body;
}

/**
 * One newline-delimited line from the native stream, or null for a blank or unparseable line. The text is what the model
 * added; done/doneReason/promptTokens/outputTokens are only meaningful on the last line, and are null before it.
 * @param {string} line
 * @returns {{text: string, done: boolean, doneReason: string|null, promptTokens: number|null, outputTokens: number|null}|null}
 */
export function readNativeLine(line) {
  const text = String(line == null ? '' : line).trim();
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const message = parsed.message && typeof parsed.message === 'object' ? parsed.message : {};
  const done = parsed.done === true;
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
  return {
    text: typeof message.content === 'string' ? message.content : '',
    done,
    doneReason: done && typeof parsed.done_reason === 'string' && parsed.done_reason ? parsed.done_reason : null,
    promptTokens: done ? num(parsed.prompt_eval_count) : null,
    outputTokens: done ? num(parsed.eval_count) : null,
  };
}

/**
 * Whether a stop reason means the answer ran out of room rather than finishing. Only 'length' does; every other value,
 * including a missing one, is not evidence of a cut.
 * @param {string|null|undefined} doneReason @returns {boolean}
 */
export function wasCutOff(doneReason) {
  return doneReason === 'length';
}
