/* global TextEncoder */
// P6 slice 4 (ADR-P6-04): browser scenario runner over an ADAPTER interface (open, act, capture, close). Pure: the adapter,
// the hash function and the artifact writer are injected, so this file never loads a browser and never touches the app.
// The real adapter lives in browser-playwright.js (Node harness only). The in-app adapter has no real browser path (the page
// cannot launch a browser; the helper /run refuses a program path), so inside the app only the honest unavailable adapter exists.
import { redact } from '../project-intelligence/redact.js';

export const STEP_ACTIONS = Object.freeze(['goto', 'click', 'fill', 'press', 'wait']);
/** Every executed step must produce all of these (design: a step without its artifact is inconclusive). */
export const ARTIFACT_KINDS = Object.freeze(['screenshot', 'console', 'page-errors', 'failed-requests', 'visible-text']);
const isStr = (x) => typeof x === 'string' && x.length > 0;

/** @returns {string[]} problems */
export function validateScenario(sc) {
  const p = [];
  if (!sc || typeof sc !== 'object') return ['scenario is not an object'];
  if (!isStr(sc.id)) p.push('scenario id missing');
  if (!isStr(sc.url) || !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(sc.url)) p.push('scenario url must be a local http URL (127.0.0.1, localhost or [::1]): the check never leaves the machine');
  if (!Array.isArray(sc.steps) || sc.steps.length === 0) p.push('a scenario needs at least one step (zero steps is zero evidence)');
  else sc.steps.forEach((s, i) => {
    if (!s || !STEP_ACTIONS.includes(s.action)) p.push(`step ${i + 1}: action must be one of ${STEP_ACTIONS.join(', ')}`);
    else {
      if (['click', 'fill', 'press'].includes(s.action) && !isStr(s.selector)) p.push(`step ${i + 1}: ${s.action} needs a selector`);
      if (['fill', 'press'].includes(s.action) && typeof s.value !== 'string') p.push(`step ${i + 1}: ${s.action} needs a value`);
    }
    if (s && s.expect !== undefined && (typeof s.expect !== 'object' || s.expect === null)) p.push(`step ${i + 1}: expect must be an object`);
  });
  return p;
}

/** The adapter used when no browser can be launched: says so, never returns evidence. */
export function createUnavailableAdapter(reason) {
  return { available: false, reason: String(reason || 'no browser adapter is available here'), async open() { throw new Error('unavailable'); }, async act() { throw new Error('unavailable'); }, async capture() { throw new Error('unavailable'); }, async close() {} };
}

const enc = (s) => new TextEncoder().encode(s);

/**
 * @param {any} scenario
 * @param {any} adapter  { available?, reason?, open(url), act(step), capture() -> {screenshot: Uint8Array, console: object[], pageErrors: string[], failedRequests: string[], visibleText: string, url?: string}, close() }
 * @param {{sha256: (bytes: Uint8Array) => Promise<string>, writeArtifact?: (name: string, bytes: Uint8Array) => Promise<string|undefined>, redactFn?: Function}} deps
 * @returns {Promise<{result: object, artifacts: object[], steps: object[]}>}
 */
