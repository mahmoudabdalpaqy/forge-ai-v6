// What the app offers before the user has touched Settings: the free cloud providers first, in the order they are tried, and the
// local model last and OFF. The user's decision of 2026-12-10 20:00 is the reason the order is pinned in code and in a test: the
// free cloud model is the primary path, a local model is strictly optional, and nothing the app ships asks anyone to install
// software to use it. A local model only ever runs if the user turns that row on and has the daemon installed themselves.
import { pickDefaultModel } from './local-model-status.js';

/** The cloud providers the app offers out of the box, in the order it tries them. Free tiers only. */
export const CLOUD_FIRST = ['gemini', 'groq', 'openrouter'];

/** The local endpoint's kind. It is last in the list and off, in every configuration this function builds. */
export const LOCAL_KIND = 'ollama';

/**
 * The endpoints a fresh install starts with. `ramGB` only picks which local model name would be used IF the user turns the local
 * row on; it does not turn it on, and it never decides the primary path.
 * @param {unknown} ramGB
 * @returns {Array<{kind: string, model: string, on?: boolean}>}
 */
export function defaultEndpoints(ramGB) {
  /** @type {Array<{kind: string, model: string, on?: boolean}>} */
  const eps = CLOUD_FIRST.map((kind) => ({ kind, model: '' }));
  eps.push({ kind: LOCAL_KIND, model: pickDefaultModel(ramGB), on: false });
  return eps;
}

/**
 * True when this list keeps the promise above: every cloud provider comes before the local one, and the local one is off.
 * The app and the test both read this, so "off by default" cannot drift into a comment.
 * @param {Array<{kind?: string, on?: boolean}>|null|undefined} eps
 * @returns {boolean}
 */
export function localIsOptional(eps) {
  if (!Array.isArray(eps) || !eps.length) return false;
  const local = eps.filter((e) => e && e.kind === LOCAL_KIND);
  if (!local.length) return true;                       // no local row at all is also "optional"
  const firstLocal = eps.findIndex((e) => e && e.kind === LOCAL_KIND);
  const lastCloud = eps.reduce((last, e, i) => (e && e.kind !== LOCAL_KIND ? i : last), -1);
  return local.every((e) => e.on !== true) && lastCloud < firstLocal;
}
