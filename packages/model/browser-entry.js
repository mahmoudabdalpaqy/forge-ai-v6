// P7 slice 5 - the browser entry for the model package: what the classic-script app can load.
// The ESM sources stay the source of truth; this file only names what the page is allowed to reach.
export { createGateway, LOCAL_KINDS, DEFAULT_ENDPOINTS, DEFAULT_TIMEOUT_MS } from './gateway.js';
export { createBrowserTransport } from './transport.js';
export { createOllamaAdapter, createLmStudioAdapter, requireCapabilities } from './adapters.js';
export { resolveProfile, estimateTokens, planChatRequest, checkTruncation, checkModelIdentity, PROFILE_TABLE, DEFAULT_PROFILE_ID, LOCAL_PROFILE_ID } from './profiles.js';
export { NATIVE_PATH, DEFAULT_NUM_CTX, DEFAULT_NUM_PREDICT, MAX_NUM_CTX, MAX_NUM_PREDICT, MIN_NUM_CTX, NUM_CTX_STEP, MEMORY_USABLE_FRACTION, WEIGHT_OVERHEAD_BYTES_FACTOR, KV_BYTES_PER_ELEMENT, kvBytesPerToken, limitsForModel, fallbackNumCtx, nativeBaseUrl, nativeChatBody, readNativeLine, wasCutOff } from './ollama-native.js';
export { STATES, CODES, ALL_CODES, stateOfCode, served, refused, unavailable, unverified, isResult } from './contract.js';
export { explainCode, explainAttempt, EXPLANATIONS, COPY_CATEGORIES } from './explain.js';
export { createFallback, classifyLocalResult, readMode, MODES, MODE_KEY, SECURITY_REFUSALS, LOCAL_STOPPED } from './fallback.js';
export { createOnlineTransport, createOnlineDenyAll, classifyOnlineUrl, ONLINE_PROVIDER_HOSTS } from './online-transport.js';
export { createGeminiAdapter, DEFAULT_ONLINE_MODEL, DEFAULT_ONLINE_BASE, resolveOnlineProfile, planOnlineRequest, ONLINE_PROFILE_ID } from './online-adapters.js';
export { buildFallbackNotice, badgeLabel, NOTICE_SENT, NOTICE_NOT_SENT, NOTICE_FREE_TIER } from './notice.js';
