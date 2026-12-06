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
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```+\s*(.*)$/);
    if (!fence) {
      const h = line.match(/^\s*#{1,6}\s+(.+?)\s*$/);
      if (h) heading = h[1].trim().replace(/^[`*_]+|[`*_]+$/g, '');
      continue;
    }
    const info = fence[1].trim();
    if (info === '') {
      // A bare fence: the path can only come from the heading right above it.
      const fromHeading = heading ? safeRelPath(heading) : null;
      heading = null;
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      const closed = i < lines.length;
      if (fromHeading && !seen.has(fromHeading)) { seen.add(fromHeading); out.push({ path: fromHeading, content: body.join('\n'), closed }); }
      continue;
    }
    heading = null;
    const m = info.match(PATH_RE);
    const rel = m ? safeRelPath(m[1]) : null;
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
const APP_LINE = /^(?:\u2713|Gate passed|Files changed|Undo this change)/;

/** @param {unknown} bubbles @returns {string[]} the bubbles the model wrote, in order, blanks removed */
export function answerBubbles(bubbles) {
  if (!Array.isArray(bubbles)) return [];
  return bubbles
    .map((t) => String(t == null ? '' : t).trim())
    .filter((t) => t.length > 0 && !APP_LINE.test(t));
}