export async function runScenario(scenario, adapter, deps) {
  const base = { id: scenario && scenario.id, kind: 'e2e', adapter: 'browser-e2e', source: 'declared' };
  const out = (r, artifacts = [], steps = []) => ({ result: { ...base, ...r }, artifacts, steps });
  const bad = validateScenario(scenario);
  if (bad.length) return out({ state: 'not-run', cause: 'policy-refusal', reason: `scenario refused before anything started: ${bad[0]}` });
  if (!adapter || adapter.available === false) return out({ state: 'not-run', cause: 'tool-missing', reason: `no browser available: ${adapter && adapter.reason || 'no adapter'}. Nothing started; this is not a pass.` });
  const redactFn = deps.redactFn || redact;
  const artifacts = []; const steps = []; const findings = [];
  let failed = null; let inconclusive = null; let executed = 0;
  const store = async (stepNo, kind, bytes, redactions) => {
    const sha256 = await deps.sha256(bytes);
    const name = `${scenario.id}/step-${stepNo}-${kind}`;
    const path = deps.writeArtifact ? await deps.writeArtifact(name, bytes) : undefined;
    const a = { step: stepNo, kind, size: bytes.length, sha256, redactions: redactions || 0 };
    if (path) a.path = path;
    artifacts.push(a);
  };
  try {
    await adapter.open(scenario.url);
    for (let i = 0; i < scenario.steps.length; i++) {
      const step = scenario.steps[i]; const n = i + 1;
      const rec = { step: n, action: step.action, state: 'pass', detail: '' };
      steps.push(rec);
      let actErr = null;
      try { await adapter.act(step); } catch (e) { actErr = e; }
      let cap = null;
      try { cap = await adapter.capture(); } catch (e) { rec.captureError = String(e && e.message || e).slice(0, 200); }
      executed += 1;
      const missing = [];
      if (cap) {
        const put = async (kind, bytes, red) => { try { await store(n, kind, bytes, red); } catch (e) { missing.push(`${kind} (store failed: ${String(e && e.message || e).slice(0, 80)})`); } };
        if (cap.screenshot && cap.screenshot.length) await put('screenshot', cap.screenshot, 0); else missing.push('screenshot');
        const text = (kind, value, asJson) => {
          if (value === undefined || value === null) { missing.push(kind); return null; }
          const raw = asJson ? JSON.stringify(value) : String(value);
          const r = redactFn(raw);
          return { bytes: enc(r.text), redactions: r.redactions };
        };
        for (const [kind, value, asJson] of [['console', cap.console, true], ['page-errors', cap.pageErrors, true], ['failed-requests', cap.failedRequests, true], ['visible-text', cap.visibleText, false]]) {
          const t = text(kind, value, asJson);
          if (t) await put(kind, t.bytes, t.redactions);
        }
      } else missing.push(...ARTIFACT_KINDS);
      // a failed action whose capture also failed reads inconclusive, not fail (missing evidence is checked first): the safe direction
      if (missing.length) { rec.state = 'inconclusive'; rec.detail = `missing artifact(s): ${missing.join(', ')}`; inconclusive = inconclusive || `step ${n} produced no evidence for: ${missing.join(', ')}`; continue; }
      if (actErr) { rec.state = 'fail'; rec.detail = `action failed: ${String(actErr && actErr.message || actErr).slice(0, 200)}`; failed = failed || `step ${n} (${step.action}) failed: ${rec.detail}`; break; }
      const ex = step.expect || {};
      const why = [];
      if (ex.text !== undefined && !String(cap.visibleText).includes(ex.text)) why.push(`visible text does not contain the expected text`);
      if (ex.notText !== undefined && String(cap.visibleText).includes(ex.notText)) why.push('visible text contains text that must be absent');
      if (ex.urlIncludes !== undefined && !String(cap.url || '').includes(ex.urlIncludes)) why.push('url does not contain the expected part');
      if (ex.noPageErrors !== false && cap.pageErrors.length) why.push(`${cap.pageErrors.length} uncaught page error(s)`);
      if (ex.noFailedRequests === true && cap.failedRequests.length) why.push(`${cap.failedRequests.length} failed request(s)`);
      if (why.length) { rec.state = 'fail'; rec.detail = why.join('; '); failed = failed || `step ${n} (${step.action}): ${rec.detail}`; }
      const errs = (cap.console || []).filter((c) => c && c.type === 'error').length;
      if (errs) findings.push({ kind: 'console-errors', message: `step ${n}: ${errs} console error message(s) (recorded, not a failure by themselves)` });
      if (cap.failedRequests.length && ex.noFailedRequests !== true) findings.push({ kind: 'failed-requests', message: `step ${n}: ${cap.failedRequests.length} failed request(s) (recorded)` });
      if (failed) break;
    }
  } catch (e) {
    return out({ state: 'error', cause: 'spawn-failure', reason: `the browser session failed: ${String(e && e.message || e).slice(0, 200)}` }, artifacts, steps);
  } finally { try { await adapter.close(); } catch { /* closing is best effort */ } }
  findings.push({ kind: 'screenshot-not-redacted', message: 'screenshots are stored as pixels and are NOT redacted; text artifacts are redacted before hashing' });
  const total = 1;
  if (failed) return out({ state: 'fail', reason: failed, exitCode: 1, counts: { total, passed: 0, failed: 1, skipped: 0, todo: 0, unit: 'scenario executed' }, findings }, artifacts, steps);
  if (inconclusive) return out({ state: 'inconclusive', reason: inconclusive, exitCode: 0, findings }, artifacts, steps);
  return out({ state: 'pass', reason: `1 passed: ${executed} step(s), ${artifacts.length} artifact(s) hashed`, exitCode: 0, counts: { total, passed: 1, failed: 0, skipped: 0, todo: 0, unit: 'scenario executed' }, findings }, artifacts, steps);
}
