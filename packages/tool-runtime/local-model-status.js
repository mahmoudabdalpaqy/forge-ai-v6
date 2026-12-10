// What the page says about the local model. Pure: the page fetches Ollama's /api/tags and hands the result here.
// States: down (the daemon does not answer), none (answers, nothing downloaded), ready (a downloaded model is chosen or is the first one),
// missing (the chosen model is not on disk). A sentence never names a model unless it is on disk, or is the chosen one in state missing.
import { shellT } from './shell.js';

// The size is decimal gigabytes - 1 GB = 10^9 bytes - because that is the unit Ollama itself shows for the same model.
// The sentence says "جيجابايت" and this constant is the only place the number is computed, so the two cannot drift.
export const BYTES_PER_GB = 1e9;

// A light model is one of the small tags the launcher offers as the fast option. Its Arabic was measurably weaker in the
// same three questions: foreign letters inside an Arabic sentence, and repeated words. The sentence says so, once.
export const LIGHT_MODEL_PATTERN = /:(1\.5|3)b$/;

// Which local model a machine should start on, from the RAM the page reports. The large model is the default at 8 GB and
// above: measured on an 8 GB two-core Windows runner it held 5.07 GB while loaded and answered nine questions with no error,
// so it fits a machine like Mahmoud's. The light model is the fallback below 8 GB, because its Arabic is measurably broken -
// foreign letters inside a sentence and repeated words - and that is the wrong first impression of the product.
// navigator.deviceMemory is capped at 8 by the browser spec, so 8 is what almost every real machine reports; the page's own
// fallback for an unknown value is 8 as well, and this function treats an unknown value the same way.
export const LIGHT_TAG = 'qwen2.5-coder:3b';
export const LARGE_TAG = 'qwen2.5-coder:7b';

/** @param {unknown} ramGB @returns {string} */
export function pickDefaultModel(ramGB) {
  const gb = Number(ramGB);
  const effective = Number.isFinite(gb) && gb > 0 ? gb : 8;
  return effective >= 8 ? LARGE_TAG : LIGHT_TAG;
}

/** @param {unknown} ramGB @returns {string} the sentence that explains which model is the default on this machine */
export function defaultModelNote(lang, ramGB) {
  const gb = Number(ramGB);
  const ram = Number.isFinite(gb) && gb > 0 ? Math.round(gb) : 8;
  // At the cap the browser cannot see past 8, so a 12 GB or 32 GB machine reads as 8. Saying "8 GB" there would be a
  // wrong statement about the user's computer - the machine this was sized for has 12 - so the label says "or more".
  const label = ram >= 8
    ? shellT(lang, 'shell.local.ramAtLeast', { ram: String(ram) })
    : shellT(lang, 'shell.local.ramExact', { ram: String(ram) });
  const key = pickDefaultModel(gb) === LARGE_TAG ? 'shell.local.ramLarge' : 'shell.local.ramLight';
  return shellT(lang, key, { ram: label });
}

/** @param {string} name @returns {boolean} */
export function isLightModel(name) {
  return typeof name === 'string' && LIGHT_MODEL_PATTERN.test(name.trim());
}

/** @param {{reachable?: boolean, models?: Array<{name?: unknown, size?: unknown}>}|null|undefined} tags @param {string} [chosen]
 * @returns {{state: 'down'|'none'|'ready'|'missing', name: string, sizeGB: string, light: boolean}} */
export function describeLocalModel(tags, chosen) {
  const want = typeof chosen === 'string' ? chosen.trim() : '';
  if (!tags || tags.reachable !== true) return { state: 'down', name: '', sizeGB: '', light: false };
  const list = Array.isArray(tags.models) ? tags.models.filter((m) => m && typeof m.name === 'string' && m.name) : [];
  if (!list.length) return { state: 'none', name: '', sizeGB: '', light: false };
  const hit = want ? list.find((m) => m.name === want) : list[0];
  if (!hit) return { state: 'missing', name: want, sizeGB: '', light: isLightModel(want) };
  const size = typeof hit.size === 'number' && hit.size > 0 ? (hit.size / BYTES_PER_GB).toFixed(1) : '';
  return { state: 'ready', name: /** @type {string} */ (hit.name), sizeGB: size, light: isLightModel(/** @type {string} */ (hit.name)) };
}

/** @param {string} lang @param {{state: string, name: string, sizeGB: string, light?: boolean}} s @returns {string} */
export function localModelSentence(lang, s) {
  if (s.state === 'ready') {
    const main = s.sizeGB
      ? shellT(lang, 'shell.local.ready', { name: s.name, size: s.sizeGB })
      : shellT(lang, 'shell.local.readyNoSize', { name: s.name });
    return s.light ? main + ' ' + shellT(lang, 'shell.local.light') : main;
  }
  if (s.state === 'missing') return shellT(lang, 'shell.local.missing', { name: s.name });
  if (s.state === 'none') return shellT(lang, 'shell.local.none');
  return shellT(lang, 'shell.local.down');
}
