// The page probe: the check a website actually needs. The gate's only behavioural probe was the SOCKS5 one, so a plain
// website matched nothing and the honest answer was "nothing could be run". This loads the written page in a real browser,
// collects the errors it raises and the references that do not resolve, and says what happened - with one stated caveat:
// the referenced files are served to the probe as blob URLs, so it proves the page and the files it names parse and run, not
// that a static server maps those paths.
import { pageGate } from './page-gate.js';

const SENTENCES = Object.freeze({
  'en:pass': () => 'Gate: the page loaded in a browser with its stylesheet and script and reported no errors. That is not a check that it does what you asked.',
  'en:failed': (why) => `Gate: the page failed in a browser - ${why}.`,
  'en:missing': (name) => `Gate: index.html asks for ${name}, which is not in the project.`,
  'en:unavailable': () => 'Gate: this page could be loaded, but no browser is available here, so nothing here says the site works.',
  'ar:pass': () => 'الفحص: حُمّلت الصفحة في متصفح مع ملف التنسيق والسكربت ولم تُبلّغ عن أخطاء. هذا ليس فحصًا أنها تفعل ما طلبته.',
  'ar:failed': (why) => `الفحص: فشلت الصفحة في المتصفح - ${why}.`,
  'ar:missing': (name) => `الفحص: صفحة index.html تطلب ${name} وهو غير موجود في المشروع.`,
  'ar:unavailable': () => 'الفحص: يمكن تحميل هذه الصفحة، لكن لا يوجد متصفح متاح هنا، فلا شيء هنا يقول إن الموقع يعمل.',
});

const ENTRY = 'index.html';

/**
 * The files an HTML document names, in document order, as paths relative to the document's own folder.
 * @param {string} html
 * @returns {{kind: 'stylesheet'|'script', path: string}[]}
 */
export function referencesOf(html) {
  const text = String(html || '');
  const out = [];
  const link = /<link\b[^>]*>/gi;
  let m;
  while ((m = link.exec(text))) {
    const tag = m[0];
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (href) out.push({ kind: 'stylesheet', path: href[1] });
  }
  const script = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  while ((m = script.exec(text))) out.push({ kind: 'script', path: m[1] });
  return out;
}

/**
 * Which of those references the project does not hold. A reference that is not a plain relative path (a CDN URL, a data
 * URI, an absolute path) is not the project's to satisfy, so it is left to the browser and not counted as missing.
 * @param {Record<string, string>} files
 * @param {{kind: string, path: string}[]} refs
 * @returns {string[]}
 */
