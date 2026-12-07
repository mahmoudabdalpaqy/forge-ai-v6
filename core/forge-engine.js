// core/forge-engine.js
// Plain program logic, no AI: mode detection and reply-to-files parsing.
// Principle: if a rule or code can do the job reliably, do it here. The model only writes and plans.
(function (root) {
  'use strict';

  var FENCE = '```';

  // ---------- text helpers ----------
  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[\u0623\u0625\u0622]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ---------- mode detection ----------
  var NO_CODE = [
    /\b(don'?t|do not|dont|not yet|no need to|without)\s+(write|code|build|start)/,
    /\bbefore (we|you|i) (start|build|code|write)/,
    /\bjust (plan|discuss|talk)/,
    /(^| )(لا|ما|مش|بدون|متكتبش|ماتكتبش)\s*(تكتب|تبني|تبدا|تبرمج|نكتب|نبدا|نبرمج|كود)/,
    /قبل ما (نبدا|نكتب|تكتب|نبرمج|تبدا)/,
    /(^| )لسه (مش|ما|متكتب|بدري)/
  ];
  var BUILD = [
    /\b(start|begin)\s+(writing|coding|building|the code|the build|now)/,
    /\b(write|generate|create|make|give me|produce)\s+(me\s+)?(the\s+|all\s+|full\s+|complete\s+)?(code|files?|program|project|source|script|app)\b/,
    /\bbuild (it|this|that|the|now)\b/,
    /\blet'?s (build|code|start|write)\b/,
    /\b(go ahead|implement (it|this|that))\b/,
    /(ابدا|نبدا|يلا نبدا|يلا ابدا)\s*(ب|في)?\s*(اكتب|كتابه|الكتابه|كود|الكود|برمج|البرمجه|بناء|البناء|تنفيذ|التنفيذ|الملفات|الشغل|الكتابة)/,
    /(اكتب|اعمل|انشئ|ابني|ابنيلي|برمجلي|نفذ|طلع)\s*(لي|لى)?\s*(ال)?(كود|ملفات|برنامج|مشروع|التطبيق|الموقع|السيرفر|الاكواد)/,
    /(يلا )?(نبرمج|نكتب الكود|نبني)/
  ];
  var ARCH = [
    /\barchitect/,
    /\b(piece|component|part) by (piece|component|part)\b/,
    /\bstep by step.{0,30}(code|piece|component|part)/,
    /معماري|هندسه النظام|قطعه قطعه|جزء جزء/
  ];
  var PLAN = [
    /\b(plan|planning|discuss|brainstorm|think about|design first|idea|ideas)\b/,
    /خطه|خطط|نخطط|ناقش|نناقش|نفكر|فكره|فكرتي|اقتراح/
  ];
  var YES = /^(yes|yeah|yep|ok|okay|sure|go|do it|start|go ahead|alright|يلا|اه|ايوه|ايوا|تمام|ماشي|نعم|اوكي|اكيد|ابدا|يلا بينا|موافق)(\b|$| )/;
  var ASKED_BUILD = /(build|start|ready|begin|code|write|ابدا|نبدا|نبني|نكتب|نبرمج|تحب|جاهز|تبدا)/;

  function hit(list, t) { for (var i = 0; i < list.length; i++) if (list[i].test(t)) return true; return false; }

  // current: 'discuss' | 'architect' | 'build' | other. Returns {mode, reason}; mode null = leave unchanged.
  function detectMode(text, current, ctx) {
    ctx = ctx || {};
    var t = norm(text);
    if (current !== 'discuss' && current !== 'architect' && current !== 'build') return { mode: null, reason: 'manual mode kept' };
    if (!t) return { mode: current, reason: 'empty' };
    if (hit(NO_CODE, t)) return { mode: 'discuss', reason: 'you asked to plan first' };
    if (hit(ARCH, t)) return { mode: 'architect', reason: 'you asked for a step by step design' };
    if (hit(BUILD, t)) return { mode: 'build', reason: 'you asked to write the code' };
    if (hit(PLAN, t)) return { mode: 'discuss', reason: 'planning words' };
    var last = norm(ctx.lastAssistant || '').slice(-260);
    if (current === 'discuss' && t.length <= 30 && YES.test(t) && ASKED_BUILD.test(last) && /[?\u061F]/.test(String(ctx.lastAssistant || '').slice(-120))) {
      return { mode: 'build', reason: 'you said yes to starting' };
    }
    if (current === 'build' && ctx.hasFiles) return { mode: 'build', reason: 'continuing the build' };
    if (current === 'architect') return { mode: 'architect', reason: 'continuing the design' };
    return { mode: 'discuss', reason: 'planning until you ask for code' };
  }

  // ---------- reply parsing ----------
  var NAME = /[A-Za-z0-9_][A-Za-z0-9_.\/-]*\.[A-Za-z0-9]{1,6}/;
  var LANG_FILE = { python: 'main.py', py: 'main.py', javascript: 'script.js', js: 'script.js', node: 'script.js', typescript: 'main.ts', ts: 'main.ts', html: 'index.html', css: 'style.css', bash: 'run.sh', sh: 'run.sh', shell: 'run.sh', json: 'data.json', go: 'main.go', rust: 'main.rs', java: 'Main.java', c: 'main.c', cpp: 'main.cpp', 'c++': 'main.cpp', csharp: 'Program.cs', cs: 'Program.cs', php: 'index.php', sql: 'schema.sql', yaml: 'config.yaml', yml: 'config.yml', ini: 'config.ini', conf: 'config.conf', powershell: 'script.ps1', ps1: 'script.ps1', bat: 'run.bat', markdown: 'README.md', md: 'README.md' };

  function cleanPath(p) {
    return String(p || '').replace(/[*`'"]/g, '').trim().replace(/^\/+/, '').replace(/\\/g, '/');
  }
  function hintFromLine(l) {
    var m = String(l || '').match(/^\s*(?:\/\/|#|<!--|\/\*|--|;|rem\s)\s*(?:file(?:name)?\s*[:=]?\s*)?(\S+?)\s*(?:-->|\*\/)?\s*$/i);
    if (m && NAME.test(m[1]) && m[1].length < 80 && !/\s/.test(m[1])) return cleanPath(m[1]);
    return '';
  }
  function hintFromProse(l) {
    l = String(l || '').trim();
    if (!l || l.length > 140) return '';
    var m = l.match(/`([^`\s]+\.[A-Za-z0-9]{1,6})`/) || l.match(/\*\*([^*\s]+\.[A-Za-z0-9]{1,6})\*\*/) || l.match(/^(?:#+\s*)?(?:file(?:name)?\s*[:\-]\s*)([^\s]+\.[A-Za-z0-9]{1,6})\s*:?$/i) || l.match(/^(?:#+\s*)?([A-Za-z0-9_][A-Za-z0-9_.\/-]*\.[A-Za-z0-9]{1,6})\s*:?\*{0,2}$/);
    return m ? cleanPath(m[1]) : '';
  }
  function uniqueName(name, used) {
    if (!used[name]) { used[name] = 1; return name; }
    var dot = name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    for (var i = 2; i < 99; i++) { var n = base + i + ext; if (!used[n]) { used[n] = 1; return n; } }
    return name;
  }

  // Turns a model reply into a normal reply: plain code fences that name a file become file blocks,
  // an unfinished last block is closed. Reports what it did. Pure text in, text out.
  function normalizeReply(text, opts) {
    opts = opts || {};
    var allowLoose = opts.loose !== false;
    var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    var out = [], loose = [], plain = [], truncated = false, incomplete = '', used = {};
    var i = 0, lastProse = '';
    while (i < lines.length) {
      var ln = lines[i];
      // A fence may be indented (a model often indents its block under a numbered sentence), and it may be written with
      // four or more backticks or with tildes. All of those are well-formed answers, so all of them open a block here.
      var m = ln.match(/^([ \t]*)(`{3,}|~{3,})[ \t]*([^\n]*)$/);
      if (m && m[2].charAt(0) === '`' && m[3].indexOf('`') >= 0) m = null;
      if (!m) { out.push(ln); if (ln.trim()) lastProse = ln; i++; continue; }
      var indent = m[1].length, mchar = m[2].charAt(0), mlen = m[2].length;
      var info = m[3].trim();
      // The closing fence must use the same character and be at least as long as the opening one, which is what lets a
      // four-backtick block hold a three-backtick block inside it.
      var closing = new RegExp('^[ \\t]*' + (mchar === '`' ? '`' : '~') + '{' + mlen + ',}[ \\t]*$');
      var j = i + 1, body = [];
      while (j < lines.length && !closing.test(lines[j])) { body.push(indent ? lines[j].replace(new RegExp('^[ \\t]{0,' + indent + '}'), '') : lines[j]); j++; }
      var closed = j < lines.length;
      var isFile = /^file:/i.test(info);
      var path = '';
      if (isFile) {
        // The path is the first word after file:, so a trailing comment or a note does not become part of the name.
        path = cleanPath(info.replace(/^file:/i, '').trim().split(/\s+/)[0] || '');
        if (path) used[path] = 1;
        out.push(FENCE + 'file:' + (path || info.replace(/^file:/i, '').trim()));
      } else if (allowLoose && body.length >= 2) {
        var lang = info.split(/\s+/)[0].toLowerCase();
        var m2 = info.match(/(?:title|file|filename|path)\s*=\s*["']?([^"'\s]+)/i) || info.match(/^[A-Za-z0-9+#]*[:\s]+([A-Za-z0-9_][A-Za-z0-9_.\/-]*\.[A-Za-z0-9]{1,6})$/);
        path = (m2 && cleanPath(m2[1])) || hintFromLine(body[0]) || hintFromProse(lastProse);
        if (path && !/\.[A-Za-z0-9]{1,6}$/.test(path)) path = '';
        if (path) {
          path = uniqueName(path, used); loose.push(path);
          out.push(FENCE + 'file:' + path);
        } else {
          out.push(ln); plain.push({ lang: lang, code: body.join('\n') });
        }
      } else {
        out.push(ln);
        if (body.length >= 3) plain.push({ lang: info.split(/\s+/)[0].toLowerCase(), code: body.join('\n') });
      }
      for (var k = 0; k < body.length; k++) out.push(body[k]);
      if (closed) { out.push(FENCE); i = j + 1; }
      else {
        if (path) { truncated = true; incomplete = path; out.push(FENCE); }
        i = j;
      }
    }
    var res = out.join('\n');
    if (truncated) res += '\n\n[The reply was cut off. ' + incomplete + ' may be incomplete. Press Continue.]';
    return { text: res, loose: loose, plain: plain, truncated: truncated, incomplete: incomplete };
  }

  // Plain code boxes (no file name) -> a suggested file map for the "Save as files" button.
  function filesFromPlain(plain, existing) {
    var used = {}, out = {};
    Object.keys(existing || {}).forEach(function (k) { used[k] = 1; });
    (plain || []).forEach(function (p) {
      var name = LANG_FILE[p.lang] || (p.lang ? 'code.' + p.lang.replace(/[^a-z0-9]/g, '').slice(0, 5) : 'code.txt');
      out[uniqueName(name, used)] = p.code;
    });
    return out;
  }

  function parseFileBlocks(t) {
    var out = [], re = /```file:([^\n`]+)\n([\s\S]*?)\n```/g, m;
    while ((m = re.exec(String(t || '')))) { var p = cleanPath(m[1]); if (p) out.push({ path: p, content: m[2] }); }
    return out;
  }

  var api = { norm: norm, detectMode: detectMode, normalizeReply: normalizeReply, filesFromPlain: filesFromPlain, parseFileBlocks: parseFileBlocks };
  if (root.Forge) {
    root.Forge.engine = api;
    if (root.Forge.modules && root.Forge.modules.register) {
      root.Forge.modules.register('core/forge-engine', { layer: 'core', responsibility: 'Plain-code mode detection and reply-to-files parsing (no AI)', exports: ['Forge.engine'] });
    }
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
