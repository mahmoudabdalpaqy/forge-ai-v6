// P7 post-10, idea 4, slice 2: the plain sentence for a decision, in both languages.
// What this proves: every reason the engine can produce has a line in the string table, in Arabic and English, and the sentence
// a person reads says what happened without a code. A reason with no line is a refusal nobody can read, so `t` throwing on an
// unknown key is the failure we want, and a test walks every reason the engine can return.

import { t } from '../tool-runtime/strings.js';

/** Every reason `decide` can answer with. A new reason without a line here fails the test that walks this list. */
export const REASONS = Object.freeze([
  'spends', 'spends-host', 'bad-hosts', 'host-not-in-record', 'switched-off', 'no-record', 'unresolvable',
  'outside-project', 'outside-helper-root', 'helper-asks', 'helper-read', 'helper-full-auto', 'ask-all', 'egress', 'run',
  'read-local', 'project-write', 'full-auto', 'not-dangerous', 'dangerous-tool',
]);

/**
 * The sentence for a verdict: a denial reads "not run: why", a held call reads "needs your approval: why".
 * @param {string} lang
 * @param {{decision?: string, why?: string}} verdict
 */
export function describeVerdict(lang, verdict) {
  const v = verdict || {};
  const reason = t(lang, `preset.why.${v.why}`);
  const key = v.decision === 'deny' ? 'preset.denied' : 'preset.pending';
  return t(lang, key, { reason });
}
