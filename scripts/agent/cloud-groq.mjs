// The second free provider, as a model function the loop can call the same way it calls the Gemini one.
//
// Measured on 2026-12-15, same ten-call probe on both: Gemini answered ten calls with a 48.5 s median and a 116.2 s worst
// case, and one attempt in two died at the first call with HTTP 503. Groq answered ten calls with a 1.1 s median and a 6.9 s
// worst case. Groq's limit is tokens per minute rather than requests per day: unpaced, a growing conversation hits it at about
// the sixth call and the provider answers HTTP 429.
//
// So a 429 here is not a refusal, it is a window: wait the time the provider names and try again, a bounded number of times,
// and if it is still refusing, throw so the caller can hand the row to the other provider instead of dying on it.
//
// The key is never in a URL, never in a log and never in a file in the repository: it travels in one header.
export const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODELS = Object.freeze(['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);

// A reasoning model spends output tokens before it writes anything, and gpt-oss spent 1003 of a 1200-token cap thinking on
// this task, so the cap is the one the row already uses for Gemini rather than the provider's default.
export const GROQ_MAX_TOKENS = 8192;

/** The wait a 429 asks for, from the header when it is there and from the provider's own sentence when it is not. */
export function retryAfterMs(headers, message, fallbackMs = 20000) {
  const header = headers && typeof headers.get === 'function' ? headers.get('retry-after') : (headers && headers['retry-after']);
  if (header != null && String(header).trim() !== '') {
    const secs = Number(String(header).trim());
    if (Number.isFinite(secs) && secs >= 0) return clampWait(secs * 1000);
  }
  const m = /try again in\s+([0-9.]+)\s*(ms|s|m|h)?/i.exec(String(message || ''));
  if (m) {
    const n = Number(m[1]);
    const unit = (m[2] || 's').toLowerCase();
    const ms = unit === 'ms' ? n : unit === 'm' ? n * 60000 : unit === 'h' ? n * 3600000 : n * 1000;
    if (Number.isFinite(ms)) return clampWait(ms);
  }
  return clampWait(fallbackMs);
}

// Never wait so little that the retry is pointless, and never so long that the row is parked: the row's own wall clock is
// the thing that decides whether waiting is worth it.
function clampWait(ms) {
  return Math.max(1000, Math.min(60000, Math.round(ms)));
}

/**
 * A model function backed by Groq's OpenAI-compatible endpoint.
 * @param {{apiKey: string, model?: string, fetchImpl?: typeof fetch, timeoutMs?: number, maxRetries?: number,
 *   sleep?: (ms: number) => Promise<void>, maxTokens?: number}} options
 */
export function makeGroqModel({ apiKey, model = GROQ_MODELS[0], fetchImpl = fetch, timeoutMs = 120000, maxRetries = 3, sleep, maxTokens = GROQ_MAX_TOKENS } = {}) {
  if (!apiKey) throw new Error('the Groq model needs a key: set GROQ_API_KEY on the job that runs it');
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const usage = { calls: 0, prompt_tokens: 0, output_tokens: 0, thinking_tokens: 0, total_tokens: 0, retries: 0, waited_ms: 0 };
  const finishes = {};
  let lastFinish = 'UNKNOWN';
  let chosen = null;
  let lastWait = 0;

  const fn = async (messages) => {
    const body = {
      model,
      messages: (messages || []).map((m) => ({ role: m.role, content: String(m.content == null ? '' : m.content) })),
      max_tokens: maxTokens,
      temperature: 0,
    };
    for (let attempt = 0; ; attempt++) {
      let r;
      try {
        r = await fetchImpl(GROQ_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const cause = e && e.cause && (e.cause.code || e.cause.message);
        throw new Error('the request to ' + model + ' did not complete: ' + String((e && e.message) || e)
          + (cause ? ' [' + cause + ']' : '') + ' - a transport failure, so this says nothing about the quota or the model name');
      }
      if (r && r.status === 429) {
        const raw = await readText(r);
        const message = errorMessage(raw);
        if (attempt >= maxRetries) {
          throw new Error('the Groq model answered HTTP 429 ' + (maxRetries + 1) + ' time(s) and the retries are spent: ' + message);
        }
        const ms = retryAfterMs(r.headers, message);
        lastWait = ms;
        usage.retries += 1;
        usage.waited_ms += ms;
        await wait(ms);
        continue;
      }
      if (!r || !r.ok) {
        const message = errorMessage(await readText(r || {}));
        throw new Error('the cloud model answered HTTP ' + ((r && r.status) || 'nothing') + (message ? ': ' + message : ''));
      }
      const j = await r.json();
      const u = (j && j.usage) || {};
      usage.calls += 1;
      usage.prompt_tokens += Number(u.prompt_tokens || 0);
      usage.output_tokens += Number(u.completion_tokens || 0);
      usage.thinking_tokens += Number((u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0);
      usage.total_tokens += Number(u.total_tokens || 0);
      const choice = (j && j.choices && j.choices[0]) || {};
      lastFinish = String(choice.finish_reason || 'UNKNOWN');
      finishes[lastFinish] = (finishes[lastFinish] || 0) + 1;
      chosen = model;
      return String((choice.message && choice.message.content) || '');
    }
  };
  fn.usage = () => ({ ...usage, finish_reasons: { ...finishes } });
  fn.lastFinish = () => lastFinish;
  fn.model = () => chosen;
  fn.lastWaitMs = () => lastWait;
  fn.provider = () => 'groq';
  return fn;
}

async function readText(r) {
  try { return typeof r.text === 'function' ? await r.text() : ''; } catch { return ''; }
}

function errorMessage(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return String((parsed && parsed.error && (parsed.error.message || parsed.error)) || '');
  } catch { return String(raw || '').slice(0, 300); }
}
