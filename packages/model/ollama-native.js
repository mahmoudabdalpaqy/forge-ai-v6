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

/**
 * The native base URL for a configured endpoint: `http://host:11434/v1` becomes `http://host:11434`, and a base that has no
 * `/v1` is returned without a trailing slash. Nothing else about the URL is rewritten.
 * @param {string} url @returns {string}
 */
export function nativeBaseUrl(url) {
  const text = String(url == null ? '' : url).trim().replace(/\/+$/, '');
  return text.replace(/\/v1$/, '');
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
