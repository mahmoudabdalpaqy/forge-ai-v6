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

export function makeGeminiModel({ apiKey, model = 'gemini-2.0-flash', fetchImpl = fetch, maxOutputTokens = 2048, temperature = 0 }) {
  if (!apiKey) throw new Error('the cloud model needs a key: set GEMINI_API_KEY on the job that runs it');
  const usage = { calls: 0, prompt_tokens: 0, output_tokens: 0, total_tokens: 0 };
  const fn = async (messages) => {
    const body = { ...toGemini(messages), generationConfig: { maxOutputTokens, temperature } };
    const r = await fetchImpl(GEMINI_URL + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
    });
    if (!r || !r.ok) throw new Error('the cloud model answered HTTP ' + (r ? r.status : 'nothing'));
    const j = await r.json();
    const u = (j && j.usageMetadata) || {};
    usage.calls += 1;
    usage.prompt_tokens += Number(u.promptTokenCount || 0);
    usage.output_tokens += Number(u.candidatesTokenCount || 0);
    usage.total_tokens += Number(u.totalTokenCount || 0);
    const parts = (j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    const text = parts.map((p) => p.text || '').join('');
    if (!text) throw new Error('the cloud model returned no text');
    return text;
  };
  // What the run cost, counted from the API's own usage metadata rather than estimated from characters.
  fn.usage = () => ({ ...usage });
  return fn;
}
