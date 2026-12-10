// Review fix (the cloud half of a cut reply): which finish reasons mean "the model stopped because it ran out of room", and the
// one sentence the page says about it.
// What this proves: the provider spellings of an output-limit stop are read from the chunk itself, an ordinary stop and a missing
// field are not read as a cut, and the sentence names a window only when it is given one. What this does NOT prove: that a
// provider sends these fields at all (a stream that stops without one reads as finished), or that the text kept from a cut reply
// is complete.

/** Finish reasons that mean the output limit stopped the reply, lowercased for comparison. Gemini spells it MAX_TOKENS, the
 * OpenAI-shaped providers spell it length. */
export const CUT_REASONS = Object.freeze(['length', 'max_tokens', 'max_tokens_reached', 'max_tokens_exceeded', 'max_tokens_limit']);

/** @param {any} reason @returns {boolean} */
export function isCutFinishReason(reason) {
  const r = String(reason == null ? '' : reason).trim().toLowerCase();
  if (!r) return false;
  return r === 'max_tokens' || CUT_REASONS.includes(r);
}

/** The finish reason a streamed chunk carries, whichever provider sent it. @param {string} kind @param {any} chunk */
export function finishReasonOf(kind, chunk) {
  const j = chunk && typeof chunk === 'object' ? /** @type {any} */ (chunk) : {};
  if (kind === 'gemini') {
    const c = j.candidates && j.candidates[0];
    return (c && c.finishReason) || '';
  }
  const c = j.choices && j.choices[0];
  return (c && c.finish_reason) || '';
}

/** @param {string} kind @param {any} chunk @returns {boolean} */
export function isCut(kind, chunk) {
  return isCutFinishReason(finishReasonOf(kind, chunk));
}

/**
 * The line the page logs, and the reason the repair prompt says the file was incomplete. It names what happened, then the two
 * things the person can do about it: a cut reply keeps the text that arrived, so the rest can be asked for, and a smaller file
 * is what stops it happening again on the same model.
 * @param {any} providerLabel @param {any} numCtx
 */
export function cutLine(providerLabel, numCtx) {
  const n = Number(numCtx);
  const window = Number.isFinite(n) && n > 0 ? ' inside the ' + n + '-token window this model was given' : '';
  return '⚠️ The answer was cut off: ' + String(providerLabel || 'the provider') + ' stopped at its output limit' + window + ', so the last file in it is incomplete. The text before that point is kept: ask for the rest of that file, or ask for a smaller one.';
}
