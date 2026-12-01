// P7 post-10, idea 2, slice 1: what "the same failure" means, so attempt 3 is not attempt 2 again.
// A digest is built from the RESULT's identity and its failures, never from the diff: a proposer that keeps rewriting the same
// broken line, or that alternates between two broken states, must not look like progress. Pure: no I/O, no clock, no globals.
// The repo's own sync SHA-256 (browser-safe, verified against node:crypto in tests/planning-ui/sha256.test.js): the loop must
// run in the page too, and a node: import would tie it to one runtime.
import { sha256 } from '../planning-ui/sha256.js';

/** The longest error line kept per failure: enough to tell two failures apart, short enough to hash and to log. */
export const LINE_CAP = 240;

/**
 * Normalise one error line: stack frames, absolute paths, line/column numbers, hex hashes and timings are noise that changes
 * on every run, and keeping them would make every attempt look like a new failure.
 * @param {unknown} value @returns {string}
 */
export function normaliseLine(value) {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  return raw
    // stack frames and "at ..." lines carry positions, not the failure
    .split('\n')
    .filter((l) => !/^\s*at\s/.test(l))
    .join(' ')
    // an absolute path is the machine's business; the file's own name is the failure's
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s:()"']+)+[\\/]([^\s:()"']+)/g, '$1')
    // line:column, "in 123ms", "took 4.2s", port numbers
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|secs|seconds)\b/gi, '<time>')
    .replace(/:\d+(?::\d+)?/g, ':<pos>')
    // hex hashes (git shas, content hashes) are per-run noise. The lookahead keeps a long run of DIGITS a number: "expected
    // 1234567890 got 7" is a real value, and folding it into <hash> would make two different failures one digest.
    .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, '<hash>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LINE_CAP);
}

/**
 * The failing units a result names, when it names them. An adapter that reports per-unit failures gets a sharper digest; one
 * that reports only counts still gets a digest from the counts and the reason, which is coarser but never absent.
 * @param {any} result @returns {{id: string, line: string}[]}
 */
export function failingUnits(result) {
  const list = result && Array.isArray(result.failures) ? result.failures : [];
  return list
    .map((f, i) => {
      if (typeof f === 'string') return { id: `#${i}`, line: normaliseLine(f) };
      const id = f && (f.id ?? f.unit ?? f.name ?? f.test) ? String(f.id ?? f.unit ?? f.name ?? f.test) : `#${i}`;
      const raw = f && (f.message ?? f.error ?? f.line ?? f.reason);
      return { id, line: normaliseLine(raw ?? '') };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The digest of a failed check. Two results with the same digest are the same failure, whatever their diffs say.
 * @param {any} result @returns {string}
 */
export function failureDigest(result) {
  const r = result || {};
  const units = failingUnits(r);
  const counts = r.counts && typeof r.counts === 'object' ? r.counts : {};
  const parts = [
    `id:${String(r.id ?? '')}`,
    `kind:${String(r.kind ?? '')}`,
    `state:${String(r.state ?? '')}`,
    `reason:${normaliseLine(r.reason)}`,
    `counts:${Number(counts.failed) || 0}/${Number(counts.total) || 0}`,
    ...units.map((u) => `unit:${u.id}=${u.line}`),
  ];
  return sha256(parts.join('\n'));
}
