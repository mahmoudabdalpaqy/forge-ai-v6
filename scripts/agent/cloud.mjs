// The cloud half of the hybrid. Mahmoud chose hybrid so that a stall on the small local model does not end the build: when the
// loop has run out of its own moves, the same row continues on a free cloud model with the local model's trace as context.
//
// The key is never in a URL, never in a log and never in a file in the repository: it travels in one header, and this module
// is the only place that reads it.
//   const model = makeGeminiModel({ apiKey: process.env.GEMINI_API_KEY })
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

// Pure: our message list to the shape Gemini takes. The system prompt is not a turn there, it is systemInstruction.
export function toGemini(messages) {
  const system = (messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = (messages || [])
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content == null ? '' : m.content) }] }));
  return system ? { systemInstruction: { parts: [{ text: system }] }, contents } : { contents };
}

// The model names the cloud half tries, in order, and the date those answers were checked against a live free-tier key.
// Google closes names to new keys without warning: on 2026-12-10 a fresh key got HTTP 404 "no longer available to new
// users" for gemini-2.0-flash and gemini-2.5-flash, while the three below answered. So the default is a list tried in
// order rather than one string that can die under us, a run reports the name that actually answered, and when every
// name is dead the error carries the provider's own sentence instead of a bare status code.
// docs/MODEL_AVAILABILITY.md records the probe.
export const CLOUD_MODELS = Object.freeze(['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
export const CLOUD_MODELS_CHECKED_ON = '2026-12-10';

// What the key can actually use, asked of the provider rather than assumed: GET /v1beta/models, keep the names that
// support generateContent, and order the preferred free names first with every other live name after them. A rename or
// a new model is then a data change, and the fixed list above is only the fallback for when the list cannot be read.
export const CLOUD_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

// Gemini 3 reasons before it answers and those thinking tokens come out of maxOutputTokens: the 2026-12-12 row spent 12,320
// thinking tokens against 934 of real output, and one answer hit the cap while thinking and came back with no text at all.
// Google's own guidance is to lower thinking_level rather than the cap, so it was measured rather than assumed: with LOW,
// three direct calls came back in 16-24 s with zero thinking tokens and a 16-18k-character write_file answer whose JSON was
// invalid every time (parseAction returned null on all three). At the model's default level the same shape of answer parses.
// So no thinking level is sent unless a caller asks for one: the knob exists to retest the trade, not to save tokens today.
export const THINKING_LEVELS = Object.freeze(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);

// thinking_level is a Gemini 3-and-later parameter: Google's doc says a request that carries it on 2.5 or earlier fails, and
// the model list this adapter reads can hand back an older name, so the field is only added for a name that is 3 or above.
export function thinkingFor(name, level) {
  if (!level) return null;
  const m = /^gemini-(\d+)/.exec(String(name || ''));
  if (!m || Number(m[1]) < 3) return null;
  return { thinkingLevel: THINKING_LEVELS.includes(level) ? level : 'MEDIUM' };
}

export function orderCloudModels(names) {
  const live = (Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n);
  const preferred = CLOUD_MODELS.filter((n) => live.includes(n));
  return preferred.concat(live.filter((n) => !preferred.includes(n)));
}

export async function listCloudModels(opts = {}) {
  const { apiKey, fetchImpl = fetch, pageSize = 200 } = opts;
  if (!apiKey) throw new Error('listing models needs a key: set GEMINI_API_KEY on the job that runs it');
  const r = await fetchImpl(CLOUD_MODELS_URL + '?pageSize=' + pageSize, { headers: { 'x-goog-api-key': apiKey } });
  if (!r || !r.ok) throw new Error('the model list answered HTTP ' + (r ? r.status : 'nothing'));
  const j = await r.json();
  const names = (j && Array.isArray(j.models) ? j.models : [])
    .filter((m) => m && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => String((m && m.name) || '').replace(/^models\//, ''));
  const ordered = orderCloudModels(names);
  if (!ordered.length) throw new Error('the model list had no model that supports generateContent');
  return ordered;
}

/**
 * @param {{ apiKey?: string, model?: string, models?: string[], fetchImpl?: any, maxOutputTokens?: number, temperature?: number, thinkingLevel?: string }} [opts]
 */
export function makeGeminiModel(opts = {}) {
  // 8192, not 2048: on 2026-12-12 a row died because the answer that had to write a whole file hit the old cap and came back
  // with finishReason MAX_TOKENS and no text at all. The cap costs nothing until it is used - output is billed per token
  // produced - so the only thing a small cap buys is a truncated answer.
  const { apiKey, model, fetchImpl = fetch, maxOutputTokens = 8192, temperature = 0, timeoutMs = 120000 } = opts;

  if (!apiKey) throw new Error('the cloud model needs a key: set GEMINI_API_KEY on the job that runs it');
  // Resolved once, on the first call: an explicit --cloud-model wins, then the provider's own list, then the fixed
  // candidates. A list that cannot be read is not fatal - the run still has names to try.
  let candidates = null;
  const resolveCandidates = async () => {
    if (candidates) return candidates;
    if (Array.isArray(opts.models) && opts.models.length) candidates = opts.models.slice();
    else if (model) candidates = [String(model)];
    else {
      try { candidates = await listCloudModels({ apiKey, fetchImpl }); }
      catch { candidates = CLOUD_MODELS.slice(); }
    }
    return candidates;
  };
  const usage = { calls: 0, prompt_tokens: 0, output_tokens: 0, thinking_tokens: 0, total_tokens: 0 };
  // The provider's own verdict on each answer. A row on 2026-12-11 spent 3 of its 7 calls on replies that held no action and
  // could not say why; the finish reason is what separates "cut off at the token cap" from "the model never answered in text".
  const finishes = {};
  /** @type {string|null} */
  let lastFinish = null;
  /** @type {string|null} */
  let chosen = null;
  /** @type {{ name: string, status: number, message: string }[]} */
  const dead = [];
  const providerMessage = async (r) => {
    let raw = '';
    try { raw = typeof r.text === 'function' ? await r.text() : ''; } catch { raw = ''; }
    try {
      const parsed = JSON.parse(raw || '{}');
      return String((parsed && parsed.error && parsed.error.message) || '');
    } catch { return ''; }
  };
  const fn = async (messages) => {
    const order = chosen ? [chosen] : await resolveCandidates();
    for (const name of order) {
      const generationConfig = { maxOutputTokens, temperature };
      const think = thinkingFor(name, opts.thinkingLevel);
      if (think) generationConfig.thinkingConfig = think;
      const body = { ...toGemini(messages), generationConfig };
      // A connection that dies mid-request is not a refusal, and reporting it as one sends the reader looking for a quota
      // problem that is not there. Measured 2026-12-12: four VPN row attempts stopped at the first call with nothing but
      // "fetch failed", while the provider was in fact throttling and answering HTTP 429 to the probes.
      let r;
      try {
        r = await fetchImpl(GEMINI_URL + encodeURIComponent(name) + ':generateContent', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const cause = e && e.cause && (e.cause.code || e.cause.message);
        throw new Error('the request to ' + name + ' did not complete: ' + String((e && e.message) || e)
          + (cause ? ' [' + cause + ']' : '') + ' - a transport failure, so this says nothing about the quota or the model name');
      }
      if (!r || !r.ok) {
        const status = Number(r && r.status) || 0;
        const message = await providerMessage(r || {});
        // A dead name is the provider's 404, or its own sentence saying the name is gone. Anything else (a quota
        // refusal, a server error) is that thing and is reported as itself, not retried down the list.
        const deadName = status === 404 || /no longer available|not found|does not exist/i.test(message);
        if (deadName) { dead.push({ name, status, message }); continue; }
        throw new Error('the cloud model answered HTTP ' + (status || 'nothing') + (message ? ': ' + message : ''));
      }
      const j = await r.json();
      const u = (j && j.usageMetadata) || {};
      usage.calls += 1;
      usage.prompt_tokens += Number(u.promptTokenCount || 0);
      usage.output_tokens += Number(u.candidatesTokenCount || 0);
      // Thinking is billed and counted against the cap, so it belongs in the record next to the answer it paid for.
      usage.thinking_tokens += Number(u.thoughtsTokenCount || 0);
      usage.total_tokens += Number(u.totalTokenCount || 0);
      const cand = (j && j.candidates && j.candidates[0]) || {};
      const parts = (cand.content && cand.content.parts) || [];
      const text = parts.map((p) => p.text || '').join('');
      lastFinish = String(cand.finishReason || 'UNKNOWN');
      finishes[lastFinish] = (finishes[lastFinish] || 0) + 1;
      // An answer with no text is a bad sample, not the end of the row: the loop asks once more and, if it stays empty, records
      // the finish reason on the step. Ending the row here is what turned one truncated answer into a failed row on 2026-12-12.
      chosen = name;
      return text;
    }
    const named = dead.map((d) => `${d.name} (HTTP ${d.status || 'no status'}${d.message ? ': ' + d.message : ''})`).join('; ');
    throw new Error('this model name is dead and no fallback answered: ' + named
      + ' - the provider\'s own message names a live model; pass --cloud-model or set FORGE_CLOUD_MODEL. '
      + 'The names that answered on ' + CLOUD_MODELS_CHECKED_ON + ': ' + CLOUD_MODELS.join(', '));
  };
  // What the run cost, counted from the API's own usage metadata rather than estimated from characters.
  fn.usage = () => ({ ...usage, finish_reasons: { ...finishes } });
  // The finish reason of the answer just returned, for a caller that has to explain a reply it could not use.
  fn.lastFinish = () => lastFinish;
  // Which name actually answered, so a row reports the model it ran on rather than the one it asked for.
  fn.model = () => chosen;
  fn.dead = () => dead.slice();
  return fn;
}
