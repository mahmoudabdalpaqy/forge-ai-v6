// D2, the piece that makes the number mean something: the MODEL writes the app. Until now the files came from the scaffold
// builder, which writes the same shell for any description, so a green gate said nothing about a model's output.
//
// What this proves: the answer is read as files or refused with a reason, and nothing is written from an answer that is not
// whole file output. What it does not prove: that the files do the job - that is the gate's question, and its own sentence says
// what it cannot see.

/** The model that wrote the files, in the answer's own words, or a sentence saying it did not name itself. */
export function modelNameOf(answer) {
  const a = answer && typeof answer === 'object' ? answer : {};
  const named = [a.servedModelId, a.model, a.modelId, a.via && a.via.model, a.via && a.via.modelId]
    .find((x) => typeof x === 'string' && x.trim() !== '');
  return named ? String(named).trim() : 'a model that did not name itself';
}

/** @param {string} description @returns {string} the request, as one block of text */
export function buildSitePrompt(description) {
  const said = String(description || '').trim();
  return [
    'Write a small website for this request: ' + said,
    '',
    'Reply with the COMPLETE files, each in a fenced block whose info string is file:PATH, like:',
    '```file:index.html',
    '<!doctype html>',
    '```',
    'index.html must be one of the files, and any other file is linked from it by its relative path.',
    'Send only files. Do not describe the work without sending the files.',
  ].join('\n');
}

/** A path the project can hold: relative, no walking up, no prototype names, not empty. @param {string} p */
function badPath(p) {
  const s = String(p || '');
  if (!s.trim()) return 'the path is empty';
  if (s.length > 300) return 'the path is too long';
  if (/^[\\/]/.test(s) || /^[A-Za-z]:/.test(s)) return 'the path must be relative to the project';
  if (s.split(/[\\/]/).some((x) => x === '..' || x === '.')) return 'the path must not walk up the project';
  if (['__proto__', 'constructor', 'prototype'].includes(s)) return 'that is not a file name';
  return null;
}

/**
 * The answer as a project, or a refusal that says why. A refusal is never a partial write: either every file the answer named
 * is usable, or nothing is written.
 * @param {any} answer what the model port returned
 * @param {{parseFiles: Function}} deps the app's own file-block reader
 * @returns {{ok: true, files: Record<string,string>, model: string, names: string[]} | {ok: false, why: string, model: string}}
 */
export function parseSiteAnswer(answer, deps) {
  const a = answer && typeof answer === 'object' ? answer : {};
  const model = modelNameOf(a);
  if (a.state !== 'served') {
    const code = a && a.code ? ` (${String(a.code)})` : '';
    return { ok: false, why: `the model did not answer${code}, so nothing was written`, model };
  }
  const content = typeof a.content === 'string' ? a.content : '';
  const parseFiles = deps && typeof deps.parseFiles === 'function' ? deps.parseFiles : null;
  if (!parseFiles) return { ok: false, why: 'the page has no file-block reader, so nothing was written', model };
  let parsed;
  try { parsed = parseFiles(content); } catch (e) { return { ok: false, why: `the answer could not be read: ${String((e && e.message) || e)}`, model }; }
  const list = Array.isArray(parsed) ? parsed : [];
  if (!list.length) return { ok: false, why: 'the answer had no file block, so nothing was written', model };
  const files = {};
  for (const f of list) {
    const path = f && typeof f.path === 'string' ? f.path : '';
    const bad = badPath(path);
    if (bad) return { ok: false, why: `the answer named a file the project cannot hold (${bad}), so nothing was written`, model };
    if (typeof f.content !== 'string') return { ok: false, why: `the answer gave no text for ${path}, so nothing was written`, model };
    files[path] = f.content;
  }
  if (typeof files['index.html'] !== 'string' || !files['index.html'].trim()) {
    return { ok: false, why: 'the answer had no index.html, so nothing was written', model };
  }
  const names = Object.keys(files).sort();
  return { ok: true, files, model, names };
}
