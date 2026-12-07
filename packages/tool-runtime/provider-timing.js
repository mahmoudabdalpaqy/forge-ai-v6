// How long a provider may take to start answering, and when it is fair to stop using it for a while.
//
// Two different things wear the same word "timeout" in this app, and confusing them costs the user the product.
// A hosted API that says nothing in 30 s is stuck. A model running on the user's own computer first has to be read
// off the disk into RAM: measured here at 33.5 s for qwen2.5-coder:7b on an 8 GB two-core Windows machine, and longer
// on a cold start. Killing that at 30 s and then telling the user "all providers/models are capped, your message is
// queued" claims his free local model has hit a paid quota. It has not. That sentence sent the chat benchmark to a
// queue instead of an answer on run 47629261925, and it is the same 30 s watchdog that broke his VPN test in December.

/** Kinds that run on the user's own machine: no quota, no key, and a load time before the first token. */
export const LOCAL_KINDS = ['ollama', 'lmstudio'];

const CLOUD_FIRST_MS = 30000;
const LOCAL_FIRST_MS = 180000;
const CLOUD_STALL_MS = 25000;
const LOCAL_STALL_MS = 180000;

/** @param {unknown} kind @returns {boolean} */
export function isLocalKind(kind) {
  return LOCAL_KINDS.indexOf(String(kind == null ? '' : kind).toLowerCase()) !== -1;
}

/** @param {unknown} kind @param {unknown} [override] @returns {number} ms to wait for the first token */
export function firstTokenMs(kind, override) {
  const n = Number(override);
  if (Number.isFinite(n) && n > 0) return n;
  return isLocalKind(kind) ? LOCAL_FIRST_MS : CLOUD_FIRST_MS;
}

/**
 * How long to wait for the first token from a model on the user's own machine, given how big it is. 180 s is the floor,
 * set from a 7B model measured at 33.5 s to load on an 8 GB two-core Windows machine; every GB over 8 adds 30 s, and the
 * whole wait is capped at 15 minutes so a daemon that died is still noticed. The 30 s per GB is an assumption (a bigger
 * model is more bytes to read), not a measurement: the only measured point is the 7B one.
 * @param {unknown} sizeGB @param {unknown} [override] @returns {number}
 */
export function localFirstTokenMs(sizeGB, override) {
  const n = Number(override);
  if (Number.isFinite(n) && n > 0) return n;
  const gb = Number(sizeGB);
  if (!Number.isFinite(gb) || gb <= 8) return LOCAL_FIRST_MS;
  return Math.min(900000, LOCAL_FIRST_MS + Math.round((gb - 8) * 30000));
}

/** @param {unknown} kind @param {unknown} [override] @returns {number} ms of silence allowed mid-answer */
export function stallMs(kind, override) {
  const n = Number(override);
  if (Number.isFinite(n) && n > 0) return n;
  return isLocalKind(kind) ? LOCAL_STALL_MS : CLOUD_STALL_MS;
}

/**
 * How long to leave a provider out of the chain after a failure, in seconds; 0 means "do not cool it at all".
 * A model on the user's own PC is never capped: there is no quota to hit, so the honest thing is to show the error
 * and let him try again. Every other provider keeps the V5 rule.
 * @param {unknown} kind @param {unknown} status @param {unknown} [retryAfterSeconds] @param {unknown} [text]
 * @returns {number}
 */
export function coolSecondsFor(kind, status, retryAfterSeconds, text) {
  if (isLocalKind(kind)) return 0;
  const s = Number(status);
  const t = String(text == null ? '' : text).toLowerCase();
  const ra = Number(retryAfterSeconds);
  if (s === 429 || s === 402) {
    const base = Number.isFinite(ra) && ra > 0 ? ra : /day|daily|quota|exhaust/.test(t) ? 3600 : 60;
    return Math.min(base, 7200);
  }
  if (s >= 500 || s === 0) return 120;
  if (s === 401 || s === 403) return 86400;
  return 300;
}

/**
 * True when a failure should end the attempt rather than move down a chain: a model on the user's own PC is the only
 * candidate, so there is no next model to switch to and no cap to wait out. Without this the chat retries the same
 * provider forever, and with the old cooling it instead told the user everything was capped.
 * @param {unknown} kind @param {unknown} chainLength @returns {boolean}
 */
export function stopAfterLocalFailure(kind, chainLength) {
  return isLocalKind(kind) && Number(chainLength) <= 1;
}

/**
 * The line shown while waiting for the first token. It must not offer a switch that cannot happen, and the number it
 * quotes is the real window for that kind, not a hardcoded 30 s.
 * @param {unknown} kind @param {unknown} hasNext @param {unknown} elapsedSeconds @param {unknown} windowSeconds
 * @param {unknown} label @returns {string}
 */
export function waitNote(kind, hasNext, elapsedSeconds, windowSeconds, label) {
  const e = Math.max(0, Math.round(Number(elapsedSeconds) || 0));
  const w = Math.max(1, Math.round(Number(windowSeconds) || 0));
  const head = `⏳ Waiting for ${label}… ${e}s.`;
  if (isLocalKind(kind)) {
    return hasNext
      ? `${head} The local model may still be loading into memory; it switches to the next model by itself after ${w}s. Tap Stop to cancel.`
      : `${head} The local model may still be loading into memory. Tap Stop to cancel.`;
  }
  return hasNext
    ? `${head} It switches to the next model by itself after ${w}s. Tap Stop to cancel.`
    : `${head} Tap Stop to cancel.`;
}
