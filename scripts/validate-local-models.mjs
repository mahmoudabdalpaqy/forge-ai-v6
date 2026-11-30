#!/usr/bin/env node
// scripts/validate-local-models.mjs
// Real local model endpoint validator for Forge AI Phase 4.
// Connects directly over HTTP to Ollama, LM Studio, or local OpenAI-compatible servers.
// Never uses mocks; clearly reports NOT_RUNNING / PENDING when no local daemon is active.

const ENDPOINTS = [
  { id: 'ollama', baseUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434/v1' },
  { id: 'lmstudio', baseUrl: process.env.LMSTUDIO_URL || 'http://127.0.0.1:1234/v1' },
  { id: 'openai-local', baseUrl: process.env.OPENAI_LOCAL_URL || 'http://127.0.0.1:8080/v1' },
];

const TIMEOUT_MS = Number(process.env.MODEL_PROBE_TIMEOUT_MS || 2500);
const strict = process.argv.includes('--strict');
const jsonOut = process.argv.includes('--json');

async function probeEndpoint(ep) {
  const started = Date.now();
  const modelsUrl = ep.baseUrl.replace(/\/+$/, '') + '/models';
  const entry = {
    providerId: ep.id,
    baseUrl: ep.baseUrl,
    reachable: false,
    models: [],
    pingOk: false,
    pingModel: null,
    pingLatencyMs: null,
    status: 'NOT_RUNNING',
    error: null,
  };

  try {
    const res = await fetch(modelsUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      entry.status = 'HTTP_ERROR';
      entry.error = `HTTP ${res.status}`;
      return entry;
    }
    entry.reachable = true;
    let data;
    try {
      data = await res.json();
    } catch {
      entry.status = 'INVALID_JSON_RESPONSE';
      entry.error = 'Server responded with non-JSON body (not an OpenAI-compatible model endpoint).';
      return entry;
    }
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    entry.models = list.map(m => (typeof m === 'string' ? m : m?.id || m?.name)).filter(Boolean);

    if (!entry.models.length) {
      entry.status = 'REACHABLE_NO_MODELS';
      return entry;
    }

    const pingModel = entry.models[0];
    const chatUrl = ep.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const pingStart = Date.now();
    const pingRes = await fetch(chatUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: pingModel,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        temperature: 0,
        max_tokens: 16,
      }),
      signal: AbortSignal.timeout(Math.max(TIMEOUT_MS, 6000)),
    });
    entry.pingLatencyMs = Date.now() - pingStart;

    if (!pingRes.ok) {
      entry.status = 'PING_HTTP_ERROR';
      entry.error = `Ping HTTP ${pingRes.status}`;
      return entry;
    }
    const pingJson = await pingRes.json();
    const content = pingJson?.choices?.[0]?.message?.content ?? pingJson?.response ?? '';
    entry.pingModel = pingModel;
    entry.pingOk = Boolean(String(content).trim().length > 0);
    entry.status = entry.pingOk ? 'CONNECTED_AND_VERIFIED' : 'EMPTY_COMPLETION';
    return entry;
  } catch (err) {
    entry.pingLatencyMs = Date.now() - started;
    entry.error = err && err.message ? err.message : String(err);
    entry.status = /abort|timeout/i.test(entry.error) ? 'TIMEOUT' : 'NOT_RUNNING';
    return entry;
  }
}

const results = [];
for (const ep of ENDPOINTS) {
  results.push(await probeEndpoint(ep));
}

const connected = results.filter(r => r.status === 'CONNECTED_AND_VERIFIED');
const summary = {
  checkedAt: new Date().toISOString(),
  overallStatus: connected.length > 0 ? 'LIVE_LOCAL_MODEL_VERIFIED' : 'PENDING_NO_LOCAL_DAEMON',
  connectedCount: connected.length,
  totalChecked: results.length,
  results,
};

if (jsonOut) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`Forge Local Model Validation (${summary.checkedAt})`);
  for (const r of results) {
    console.log(
      `- ${r.providerId} (${r.baseUrl}): ${r.status}` +
      (r.models.length ? ` | models=[${r.models.slice(0, 5).join(', ')}]` : '') +
      (r.pingOk ? ` | ping=${r.pingModel} (${r.pingLatencyMs}ms)` : '') +
      (r.error ? ` | error=${r.error}` : '')
    );
  }
  console.log(`Overall: ${summary.overallStatus}`);
}

if (strict && connected.length === 0) {
  process.exit(2);
}
