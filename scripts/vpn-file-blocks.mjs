// Pulls the files out of a model's answer, so a program it wrote can be written to disk and run.
//
// The app's own contract (app.js stage 3) is "every file is a file block with its exact path", and in practice that
// arrives as a fenced block whose first line carries the path, either alone or after the language:
//     ```python vpn/socks5.py
//     ```vpn/socks5.py
// A heading line ("### vpn/socks5.py") directly above a bare fence counts too. Anything else is not a file.
//
// Safety: a path is only accepted when it stays inside the output folder. "..", a leading "/" or a drive letter are
// dropped, because the text being parsed is model output and must never be able to choose where a write lands.

const PATH_RE = /^(?:[\w.+-]+\s+)?([\w./\\-]+\.[A-Za-z0-9]{1,8})$/;

// A path on its own line, which is how a model sometimes names the file just above a plain ```python fence:
// "file:vpn/socks5.py" then "```python" (run 47930709023, qwen2.5-coder:3b). It must look like a path - a name with an
// extension - so ordinary prose above a fence cannot become a filename.
const PATH_TOKEN = /[A-Za-z0-9_\-./\\]*\.[A-Za-z]{1,8}(?![A-Za-z0-9_.])/;
const stripFilePrefix = (t) => String(t || '').trim().replace(/^file:\s*/i, '').trim();
// The first path-like token in a heading or in the line above a fence: "vpn/socks5.py", "file:vpn/socks5.py",
// "### الملف: vpn/socks5.py". Exactly one dot and an alphabetic extension, so an IP address ("127.0.0.1") or a heading
// that is just words ("Install required packages") is not a filename.
const pathIn = (t) => {
  const s = stripFilePrefix(String(t || '').trim().replace(/^#{1,6}\s*/, ''));
  const m = s.match(PATH_TOKEN);
  if (!m) return null;
  if ((m[0].match(/\./g) || []).length !== 1) return null;
  return safeRelPath(m[0]);
};

/** @param {string} p @returns {string|null} a relative path inside the output folder, or null when the path is not safe */
export function safeRelPath(p) {
  const s = String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!s || s.length > 200) return null;
  if (/^[A-Za-z]:/.test(s) || s.startsWith('/')) return null;
  const parts = s.split('/').filter(Boolean);
  if (!parts.length || parts.some((x) => x === '..' || x === '.')) return null;
  return parts.join('/');
}

/**
 * `closed` says whether the block's fence was closed. A false means the answer stopped mid-file - a cut by the app's
 * output cap or by the daemon - so a caller can name that instead of leaving a checker failure to explain it.
 * @param {string} text @returns {Array<{path: string, content: string, closed: boolean}>} */
export function parseFiles(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  const seen = new Set();
  let heading = null;
  let above = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```+\s*(.*)$/);
    if (!fence) {
      const h = line.match(/^\s*#{1,6}\s+(.+?)\s*$/);
      if (h) heading = h[1].trim().replace(/^[`*_]+|[`*_]+$/g, '');
      if (line.trim()) above = line.trim();
      continue;
    }
    // The app's own contract names a file block "```file:<path>", and the model uses that form. The colon is not part of a
    // path, so the prefix is stripped before the path pattern sees it; a bare "file:" with nothing after it stays no file.
    const info = fence[1].trim().replace(/^file:\s*/i, '');
    if (info === '') {
      // A bare fence: the path can only come from the heading or the path line right above it.
      const fromHeading = (heading ? pathIn(heading) : null) || pathIn(above);
      heading = null;
      above = '';
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      const closed = i < lines.length;
      if (fromHeading && !seen.has(fromHeading)) { seen.add(fromHeading); out.push({ path: fromHeading, content: body.join('\n'), closed }); }
      continue;
    }
    const m = info.match(PATH_RE);
    // The path can also sit on the line above a language-only fence ("file:vpn/socks5.py" then "```python") or in a
    // heading above it ("### الملف: vpn/socks5.py" then "```python"), which is how run 47941066002's 1.5b answer named it.
    const rel = (m ? safeRelPath(m[1]) : null) || pathIn(above) || (heading ? pathIn(heading) : null);
    heading = null;
    above = '';
    const body = [];
    i++;
    while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
    const closed = i < lines.length;
    if (rel && !seen.has(rel)) { seen.add(rel); out.push({ path: rel, content: body.join('\n'), closed }); }
  }
  return out;
}

// The chat log holds the app's own status lines in the same list as the model's words, and the last one is usually not the
// answer: after the model finishes, the app appends its gate line, the second-opinion review and the change summary. A
// probe that took the last bubble measured "✓ Specialist review (Ollama · qwen2.5-coder:7b) found no issues." as the
// reply (run 47635785594: 127 characters, files=0) while the answer itself, with its file block, sat above it.
// \u2139 is the reviewer line's own marker: since run 47648982162 it says the reviewer asked for no changes and that this
// is not a test, but it is still the app speaking, not the model, so a probe must not read it as the answer.
// The marker is part of the bubble the app writes (the gate line starts with \u{1F9EA}), so the prefix allows one leading
// pictograph. 'Gate:' covers the forms the gate line now has besides 'Gate passed': syntax-only and the two failures
// (runs 47652633806/47652639003: the gate says what it did, and it did not always run anything).
const APP_LINE = /^(?:\p{Extended_Pictographic}\ufe0f?\s*)?(?:\u2713|\u2139|Gate passed|Gate:|Files changed|Undo this change)/u;

/** @param {unknown} bubbles @returns {string[]} the bubbles the model wrote, in order, blanks removed */
export function answerBubbles(bubbles) {
  if (!Array.isArray(bubbles)) return [];
  return bubbles
    .map((t) => String(t == null ? '' : t).trim())
    .filter((t) => t.length > 0 && !APP_LINE.test(t));
}

/**
 * The assistant text out of a chat response body: SSE `data:` lines for the OpenAI shape, one-shot JSON for the same shape,
 * and Ollama's own /api/chat shape. Only the content fields are joined; nothing here interprets the model's words.
 *
 * Why it exists: the app renders a file block as a card ("vpn/socks5.py Copy Save Run" then the code), so the page text has
 * no fence left. Run 47642591008 read a complete 3711-character answer off the page and found files=0 for exactly that
 * reason. The streamed text still carries the fence, so the files are parsed from it.
 * @param {unknown} bodies @returns {string}
 */
export function answerFromBodies(bodies) {
  const out = [];
  for (const body of Array.isArray(bodies) ? bodies : []) {
    for (const line of String(body == null ? '' : body).split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t === 'data: [DONE]') continue;
      const payload = t.startsWith('data:') ? t.slice(5).trim() : t;
      if (!payload.startsWith('{')) continue;
      let j = null;
      try { j = JSON.parse(payload); } catch { continue; }
      const choice = Array.isArray(j.choices) ? j.choices[0] : null;
      const c = (choice && choice.delta && typeof choice.delta.content === 'string' ? choice.delta.content : '')
        || (choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : '')
        || (j.message && typeof j.message.content === 'string' ? j.message.content : '');
      if (c) out.push(c);
    }
  }
  return out.join('');
}
