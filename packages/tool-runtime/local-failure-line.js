// What the app says when the only model available failed before it produced a single token.
//
// 2026-12-07, a real run on the user's laptop: Forge found one provider, he asked for a SOCKS5 proxy in socks5.py, and the
// screen read "Ollama · qwen2.5-coder:0.5b had an error. It is the only model available, so there is nothing to switch
// to." Ollama had answered with an internal error; the app recorded the reason in Forge.errors' ring buffer and showed
// none of it. A model that could not load and a model that answered with nothing at all read identically, and neither
// carried a next step. This module owns the vocabulary: one reason and one next step per cause, and a catch-all that
// admits it does not know rather than pretending the two are the same.

const statusOf = (x) => {
  const n = x && typeof x === 'object' && x.status != null ? Number(x.status) : NaN;
  return Number.isFinite(n) ? n : null;
};
const codeOf = (x) => (x && typeof x === 'object' && typeof x.code === 'string' ? x.code : '');

/**
 * The plain-language reason for one failed attempt by a local model.
 * @param {any} x the error the page caught
 * @returns {string}
 */
export function localFailureReason(x) {
  const s = statusOf(x);
  const code = codeOf(x);
  if (code === 'PROVIDER_EMPTY_REPLY') return 'answered with nothing at all';
  if (s === 500) return 'failed to start: the model could not load';
  if (s === 503 || s === 502) return 'is busy (high demand)';
  if (s === 504) return 'did not answer in time';
  if (s === 429) return 'hit its limit';
  if (s === 401 || s === 403) return 'rejected the key';
  if (s === 404) return 'is not available';
  if (s === 400) return 'rejected the request';
  if (s === 0) return 'cannot be reached';
  return 'had an error';
}

/**
 * The one next step that fits this cause. Two causes, two sentences; never one catch-all.
 * @param {any} x the error the page caught
 * @returns {string}
 */
export function localFailureNext(x) {
  const s = statusOf(x);
  const code = codeOf(x);
  if (code === 'PROVIDER_EMPTY_REPLY') return 'Try again; if it answers with nothing twice, pick a larger model in the model menu.';
  if (s === 500) return 'Try again; if it fails twice the model is too big for this machine, so pick a smaller one in the model menu.';
  if (s === 0) return 'Check that Ollama is running, and that Settings shows this address.';
  if (s === 404) return 'Pick another model in the model menu: this one is not installed.';
  if (s === 504) return 'Try again, or pick a smaller model in the model menu: a big model takes longer to read off the disk.';
  return 'Try again, or pick another model in the model menu.';
}

/**
 * The whole sentence the chat log carries: what happened, why it ended the attempt, and what to do next.
 * @param {string} label e.g. "Ollama · qwen2.5-coder:0.5b"
 * @param {any} x the error the page caught
 * @returns {string}
 */
export function localFailureLine(label, x) {
  const who = String(label == null ? '' : label).trim() || 'The local model';
  return `${who} ${localFailureReason(x)}. It is the only model available, so there is nothing to switch to. ${localFailureNext(x)}`;
}
