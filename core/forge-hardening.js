// core/forge-hardening.js
// Pure helper functions for the additive safety layer (app15.js). No DOM. Each is unit tested.
(function (root) {
  'use strict';
  var FENCE = '```';

  // ---- #4 unsafe file paths from model replies ----
  function pathProblem(p) {
    p = String(p == null ? '' : p).trim();
    if (!p) return 'empty';
    if (/[\u0000-\u001f]/.test(p)) return 'control characters';
    if (/^[A-Za-z]:[\\\/]/.test(p) || /^\\\\/.test(p)) return 'drive or network path';
    var segs = p.replace(/\\/g, '/').split('/');
    for (var i = 0; i < segs.length; i++) if (segs[i] === '..') return 'parent folder (..)';
    if (/^~/.test(p)) return 'home folder (~)';
    return '';
  }
  // Removes ```file:PATH blocks whose path escapes the project. Leaves every other block alone.
  function sanitizeReplyPaths(text) {
    var dropped = [];
    var out = String(text || '').replace(/```file:([^\n`]+)\n([\s\S]*?)(\n```|$)/g, function (all, path) {
      var why = pathProblem(path.replace(/^\/+/, ''));
      if (!why) return all;
      dropped.push(path.trim());
      return '[Blocked unsafe file path: ' + path.trim().replace(/[`]/g, "'") + ' (' + why + ')]';
    });
    return { text: out, dropped: dropped };
  }
  function cleanFilesMap(files) {
    var out = {}, dropped = [];
    Object.keys(files || {}).forEach(function (k) { if (pathProblem(k.replace(/^\/+/, ''))) dropped.push(k); else out[k] = files[k]; });
    return { files: out, dropped: dropped };
  }

  // ---- #2 strict local address check ----
  function isLocalUrl(u) {
    var m = String(u || '').trim().match(/^https?:\/\/(\[::1\]|localhost|127(?:\.\d{1,3}){3})(?::\d{1,5})?(?:[\/?#]|$)/i);
    if (!m) return false;
    var h = m[1].toLowerCase();
    if (/^127\./.test(h)) return h.split('.').every(function (x) { return +x >= 0 && +x <= 255; });
    return true;
  }


  // ---- #5 Gemini key: move ?key= into a header ----
  function moveGeminiKey(url) {
    var u = String(url || '');
    if (!/^https:\/\/generativelanguage\.googleapis\.com\//i.test(u)) return null;
    var m = u.match(/([?&])key=([^&#]*)/);
    if (!m) return null;
    var key;
    try { key = decodeURIComponent(m[2]); } catch (e) { key = m[2]; }
    var clean = u.replace(/([?&])key=[^&#]*(&?)/, function (all, a, b) { return b ? a : ''; }).replace(/[?&]$/, '');
    return { url: clean, key: key };
  }

  // ---- #6 preview CSP (meta tag at the top of the preview page) ----
  var CSP = "base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'self' data: blob: https:; connect-src https: wss: data: blob:; img-src * data: blob:; media-src * data: blob:; font-src * data:; script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:; style-src 'unsafe-inline' https: data:";
  function addCsp(html) {
    if (typeof html !== 'string' || !html) return html;
    if (/http-equiv\s*=\s*["']?content-security-policy/i.test(html)) return html;
    var meta = '<meta http-equiv="Content-Security-Policy" content="' + CSP.replace(/"/g, '&quot;') + '">';
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, function (m) { return m + meta; });
    if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, function (m) { return m + '<head>' + meta + '</head>'; });
    return meta + html;
  }

  // ---- #7 size and count limits on one reply; summary of what changed ----
  var LIM = { maxFiles: 60, maxFileBytes: 500000, maxProjectBytes: 3000000 };
  function capReply(text, existing) {
    var dropped = [], n = 0, total = 0;
    Object.keys(existing || {}).forEach(function (k) { total += String(existing[k]).length; });
    var out = String(text || '').replace(/```file:([^\n`]+)\n([\s\S]*?)(\n```|$)/g, function (all, path, body) {
      var why = '';
      if (++n > LIM.maxFiles) why = 'more than ' + LIM.maxFiles + ' files in one reply';
      else if (body.length > LIM.maxFileBytes) why = 'file larger than ' + Math.round(LIM.maxFileBytes / 1000) + ' KB';
      else if (total + body.length > LIM.maxProjectBytes) why = 'project would pass ' + Math.round(LIM.maxProjectBytes / 1e6) + ' MB';
      if (!why) { total += body.length; return all; }
      dropped.push(path.trim() + ' (' + why + ')');
      return '[Skipped ' + path.trim().replace(/[`]/g, "'") + ': ' + why + ']';
    });
    return { text: out, dropped: dropped };
  }
  function diffFiles(before, after) {
    var added = [], changed = [], removed = [];
    Object.keys(after || {}).forEach(function (k) { if (!(k in before)) added.push(k); else if (before[k] !== after[k]) changed.push(k); });
    Object.keys(before || {}).forEach(function (k) { if (!(k in after)) removed.push(k); });
    return { added: added, changed: changed, removed: removed };
  }

  // What the "Files changed" note says, and whether there is anything on the computer to undo. A reply changes the
  // page's project, which lives in memory; only a helper write puts a byte on the disk. A note that says "Files changed"
  // next to an Undo button tells the user something happened on their computer that did not happen.
  function changeNote(input) {
    var diff = (input && input.diff) || {};
    var added = (diff.added || []).slice(), changed = (diff.changed || []).slice(), removed = (diff.removed || []).slice();
    var n = added.length + changed.length + removed.length;
    var onDisk = ((input && input.onDisk) || []).filter(function (p) { return typeof p === 'string' && p; });
    var lines = [];
    if (input && input.capNote && input.capNote.length) lines.push('Skipped (too big or too many): ' + input.capNote.join('; '));
    if (n) {
      var parts = '';
      if (added.length) parts += added.length + ' new (' + added.slice(0, 5).join(', ') + ') ';
      if (changed.length) parts += changed.length + ' edited (' + changed.slice(0, 5).join(', ') + ') ';
      if (removed.length) parts += removed.length + ' removed';
      var where = onDisk.length ? ' - written to your computer: ' + onDisk.slice(0, 5).join(', ') + '.' : ' - in the project only, not written to your computer.';
      lines.push('Files changed: ' + parts.replace(/ +$/, '') + where);
    }
    if (input && input.probeNote) lines.push(input.probeNote);
    return { text: lines.join('\n'), canUndo: onDisk.length > 0 };
  }
  var api = {  moveGeminiKey: moveGeminiKey, addCsp: addCsp, CSP: CSP, capReply: capReply, diffFiles: diffFiles, changeNote: changeNote, LIM: LIM, pathProblem: pathProblem, sanitizeReplyPaths: sanitizeReplyPaths, cleanFilesMap: cleanFilesMap, isLocalUrl: isLocalUrl };
  if (root.Forge) {
    root.Forge.hardening = api;
    if (root.Forge.modules && root.Forge.modules.register) root.Forge.modules.register('core/forge-hardening', { layer: 'core', responsibility: 'Pure safety helpers: path checks, strict local-URL check', exports: ['Forge.hardening'] });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
