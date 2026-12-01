// P7 slice 9b (ADR-P7-09): what the user is told when a call goes online.
// What this proves: the notice names the real cause (a CORS block is not "the daemon is down"), says exactly what leaves the
// machine, and says what does not; the badge names the provider and the model. What it does NOT prove: that a UI renders it -
// the strings and the event are the contract, the DOM is the app's business.

import { explainCode } from './explain.js';

export const NOTICE_SENT = 'What is sent: the whole conversation so far - including the contents and paths of any files this task has read - and this request.';
export const NOTICE_NOT_SENT = 'What is not sent: your API keys, your credentials, and anything outside this conversation.';
export const NOTICE_FREE_TIER = 'On the free tier, the provider may use what you send to improve its products.';

/**
 * @param {{provider?: string|null, model?: string|null}} input
 * @returns {string}
 */
export function badgeLabel(input) {
  const i = input || {};
  const provider = String(i.provider || 'the online provider');
  const model = i.model ? String(i.model) : '';
  return model ? `answered online - ${provider}/${model}` : `answered online - ${provider}`;
}

/**
 * The first-fallback-in-a-session notice. The first line is cause-specific on purpose: a user told "the local model is down"
 * when the browser merely blocked the read would go and restart a daemon that was running all along.
 * @param {{cause?: string|null, provider?: string|null, model?: string|null, downSince?: string|null}} input
 * @returns {{title: string, lines: string[], text: string}}
 */
export function buildFallbackNotice(input) {
  const i = input || {};
  const provider = String(i.provider || 'the online provider');
  const model = i.model ? String(i.model) : '';
  const destination = model ? `${provider}/${model}` : provider;
  let title;
  if (i.cause === 'local-down') {
    title = `The local model is still marked down${i.downSince ? ` (since ${i.downSince})` : ''}, so this reply comes from ${destination}.`;
  } else if (i.cause === 'online-only') {
    title = `This reply comes from ${destination}, because the app is set to use the online model only.`;
  } else {
    const explained = i.cause ? explainCode(i.cause) : null;
    // A neutral frame with the cause inside it: "the local model did not answer" is false for a CORS block, where the
    // daemon may be running fine and the browser refused the read.
    const why = explained ? explained.text : 'it is not usable for this request';
    title = `The local model could not be used - ${why} - so this reply comes from ${destination}.`;
  }
  const lines = [title, NOTICE_SENT, NOTICE_NOT_SENT, NOTICE_FREE_TIER];
  return { title, lines, text: lines.join('\n') };
}