export function missingReferences(files, refs) {
  const map = files && typeof files === 'object' ? files : {};
  const missing = [];
  for (const ref of refs || []) {
    const p = String(ref && ref.path ? ref.path : '');
    if (!p || /^(?:[a-z]+:|\/\/|\/|#)/i.test(p)) continue;
    const clean = p.replace(/^\.\//, '');
    if (!Object.prototype.hasOwnProperty.call(map, clean)) missing.push(clean);
  }
  return missing;
}

/** One short sentence per error, capped, so a card stays readable. @param {string[]} errors @param {string} lang */
function whyOf(errors, lang) {
  const list = (errors || []).map((e) => String(e).slice(0, 120)).filter(Boolean);
  if (!list.length) return lang === 'ar' ? 'خطأ غير معروف' : 'an error with no message';
  const shown = list.slice(0, 2).join('; ');
  return list.length > 2 ? `${shown}; ${lang === 'ar' ? 'وأخطاء أخرى' : 'and more'}` : shown;
}

/**
 * Load the written page in a browser and report what happened.
 * @param {Record<string, string>} files
 * @param {{lang?: string, load?: (doc: string, blobs: Record<string, string>) => Promise<string[]>, now?: number}} [deps]
 *   `load` is the browser step: it receives the document and a map of blob URLs for the referenced files, and returns the
 *   errors the page raised. Without it (or without a document to load) the probe states that it could not run.
 */
export async function pageProbe(files, deps = {}) {
  const lang = deps && deps.lang === 'ar' ? 'ar' : 'en';
  const map = files && typeof files === 'object' ? files : {};
  const html = map[ENTRY];
  // No page in the change: this is not a website, so the gate's own probe decision is the right question to ask.
  if (typeof html !== 'string' || !html.trim()) return pageGate(map, deps);
  const refs = referencesOf(html);
  const missing = missingReferences(map, refs);
  if (missing.length) {
    return { state: 'fail', line: SENTENCES[`${lang}:missing`](missing[0]), refs, missing, errors: [] };
  }
  if (typeof deps.load !== 'function') {
    return { state: 'unavailable', line: SENTENCES[`${lang}:unavailable`](), refs, missing, errors: [] };
  }
  let errors;
  try {
    errors = await deps.load(html, refs.map((r) => r.path));
  } catch (e) {
    errors = [String((e && e.message) || e)];
  }
  const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
  if (list.length) return { state: 'fail', line: SENTENCES[`${lang}:failed`](whyOf(list, lang)), refs, missing, errors: list };
  return { state: 'pass', line: SENTENCES[`${lang}:pass`](), refs, missing, errors: [] };
}

/**
 * The browser step for the page probe: an iframe with the page and its files as blob URLs, its errors collected, then removed.
 * Same-origin and scripted, so the errors it raises are readable; nothing is written anywhere.
 * @param {Record<string, string>} files
 * @param {{timeoutMs?: number, root?: any}} [opts]
 * @returns {Promise<string[]>} the errors the page raised, empty when it loaded clean
 */
export async function loadPageInFrame(files, opts = {}) {
  const root = opts.root || (typeof globalThis !== 'undefined' && globalThis.window ? globalThis.window : null);
  if (!root || !root.document) return ['no browser document to load the page in'];
  const map = files && typeof files === 'object' ? files : {};
  const html = map[ENTRY];
  if (typeof html !== 'string') return ['the project has no index.html'];
  const refs = referencesOf(html);
  const urls = {};
  const made = [];
  try {
    for (const ref of refs) {
      const p = String(ref.path).replace(/^\.\//, '');
      if (!Object.prototype.hasOwnProperty.call(map, p)) continue;
      const type = ref.kind === 'stylesheet' ? 'text/css' : 'text/javascript';
      const url = root.URL.createObjectURL(new root.Blob([String(map[p])], { type }));
      urls[p] = url;
      made.push(url);
    }
    let doc = html;
    for (const ref of refs) {
      const p = String(ref.path).replace(/^\.\//, '');
      if (!urls[p]) continue;
      doc = doc.split(`"${ref.path}"`).join(`"${urls[p]}"`).split(`'${ref.path}'`).join(`'${urls[p]}'`);
    }
    const errors = [];
    const frame = root.document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;left:-10px;top:-10px';
    const onError = (event) => {
      const target = event && event.target;
      if (target && target !== root && target.tagName) errors.push(`${String(target.tagName).toLowerCase()} ${String(target.getAttribute('src') || target.getAttribute('href') || '')} did not load`);
      else errors.push(String((event && event.message) || 'a script error'));
    };
    root.addEventListener('error', onError, true);
    root.document.body.appendChild(frame);
    await new Promise((resolve) => {
      const done = () => resolve(null);
      frame.addEventListener('load', done, { once: true });
      root.setTimeout(done, Math.max(500, Number(opts.timeoutMs) || 4000));
    });
    frame.setAttribute('srcdoc', doc);
    await new Promise((resolve) => {
      const done = () => resolve(null);
      frame.addEventListener('load', done, { once: true });
      root.setTimeout(done, Math.max(500, Number(opts.timeoutMs) || 4000));
    });
    await new Promise((resolve) => root.setTimeout(resolve, 120));
    root.removeEventListener('error', onError, true);
    if (frame.parentNode) frame.parentNode.removeChild(frame);
    return errors;
  } finally {
    for (const url of made) { try { root.URL.revokeObjectURL(url); } catch { /* a blob that is already gone */ } }
  }
}

/**
 * The page probe's result as a check result the fix loop can read. The loop trusts only the quality vocabulary and only a
 * `state` can make a pass, so the probe is translated here instead of the loop being taught a second shape.
 * @param {{state: string, line: string, missing?: string[], errors?: string[]}} probe
 * @param {{id?: string, at?: number}} [opts]
 * @returns {{id: string, kind: string, state: string, reason: string, counts: {unit: string, total: number, passed: number, failed: number, skipped: number}, exitCode: number, at: number}}
 */
export function gateCheckResult(probe, opts = {}) {
  const state = probe && probe.state === 'pass' ? 'pass' : 'fail';
  const reason = String((probe && probe.line) || 'the page probe gave no reason');
  return {
    id: String(opts.id || 'p6:page-probe'),
    kind: 'e2e',
    state,
    reason,
    counts: { unit: 'page load', total: 1, passed: state === 'pass' ? 1 : 0, failed: state === 'pass' ? 0 : 1, skipped: 0 },
    exitCode: state === 'pass' ? 0 : 1,
    at: Number(opts.at) || 0,
  };
}
