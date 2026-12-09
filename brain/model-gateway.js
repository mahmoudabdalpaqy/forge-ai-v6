// brain/model-gateway.js
// Decoupled Model Gateway Foundation: Local-First adapters (Ollama, LM Studio, local OpenAI-compatible),
// optional Cloud adapter contracts, strict no-auto-fallback from local to paid/cloud without explicit consent,
// health checks, request/response normalization, timeout handling, and zero-secret leakage.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/model-gateway.js');

  const adapters = new Map();
  const healthStatus = new Map();

  function safeRedact(str) {
    try {
      return Forge.security.redactSecrets(String(str ?? ''));
    } catch {
      return String(str ?? '');
    }
  }

  function findEndpointForProvider(providerId) {
    const eps = Forge.state && Forge.state.cfg && Array.isArray(Forge.state.cfg.eps)
      ? Forge.state.cfg.eps
      : [];
    return eps.find(e => e && e.kind === providerId) || null;
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const externalSignal = options.signal;
    const ctrl = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    let timer = null;
    let abortedByTimeout = false;

    const onExternalAbort = () => {
      if (ctrl) ctrl.abort();
    };
    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      if (externalSignal.aborted) {
        if (ctrl) ctrl.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    if (ctrl && timeoutMs > 0) {
      timer = root.setTimeout(() => {
        abortedByTimeout = true;
        ctrl.abort();
      }, timeoutMs);
    }

    try {
      const fetchOpts = Object.assign({}, options);
      if (ctrl) fetchOpts.signal = ctrl.signal;
      return await root.fetch(url, fetchOpts);
    } catch (err) {
      if (abortedByTimeout) {
        const te = Forge.errors.normalizeError(new Error(`Request timed out after ${timeoutMs}ms`), 'MODEL_TIMEOUT', { url: safeRedact(url) });
        te.name = 'AbortError';
        throw te;
      }
      throw err;
    } finally {
      if (timer) root.clearTimeout(timer);
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  function validateAdapterContract(adapter) {
    if (!adapter || typeof adapter !== 'object') {
      throw new Forge.errors.ForgeError('INVALID_MODEL_ADAPTER', 'Model adapter must be an object.');
    }
    if (typeof adapter.providerId !== 'string' || !adapter.providerId.trim()) {
      throw new Forge.errors.ForgeError('INVALID_MODEL_ADAPTER', 'Adapter providerId is required.');
    }
    if (!['local', 'cloud'].includes(adapter.adapterType)) {
      throw new Forge.errors.ForgeError('INVALID_MODEL_ADAPTER', 'adapterType must be "local" or "cloud".');
    }
    if (typeof adapter.healthCheck !== 'function' || typeof adapter.invoke !== 'function') {
      throw new Forge.errors.ForgeError('INVALID_MODEL_ADAPTER', 'Adapter must implement healthCheck() and invoke().');
    }
  }

  function registerAdapter(adapter) {
    validateAdapterContract(adapter);
    const id = adapter.providerId.trim().toLowerCase();
    const entry = Object.assign({
      capabilities: ['chat'],
      streamingSupport: Boolean(adapter.stream),
      contextLimits: { maxInputTokens: 8192, maxOutputTokens: 2048 },
      isPaid: adapter.adapterType === 'cloud',
      requiresKey: adapter.adapterType === 'cloud',
      configuration: {},
      requestSchema: { type: 'object', required: ['messages'] },
      responseSchema: { type: 'object', required: ['content'] },
    }, adapter, { providerId: id });
    adapters.set(id, entry);
    if (!healthStatus.has(id)) {
      healthStatus.set(id, { available: false, checkedAt: 0, models: [], error: null });
    }
    return id;
  }

  function createOpenAiCompatibleLocalAdapter(providerId, defaultUrl, label) {
    return {
      providerId,
      displayName: label,
      adapterType: 'local',
      isPaid: false,
      requiresKey: false,
      capabilities: ['chat', 'code', 'streaming'],
      streamingSupport: true,
      contextLimits: { maxInputTokens: 32768, maxOutputTokens: 4096 },
      configuration: { baseUrl: defaultUrl },
      async healthCheck(config = {}) {
        const ep = findEndpointForProvider(providerId);
        const base = String(config.baseUrl || config.url || (ep && ep.url) || defaultUrl)
          .replace(/\/chat\/completions\/?$/i, '')
          .replace(/\/+$/, '');
        const modelsUrl = base + '/models';
        try {
          const res = await fetchWithTimeout(modelsUrl, { method: 'GET' }, config.timeoutMs || 3500);
          if (!res || !res.ok) {
            return { available: false, models: [], error: `HTTP ${(res && res.status) || 0}` };
          }
          let json;
          try {
            json = await res.json();
          } catch {
            return { available: false, models: [], error: 'Invalid JSON from local model server.' };
          }
          const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : null;
          if (!list) {
            return { available: false, models: [], error: 'Malformed models response payload.' };
          }
          const models = list.map(m => String(m.id || m.name || '')).filter(Boolean);
          return { available: true, models, baseUrl: base, error: null };
        } catch (err) {
          return {
            available: false,
            models: [],
            error: safeRedact(err && err.message ? err.message : 'Local server unreachable'),
          };
        }
      },
      async invoke(req, config = {}) {
        const ep = findEndpointForProvider(providerId);
        const base = String(config.baseUrl || config.url || (ep && ep.url) || defaultUrl)
          .replace(/\/chat\/completions\/?$/i, '')
          .replace(/\/+$/, '');
        const model = String(req.modelId || (ep && ep.model) || config.modelId || '');
        if (!model) {
          throw new Forge.errors.ForgeError('MODEL_NOT_SELECTED', `No local modelId configured for ${providerId}.`);
        }
        const res = await fetchWithTimeout(
          base + '/chat/completions',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              messages: req.messages,
              temperature: req.temperature ?? 0.2,
              stream: false,
            }),
            signal: req.signal,
          },
          // A local model loads into RAM on the first request: 7b took 80.6 s for its first answer on an 8 GB Windows
          // runner, and the old 15 s ceiling aborted the request and read as "the model failed" while it was working.
          config.timeoutMs || 180000
        );
        if (!res || !res.ok) {
          throw Forge.errors.normalizeError(new Error(`${providerId} HTTP ${(res && res.status) || 0}`), 'MODEL_HTTP_ERROR', { providerId, status: res && res.status });
        }
        let data;
        try {
          data = await res.json();
        } catch {
          throw new Forge.errors.ForgeError('MODEL_INVALID_RESPONSE', `Invalid JSON response from ${providerId}.`);
        }
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== 'string') {
          throw new Forge.errors.ForgeError('MODEL_INVALID_RESPONSE', `Missing completion content in ${providerId} response.`);
        }
        return {
          modelId: data.model || model,
          content,
          usageMetadata: data.usage || { prompt_tokens: 0, completion_tokens: 0 },
        };
      },
    };
  }

  function createCloudContractAdapter(providerId, label, capabilities = ['chat', 'code', 'streaming']) {
    return {
      providerId,
      displayName: label,
      adapterType: 'cloud',
      isPaid: true,
      requiresKey: true,
      capabilities,
      streamingSupport: true,
      contextLimits: { maxInputTokens: 128000, maxOutputTokens: 8192 },
      configuration: {},
      async healthCheck(config = {}) {
        if (!config.userConsent) {
          return { available: false, models: [], error: 'Cloud adapter requires explicit user consent.' };
        }
        const ep = config.endpoint || findEndpointForProvider(providerId);
        const key = ep ? Forge.security.getApiKey(ep) : '';
        if (!key) {
          return { available: false, models: [], error: 'No session API key configured in Forge memory vault.' };
        }
        if (ep && !ep.model && !config.modelId) {
          return { available: false, models: [], error: 'No model selected for cloud provider.' };
        }
        return {
          available: true,
          models: [config.modelId || ep.model],
          error: null,
        };
      },
      async invoke(req, config = {}) {
        if (!config.userConsent) {
          throw new Forge.errors.ForgeError('CLOUD_CONSENT_REQUIRED', `Cloud provider "${providerId}" blocked without explicit user consent.`);
        }
        const ep = config.endpoint || findEndpointForProvider(providerId);
        const key = ep ? Forge.security.getApiKey(ep) : '';
        if (!key) {
          throw new Forge.errors.ForgeError('CLOUD_API_KEY_MISSING', `No session API key available for "${providerId}".`);
        }
        const model = String(req.modelId || (ep && ep.model) || config.modelId || '');
        if (!model) {
          throw new Forge.errors.ForgeError('MODEL_NOT_SELECTED', `No model selected for "${providerId}".`);
        }
        if (providerId === 'gemini') {
          // Header, not query string: see app.js. A key in a URL survives in places a header does not.
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
          const contents = (req.messages || []).filter(m => m.role !== 'system').map(m => ({
            role: m.role === 'user' ? 'user' : 'model',
            parts: [{ text: String(m.content || '') }],
          }));
          const sys = (req.messages || []).find(m => m.role === 'system');
          const payload = { contents };
          if (sys) payload.systemInstruction = { parts: [{ text: String(sys.content || '') }] };
          const res = await fetchWithTimeout(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify(payload),
            signal: req.signal,
          }, config.timeoutMs || 15000);
          if (!res || !res.ok) {
            throw Forge.errors.normalizeError(new Error(`${providerId} HTTP ${(res && res.status) || 0}`), 'MODEL_HTTP_ERROR', { providerId, status: res && res.status });
          }
          const data = await res.json();
          const content = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
          if (!content) throw new Forge.errors.ForgeError('MODEL_INVALID_RESPONSE', 'Empty Gemini response.');
          // A reply that stopped at the output limit is incomplete, and the caller must not treat it as whole.
          if (data?.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
            throw new Forge.errors.ForgeError('MODEL_REPLY_TRUNCATED', `Gemini stopped at its output limit (finishReason MAX_TOKENS) after ${content.length} characters; the reply is incomplete.`);
          }
          return { modelId: model, content, usageMetadata: data.usageMetadata || {} };
        }
        const kindMap = { groq: 'https://api.groq.com/openai/v1', openrouter: 'https://openrouter.ai/api/v1' };
        const baseUrl = String((ep && ep.url) || kindMap[providerId] || '').replace(/\/+$/, '');
        if (!baseUrl) throw new Forge.errors.ForgeError('INVALID_CLOUD_URL', `No base URL configured for ${providerId}`);
        const res = await fetchWithTimeout(baseUrl + '/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({ model, messages: req.messages, temperature: req.temperature ?? 0.2, stream: false }),
          signal: req.signal,
        }, config.timeoutMs || 15000);
        if (!res || !res.ok) {
          throw Forge.errors.normalizeError(new Error(`${providerId} HTTP ${(res && res.status) || 0}`), 'MODEL_HTTP_ERROR', { providerId, status: res && res.status });
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== 'string') throw new Forge.errors.ForgeError('MODEL_INVALID_RESPONSE', `Missing content from ${providerId}`);
        return { modelId: data.model || model, content, usageMetadata: data.usage || {} };
      },
    };
  }

  // Built-in default adapters (Local First + Cloud Optional contracts)
  registerAdapter(createOpenAiCompatibleLocalAdapter('ollama', 'http://localhost:11434/v1', 'Ollama (Local)'));
  registerAdapter(createOpenAiCompatibleLocalAdapter('lmstudio', 'http://localhost:1234/v1', 'LM Studio (Local)'));
  registerAdapter(createOpenAiCompatibleLocalAdapter('openai-local', 'http://localhost:8080/v1', 'Local OpenAI-Compatible'));
  registerAdapter(createCloudContractAdapter('gemini', 'Google Gemini (Cloud Optional)'));
  registerAdapter(createCloudContractAdapter('groq', 'Groq (Cloud Optional)'));
  registerAdapter(createCloudContractAdapter('openrouter', 'OpenRouter (Cloud Optional)'));

  async function checkHealth(providerId, config = {}) {
    const id = String(providerId || '').trim().toLowerCase();
    const adapter = adapters.get(id);
    if (!adapter) {
      return { providerId: id, available: false, models: [], error: 'Unknown model adapter: ' + id };
    }
    const prev = healthStatus.get(id);
    const res = await adapter.healthCheck(config);
    const next = {
      providerId: id,
      adapterType: adapter.adapterType,
      available: Boolean(res && res.available),
      models: Array.isArray(res && res.models) ? res.models.slice() : [],
      error: res && res.error ? safeRedact(res.error) : null,
      checkedAt: Date.now(),
    };
    healthStatus.set(id, next);
    if (next.available && (!prev || !prev.available)) {
      Forge.events.emit('model:connected', { providerId: id, adapterType: adapter.adapterType, models: next.models });
    } else if (!next.available && prev && prev.available) {
      Forge.events.emit('model:disconnected', { providerId: id, adapterType: adapter.adapterType, error: next.error });
    }
    if (!next.available && next.error) {
      Forge.events.emit('model:error', { providerId: id, code: 'MODEL_HEALTH_FAILED', message: next.error });
    }
    return Object.assign({}, next);
  }

  async function checkRequirementsAvailability(modelRequirements = {}, opts = {}) {
    const preferLocal = modelRequirements.preferLocal !== false;
    const allowCloud = Boolean(modelRequirements.allowCloud) && Boolean(opts.cloudConsent);
    const preferred = Array.isArray(modelRequirements.preferredProviders) && modelRequirements.preferredProviders.length
      ? modelRequirements.preferredProviders
      : ['ollama', 'lmstudio'];

    const checked = [];
    for (const pid of preferred) {
      const adapter = adapters.get(String(pid).toLowerCase());
      if (!adapter) continue;
      if (adapter.adapterType === 'cloud' && !allowCloud) continue;
      const h = opts.skipLiveProbe ? (healthStatus.get(adapter.providerId) || { providerId: adapter.providerId, available: false }) : await checkHealth(adapter.providerId, opts);
      checked.push(h);
      if (h.available) {
        return { available: true, activeProviderId: adapter.providerId, adapterType: adapter.adapterType, checked };
      }
    }

    if (preferLocal) {
      for (const adapter of adapters.values()) {
        if (adapter.adapterType !== 'local') continue;
        if (checked.some(c => c.providerId === adapter.providerId)) continue;
        const h = opts.skipLiveProbe ? (healthStatus.get(adapter.providerId) || { providerId: adapter.providerId, available: false }) : await checkHealth(adapter.providerId, opts);
        checked.push(h);
        if (h.available) {
          return { available: true, activeProviderId: adapter.providerId, adapterType: 'local', checked };
        }
      }
    }

    return {
      available: false,
      activeProviderId: null,
      adapterType: null,
      checked,
      reason: allowCloud
        ? 'No configured local or consented cloud model adapter is currently available.'
        : 'No local model adapter is available (cloud/paid fallback blocked without explicit consent).',
    };
  }

  // Per-provider concurrency limiter so brains sharing one local model do not overload local RAM/VRAM
  const providerPool = new Map(); // providerId -> { active, maxConcurrent, queue: [] }

  function getPool(providerId, maxConcurrent = 1) {
    const id = String(providerId || '').toLowerCase();
    let pool = providerPool.get(id);
    if (!pool) {
      pool = { active: 0, maxConcurrent: Math.max(1, Number(maxConcurrent) || 1), queue: [] };
      providerPool.set(id, pool);
    }
    return pool;
  }

  function setProviderMaxConcurrent(providerId, limit) {
    const pool = getPool(providerId, limit);
    pool.maxConcurrent = Math.max(1, Number(limit) || 1);
    return pool.maxConcurrent;
  }

  function acquireProviderSlot(providerId, opts = {}) {
    const adapter = adapters.get(String(providerId || '').toLowerCase());
    const defaultLimit = adapter && adapter.adapterType === 'local' ? 1 : 2;
    const pool = getPool(providerId, opts.maxConcurrent || defaultLimit);
    const signal = opts.signal;

    if (signal && signal.aborted) {
      const ae = new Forge.errors.ForgeError('ABORTED', 'Model request aborted before acquiring slot.');
      ae.name = 'AbortError';
      return Promise.reject(ae);
    }

    if (pool.active < pool.maxConcurrent) {
      pool.active++;
      return Promise.resolve({
        waited: false,
        release() {
          pool.active = Math.max(0, pool.active - 1);
          const next = pool.queue.shift();
          if (next) next();
        },
      });
    }

    if (opts.queue === false) {
      return Promise.reject(
        new Forge.errors.ForgeError(
          'MODEL_CAPACITY_EXCEEDED',
          `Model provider "${providerId}" busy (${pool.active}/${pool.maxConcurrent} active).`
        )
      );
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) root.clearTimeout(timer);
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const grant = () => {
        if (settled) return;
        settled = true;
        cleanup();
        pool.active++;
        resolve({
          waited: true,
          release() {
            pool.active = Math.max(0, pool.active - 1);
            const next = pool.queue.shift();
            if (next) next();
          },
        });
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const idx = pool.queue.indexOf(grant);
        if (idx >= 0) pool.queue.splice(idx, 1);
        const ae = new Forge.errors.ForgeError('ABORTED', 'Queued model request cancelled.');
        ae.name = 'AbortError';
        reject(ae);
      };
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const waitTimeoutMs = Number(opts.queueTimeoutMs || 15000);
      if (waitTimeoutMs > 0) {
        timer = root.setTimeout(() => {
          if (settled) return;
          settled = true;
          const idx = pool.queue.indexOf(grant);
          if (idx >= 0) pool.queue.splice(idx, 1);
          cleanup();
          reject(new Forge.errors.ForgeError('MODEL_QUEUE_TIMEOUT', `Timed out waiting for "${providerId}" model slot.`));
        }, waitTimeoutMs);
      }
      pool.queue.push(grant);
    });
  }

  function discoverLocalEndpoints() {
    const eps = Forge.state && Forge.state.cfg && Array.isArray(Forge.state.cfg.eps)
      ? Forge.state.cfg.eps
      : [];
    const discovered = [];
    const seen = new Set();

    for (const e of eps) {
      if (!e || typeof e !== 'object') continue;
      const kind = String(e.kind || '').toLowerCase();
      if (kind === 'ollama' || kind === 'lmstudio' || kind === 'openai-local' || (kind === 'custom' && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])/i.test(String(e.url || '')))) {
        const providerId = kind === 'custom' ? 'openai-local' : kind;
        const adapter = adapters.get(providerId);
        const baseUrl = String(e.url || (adapter && adapter.configuration && adapter.configuration.baseUrl) || '').replace(/\/+$/, '');
        seen.add(providerId);
        discovered.push({
          providerId,
          source: 'forge.cfg',
          enabled: e.on !== false,
          baseUrl,
          configuredModel: String(e.model || ''),
          adapterType: 'local',
        });
      }
    }

    for (const adapter of adapters.values()) {
      if (adapter.adapterType !== 'local' || seen.has(adapter.providerId)) continue;
      discovered.push({
        providerId: adapter.providerId,
        source: 'gateway-default',
        enabled: true,
        baseUrl: String((adapter.configuration && adapter.configuration.baseUrl) || ''),
        configuredModel: '',
        adapterType: 'local',
      });
    }
    return discovered;
  }

  async function invoke(request = {}) {
    const startedAt = Date.now();
    // 1. Permission enforcement when invoked on behalf of a brain
    if (request.brainId && Forge.brain && Forge.brain.permissions) {
      const auth = Forge.brain.permissions.authorize(request.brainId, 'model.invoke', {
        action: 'model-invoke',
        target: request.providerId || 'local-first',
      });
      if (!auth.ok) {
        return {
          ok: false,
          providerId: request.providerId || null,
          modelId: null,
          content: null,
          usageMetadata: null,
          latencyMs: Date.now() - startedAt,
          fallbackUsed: false,
          error: { code: 'MODEL_PERMISSION_DENIED', message: auth.reason },
        };
      }
    }

    const preferLocal = request.preferLocal !== false;
    const allowCloud = Boolean(request.allowCloud) && Boolean(request.cloudConsent);
    const allowCloudFallback = Boolean(request.allowCloudFallback) && Boolean(request.cloudConsent);

    const candidates = [];
    if (request.providerId) {
      const explicit = adapters.get(String(request.providerId).toLowerCase());
      if (!explicit) {
        return {
          ok: false,
          providerId: request.providerId,
          modelId: null,
          content: null,
          usageMetadata: null,
          latencyMs: Date.now() - startedAt,
          fallbackUsed: false,
          error: { code: 'UNKNOWN_MODEL_ADAPTER', message: `Unknown model adapter: ${request.providerId}` },
        };
      }
      candidates.push(explicit);
    } else {
      const localList = [...adapters.values()].filter(a => a.adapterType === 'local');
      const cloudList = [...adapters.values()].filter(a => a.adapterType === 'cloud');
      if (preferLocal) candidates.push(...localList);
      if (allowCloud && !preferLocal) candidates.push(...cloudList);
      else if (allowCloudFallback) candidates.push(...cloudList);
    }

    let lastError = null;
    let triedLocal = false;

    for (const adapter of candidates) {
      if (adapter.adapterType === 'cloud' && !request.cloudConsent) {
        lastError = new Forge.errors.ForgeError('CLOUD_CONSENT_REQUIRED', `Cloud/paid adapter "${adapter.providerId}" requires explicit user consent.`);
        Forge.events.emit('model:error', { providerId: adapter.providerId, code: lastError.code, message: safeRedact(lastError.message) });
        continue;
      }
      if (adapter.adapterType === 'cloud' && triedLocal && !allowCloudFallback) {
        // Explicit safety guardrail: NEVER silently fall back from failed local provider to cloud/paid
        lastError = new Forge.errors.ForgeError(
          'CLOUD_FALLBACK_BLOCKED',
          `Automatic fallback from failed local provider to cloud/paid "${adapter.providerId}" is blocked without explicit authorization.`
        );
        Forge.events.emit('model:error', { providerId: adapter.providerId, code: lastError.code, message: safeRedact(lastError.message) });
        break;
      }

      if (adapter.adapterType === 'local') triedLocal = true;
      let slot = null;
      try {
        slot = await acquireProviderSlot(adapter.providerId, {
          signal: request.signal,
          queue: request.queueSlots !== false,
          queueTimeoutMs: request.queueTimeoutMs,
        });
        const res = await adapter.invoke(request, Object.assign({ userConsent: Boolean(request.cloudConsent) }, request.config || {}));
        healthStatus.set(adapter.providerId, {
          providerId: adapter.providerId,
          adapterType: adapter.adapterType,
          available: true,
          models: [res.modelId],
          error: null,
          checkedAt: Date.now(),
        });
        Forge.events.emit('model:connected', { providerId: adapter.providerId, adapterType: adapter.adapterType, modelId: res.modelId });
        return {
          ok: true,
          providerId: adapter.providerId,
          adapterType: adapter.adapterType,
          modelId: res.modelId,
          content: String(res.content || ''),
          usageMetadata: res.usageMetadata || {},
          latencyMs: Date.now() - startedAt,
          fallbackUsed: candidates.indexOf(adapter) > 0,
          waitedForSlot: Boolean(slot && slot.waited),
          error: null,
        };
      } catch (err) {
        const norm = Forge.errors.record(err, err.code || 'MODEL_INVOKE_ERROR', { providerId: adapter.providerId });
        lastError = norm;
        healthStatus.set(adapter.providerId, {
          providerId: adapter.providerId,
          adapterType: adapter.adapterType,
          available: false,
          models: [],
          error: safeRedact(norm.message),
          checkedAt: Date.now(),
        });
        Forge.events.emit('model:error', { providerId: adapter.providerId, code: norm.code, message: safeRedact(norm.message) });
        if (norm.code === 'ABORTED' || (err && err.name === 'AbortError')) break;
      } finally {
        if (slot) slot.release();
      }
    }

    return {
      ok: false,
      providerId: request.providerId || null,
      modelId: null,
      content: null,
      usageMetadata: null,
      latencyMs: Date.now() - startedAt,
      fallbackUsed: false,
      error: lastError
        ? { code: lastError.code, message: safeRedact(lastError.message) }
        : { code: 'NO_AVAILABLE_MODEL_ADAPTER', message: 'No eligible model adapter available.' },
    };
  }

  async function testConnection(providerId, opts = {}) {
    const health = await checkHealth(providerId, opts);
    if (!health.available) {
      return {
        ok: false,
        providerId,
        health,
        ping: null,
        error: health.error || 'Provider offline or unreachable.',
      };
    }
    const modelId = opts.modelId || (health.models && health.models[0]) || '';
    if (!modelId) {
      return {
        ok: false,
        providerId,
        health,
        ping: null,
        error: 'Endpoint responded but reports zero loaded models.',
      };
    }
    const ping = await invoke({
      providerId,
      modelId,
      messages: [{ role: 'user', content: opts.prompt || 'Reply with OK.' }],
      temperature: 0,
      signal: opts.signal,
      config: opts,
      cloudConsent: Boolean(opts.cloudConsent),
    });
    return {
      ok: Boolean(ping.ok),
      providerId,
      modelId: ping.modelId || modelId,
      health,
      ping,
      error: ping.ok ? null : (ping.error && ping.error.message) || 'Ping failed',
    };
  }

  function getCapacityStatus() {
    const out = {};
    for (const adapter of adapters.values()) {
      const pool = providerPool.get(adapter.providerId);
      out[adapter.providerId] = {
        active: pool ? pool.active : 0,
        queued: pool ? pool.queue.length : 0,
        maxConcurrent: pool ? pool.maxConcurrent : (adapter.adapterType === 'local' ? 1 : 2),
      };
    }
    return out;
  }

  function listAdapters() {
    return [...adapters.values()].map(a => {
      const pool = providerPool.get(a.providerId);
      return {
        providerId: a.providerId,
        displayName: a.displayName || a.providerId,
        adapterType: a.adapterType,
        isPaid: Boolean(a.isPaid),
        requiresKey: Boolean(a.requiresKey),
        capabilities: a.capabilities.slice(),
        streamingSupport: Boolean(a.streamingSupport),
        contextLimits: Object.assign({}, a.contextLimits),
        capacity: {
          active: pool ? pool.active : 0,
          queued: pool ? pool.queue.length : 0,
          maxConcurrent: pool ? pool.maxConcurrent : (a.adapterType === 'local' ? 1 : 2),
        },
        health: Object.assign({}, healthStatus.get(a.providerId) || { available: false }),
      };
    });
  }

  Forge.models = {
    registerAdapter,
    getAdapter: id => adapters.get(String(id || '').toLowerCase()) || null,
    listAdapters,
    discoverLocalEndpoints,
    checkHealth,
    checkRequirementsAvailability,
    testConnection,
    setProviderMaxConcurrent,
    getCapacityStatus,
    invoke,
  };
  Forge.brain = Forge.brain || {};
  Forge.brain.models = Forge.models;

  Forge.modules.register('brain/model-gateway', {
    layer: 'brain',
    responsibility: 'Local-first Model Adapter registry, health checks, capacity-bounded slots, strict no-silent-cloud-fallback enforcement, and normalized LLM gateway',
    exports: ['Forge.models', 'Forge.brain.models'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
