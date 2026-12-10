// tools/web-tools.js: browser-tier tools. Free public services and pinned libraries. No keys, no accounts.
// Every URL here was checked for CORS from the Forge site. Libraries load from jsDelivr with SRI hashes.
(function (root) {
  'use strict';
  var T = root.Forge && root.Forge.tools; if (!T) return;
  function F(ctx) { return (ctx && ctx.fetch) || root.fetch.bind(root); }
  var enc = encodeURIComponent;
  async function getJson(ctx, url, opt) {
    var ac = typeof AbortController !== 'undefined' ? new AbortController() : null, to = ac && setTimeout(function () { ac.abort(); }, 15000);
    try {
      var r = await F(ctx)(url, Object.assign({ signal: ac && ac.signal }, opt || {}));
      if (!r.ok) throw new Error('service answered ' + r.status);
      return await r.json();
    } finally { if (to) clearTimeout(to); }
  }
  async function getText(ctx, url) { var r = await F(ctx)(url); if (!r.ok) throw new Error('service answered ' + r.status); return (await r.text()).slice(0, 200000); }
  var repoRe0 = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
  var repoRe = { test: function (r) { return repoRe0.test(r) && !r.split('/').some(function (x) { return x === '.' || x === '..'; }); } };
  function web(id, group, title, desc, args, kw, run, check, extra) { T.register(Object.assign({ id: id, group: group, tier: 'browser', risk: 'read', title: title, desc: desc, args: args, keywords: kw, run: run, check: check }, extra || {})); }
  var Q = { query: { type: 'string', required: true } };

  web('github.repo', 'github', 'GitHub repo info', 'Info about a public repo (owner/name).', { repo: { type: 'string', required: true } }, ['github', 'repo', 'repository'],
    async function (a, c) { if (!repoRe.test(a.repo)) throw new Error('use owner/name'); var j = await getJson(c, 'https://api.github.com/repos/' + a.repo); return { name: j.full_name, description: j.description, stars: j.stargazers_count, language: j.language, license: j.license && j.license.spdx_id, updated: j.pushed_at, default_branch: j.default_branch }; },
    async function (c) { await getJson(c, 'https://api.github.com/repos/mahmoudabdalpaqy/forge-ai'); });
  web('github.tree', 'github', 'GitHub file list', 'List files of a public repo (owner/name, optional branch).', { repo: { type: 'string', required: true }, branch: 'string' }, ['github', 'files', 'tree'],
    async function (a, c) { if (!repoRe.test(a.repo)) throw new Error('use owner/name'); var br = /^[A-Za-z0-9_.\/-]{1,80}$/.test(a.branch || '') ? a.branch : 'HEAD'; var j = await getJson(c, 'https://api.github.com/repos/' + a.repo + '/git/trees/' + enc(br) + '?recursive=1'); return { truncated: j.truncated, files: j.tree.filter(function (x) { return x.type === 'blob'; }).slice(0, 300).map(function (x) { return x.path + ' (' + x.size + ')'; }) }; },
    async function (c) { await getJson(c, 'https://api.github.com/repos/mahmoudabdalpaqy/forge-ai/git/trees/main'); });
  web('github.file', 'github', 'GitHub file', 'Read one file from a public repo (owner/name, path, optional branch). Up to 200 KB.', { repo: { type: 'string', required: true }, path: { type: 'string', required: true }, branch: 'string' }, ['github', 'file', 'read', 'source'],
    async function (a, c) { if (!repoRe.test(a.repo) || /\.\.|^\/|[\0\\]/.test(a.path)) throw new Error('bad repo or path'); var br = /^[A-Za-z0-9_.\/-]{1,80}$/.test(a.branch || '') ? a.branch : 'main'; return getText(c, 'https://raw.githubusercontent.com/' + a.repo + '/' + br + '/' + a.path.split('/').map(enc).join('/')); },
    async function (c) { var t = await getText(c, 'https://raw.githubusercontent.com/mahmoudabdalpaqy/forge-ai/main/README.md'); if (!t) throw new Error('empty'); });
  web('github.issues', 'github', 'GitHub issues', 'List open issues of a public repo.', { repo: { type: 'string', required: true } }, ['github', 'issues', 'bugs'],
    async function (a, c) { if (!repoRe.test(a.repo)) throw new Error('use owner/name'); var j = await getJson(c, 'https://api.github.com/repos/' + a.repo + '/issues?state=open&per_page=15'); return j.map(function (i) { return '#' + i.number + ' ' + i.title; }); },
    async function (c) { await getJson(c, 'https://api.github.com/repos/mahmoudabdalpaqy/forge-ai/issues?per_page=1'); });
  web('wiki.search', 'knowledge', 'Wikipedia search', 'Search Wikipedia titles and snippets.', Q, ['wikipedia', 'search', 'what is', 'who'],
    async function (a, c) { var j = await getJson(c, 'https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=6&srsearch=' + enc(a.query)); return j.query.search.map(function (s) { return s.title + ': ' + s.snippet.replace(/<[^>]+>/g, ''); }); },
    async function (c) { var j = await getJson(c, 'https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=1&srsearch=rust'); if (!j.query) throw new Error('bad answer'); });
  web('wiki.summary', 'knowledge', 'Wikipedia summary', 'Short summary of one Wikipedia page by exact title.', { title: { type: 'string', required: true } }, ['wikipedia', 'summary', 'explain'],
    async function (a, c) { var j = await getJson(c, 'https://en.wikipedia.org/api/rest_v1/page/summary/' + enc(a.title.replace(/ /g, '_'))); return { title: j.title, summary: j.extract, url: j.content_urls && j.content_urls.desktop.page }; },
    async function (c) { await getJson(c, 'https://en.wikipedia.org/api/rest_v1/page/summary/Rust_(programming_language)'); });
  web('npm.info', 'packages', 'npm package', 'Latest info on an npm package.', { name: { type: 'string', required: true } }, ['npm', 'package', 'library', 'javascript'],
    async function (a, c) { if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(a.name)) throw new Error('bad package name'); var j = await getJson(c, 'https://registry.npmjs.org/' + a.name.replace('/', '%2F') + '/latest'); return { name: j.name, version: j.version, description: j.description, license: j.license, homepage: j.homepage, dependencies: Object.keys(j.dependencies || {}) }; },
    async function (c) { await getJson(c, 'https://registry.npmjs.org/lodash/latest'); });
  web('pypi.info', 'packages', 'PyPI package', 'Latest info on a Python package.', { name: { type: 'string', required: true } }, ['pypi', 'pip', 'python', 'package', 'library'],
    async function (a, c) { if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(a.name)) throw new Error('bad package name'); var j = (await getJson(c, 'https://pypi.org/pypi/' + a.name + '/json')).info; return { name: j.name, version: j.version, summary: j.summary, license: j.license, requires_python: j.requires_python, home: j.home_page || (j.project_urls && j.project_urls.Homepage) }; },
    async function (c) { await getJson(c, 'https://pypi.org/pypi/requests/json'); });
  web('crossref.search', 'knowledge', 'Research papers', 'Search scholarly papers (Crossref).', Q, ['paper', 'research', 'study', 'article'],
    async function (a, c) { var j = await getJson(c, 'https://api.crossref.org/works?rows=5&select=title,DOI,author,issued&query=' + enc(a.query)); return j.message.items.map(function (i) { return (i.title && i.title[0]) + ' (doi:' + i.DOI + ')'; }); },
    async function (c) { await getJson(c, 'https://api.crossref.org/works?rows=1&select=DOI'); });
  web('stack.search', 'knowledge', 'Stack Overflow search', 'Search Stack Overflow questions.', Q, ['stackoverflow', 'error', 'how to', 'fix', 'bug'],
    async function (a, c) { var j = await getJson(c, 'https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&pagesize=6&site=stackoverflow&q=' + enc(a.query)); return j.items.map(function (i) { return i.title + ' [' + i.score + '] ' + i.link + (i.is_answered ? ' (answered)' : ''); }); },
    async function (c) { await getJson(c, 'https://api.stackexchange.com/2.3/info?site=stackoverflow'); });
  web('hn.top', 'knowledge', 'Hacker News top', 'Top stories on Hacker News.', {}, ['news', 'hacker news', 'tech news'],
    async function (a, c) { var ids = (await getJson(c, 'https://hacker-news.firebaseio.com/v0/topstories.json')).slice(0, 8); var out = []; for (var i = 0; i < ids.length; i++) { var s = await getJson(c, 'https://hacker-news.firebaseio.com/v0/item/' + ids[i] + '.json'); out.push(s.title + ' ' + (s.url || '')); } return out; },
    async function (c) { await getJson(c, 'https://hacker-news.firebaseio.com/v0/topstories.json'); });
  web('weather.now', 'data', 'Weather', 'Current weather at latitude/longitude (Open-Meteo).', { lat: { type: 'number', required: true }, lon: { type: 'number', required: true } }, ['weather', 'temperature'],
    async function (a, c) { if (Math.abs(a.lat) > 90 || Math.abs(a.lon) > 180) throw new Error('bad coordinates'); return (await getJson(c, 'https://api.open-meteo.com/v1/forecast?current_weather=true&latitude=' + a.lat + '&longitude=' + a.lon)).current_weather; },
    async function (c) { await getJson(c, 'https://api.open-meteo.com/v1/forecast?current_weather=true&latitude=30&longitude=31'); });
  web('currency.rates', 'data', 'Currency rates', 'Exchange rates for a base currency code (for example USD).', { base: { type: 'string', required: true } }, ['currency', 'exchange', 'dollar', 'rate'],
    async function (a, c) { if (!/^[A-Za-z]{3}$/.test(a.base)) throw new Error('use a 3-letter code'); var j = await getJson(c, 'https://open.er-api.com/v6/latest/' + a.base.toUpperCase()); return { base: j.base_code, updated: j.time_last_update_utc, rates: j.rates }; },
    async function (c) { await getJson(c, 'https://open.er-api.com/v6/latest/USD'); });
  web('images.search', 'media', 'Free-license images', 'Search openly licensed images (Openverse). Returns links and licenses only; nothing is saved into the project.', Q, ['image', 'photo', 'picture', 'icon'],
    async function (a, c) { var j = await getJson(c, 'https://api.openverse.org/v1/images/?page_size=6&q=' + enc(a.query)); return j.results.map(function (i) { return { title: i.title, url: i.url, license: i.license + ' ' + i.license_version, by: i.creator, page: i.foreign_landing_url }; }); },
    async function (c) { await getJson(c, 'https://api.openverse.org/v1/images/?page_size=1&q=cat'); });
  web('web.read', 'web', 'Read web page', 'Turn a public web page into plain text (r.jina.ai free reader).', { url: { type: 'string', required: true } }, ['read', 'page', 'website', 'link', 'url'],
    async function (a, c) { var u; try { u = new URL(a.url); } catch (e) { throw new Error('bad url'); } if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('http(s) only'); if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|\[?::1\]?)/i.test(u.hostname) || /\.(local|lan|internal|home|corp)$/i.test(u.hostname)) throw new Error('private addresses are blocked'); return (await getText(c, 'https://r.jina.ai/' + u.href)).slice(0, 20000); },
    async function (c) { var t = await getText(c, 'https://r.jina.ai/https://example.com'); if (!/Example/i.test(t)) throw new Error('unexpected answer'); });
  // third-party code runner: your code goes to their server. Off until you switch it on.
  web('wandbox.run', 'coderun', 'Run C/C++/C#/Rust/Go online', 'Run a small program on the free Wandbox server (your code is sent to a third party). Languages: c, c++, c#, rust, go, python.', { language: { type: 'string', required: true }, code: { type: 'string', required: true } }, ['run', 'compile', 'c++', 'cpp', 'c#', 'rust', 'go', 'online'],
    async function (a, c) {
      var LN = { c: 'C', 'c++': 'C++', 'c#': 'C#', rust: 'Rust', go: 'Go', python: 'Python' }[String(a.language).toLowerCase()]; if (!LN) throw new Error('language not supported here');
      var list = await getJson(c, 'https://wandbox.org/api/list.json');
      var pool = list.filter(function (x) { return x.language === LN; });
      var pick = pool.find(function (x) { return LN === 'C' ? x.name === 'gcc-head-c' : LN === 'C++' ? x.name === 'gcc-head' : LN === 'Python' ? x.name === 'cpython-head' : false; }) || pool[0];
      if (!pick) throw new Error('no compiler found for ' + LN);
      var comp = pick.name;
      if (a.code.length > 20000) throw new Error('code too long');
      var j = await getJson(c, 'https://wandbox.org/api/compile.json', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ compiler: comp, code: a.code }) });
      return { exit: j.status, output: String(j.program_output || '').slice(0, 8000), errors: String(j.compiler_error || j.program_error || '').slice(0, 8000) };
    },
    async function (c) { var j = await getJson(c, 'https://wandbox.org/api/list.json'); if (!Array.isArray(j)) throw new Error('bad answer'); }, { defaultOn: false });

  // pinned libraries with SRI. Loaded only when a tool is used.
  var LIBS = {
    prettier: { u: 'https://cdn.jsdelivr.net/npm/prettier@3.3.3/standalone.js', i: 'sha256-ASfXLxOO7IMvQGirYPRTHSTTBgsOzpc5zDa5GxwdfdQ=' },
    babel: { u: 'https://cdn.jsdelivr.net/npm/prettier@3.3.3/plugins/babel.js', i: 'sha256-Oov0jxf8acoUqLQQMu9NFDQ74tuhhsRKpvRn6Xt49lo=' },
    estree: { u: 'https://cdn.jsdelivr.net/npm/prettier@3.3.3/plugins/estree.js', i: 'sha256-6AhavW8lc9cagUm8fGyfcJ0YsyaB/wsKSlaKQYMg+0w=' },
    postcss: { u: 'https://cdn.jsdelivr.net/npm/prettier@3.3.3/plugins/postcss.js', i: 'sha256-yxPWhEbEU2VMAKLpW5RJvEoiz/ao9Yqx/z4XQznXRKI=' },
    html: { u: 'https://cdn.jsdelivr.net/npm/prettier@3.3.3/plugins/html.js', i: 'sha256-ht7cN0g6iZ+4Zyn/uSmGW1xcHSJThBLkPNjXPIPK00A=' },
    markdown: { u: 'https://cdn.jsdelivr.net/npm/prettier@3.3.3/plugins/markdown.js', i: 'sha256-N/bxguYltMzpSY2oU4b7fZ/wBCouqGhA8p+8nPN0xnA=' },
    marked: { u: 'https://cdn.jsdelivr.net/npm/marked@12.0.2/lib/marked.umd.js', i: 'sha256-J63i7M1NWKte3rTwRurnHyBJeVR8RXX6EeKUMy0wopE=' }
  }, loaded = {};
  function load(name) {
    var L = LIBS[name]; if (!L) return Promise.reject(new Error('unknown library'));
    if (loaded[name]) return loaded[name];
    loaded[name] = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = L.u; s.integrity = L.i; s.crossOrigin = 'anonymous'; s.onload = res; s.onerror = function () { delete loaded[name]; rej(new Error('could not load ' + name)); };
      document.head.appendChild(s);
    });
    return loaded[name];
  }
  var PARSERS = { js: ['babel', 'babel', ['babel', 'estree']], mjs: ['babel', 'babel', ['babel', 'estree']], jsx: ['babel', 'babel', ['babel', 'estree']], json: ['json', 'babel', ['babel', 'estree']], css: ['css', 'postcss', ['postcss']], scss: ['scss', 'postcss', ['postcss']], html: ['html', 'html', ['html']], md: ['markdown', 'markdown', ['markdown']] };
  web('format.code', 'format', 'Format code', 'Format JavaScript, JSON, CSS, HTML or Markdown with Prettier. Give the code and the type (js, json, css, html, md).', { code: { type: 'string', required: true }, type: { type: 'string', required: true } }, ['format', 'prettier', 'pretty', 'indent', 'clean'],
    async function (a) {
      var p = PARSERS[String(a.type).toLowerCase()]; if (!p) throw new Error('type must be js, json, css, html or md');
      await load('prettier'); for (var i = 0; i < p[2].length; i++) await load(p[2][i]);
      var plugins = p[2].map(function (n) { return root.prettierPlugins[n]; });
      return root.prettier.format(a.code, { parser: p[0], plugins: plugins });
    },
    async function () { if (typeof document === 'undefined') throw new Error('no page'); await load('prettier'); await load('babel'); await load('estree'); var r = await root.prettier.format('a  =1', { parser: 'babel', plugins: [root.prettierPlugins.babel, root.prettierPlugins.estree] }); if (r.trim() !== 'a = 1;') throw new Error('unexpected output'); });
  web('markdown.render', 'format', 'Markdown to HTML', 'Turn Markdown into HTML (marked).', { text: { type: 'string', required: true } }, ['markdown', 'html', 'render', 'readme'],
    async function (a) { await load('marked'); return root.marked.parse(a.text); },
    async function () { await load('marked'); if (!/<h1/.test(root.marked.parse('# x'))) throw new Error('unexpected output'); });
  // plain-code utilities (no network)
  web('util.hash', 'utils', 'Hash text', 'SHA-256 of some text.', { text: { type: 'string', required: true } }, ['hash', 'sha256', 'checksum'],
    async function (a) { var b = await root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(a.text)); return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); },
    async function () { if (!root.crypto || !root.crypto.subtle) throw new Error('no WebCrypto'); });
  web('util.json', 'utils', 'Check JSON', 'Check that text is valid JSON and pretty-print it.', { text: { type: 'string', required: true } }, ['json', 'validate', 'parse'],
    async function (a) { return JSON.stringify(JSON.parse(a.text), null, 2); }, async function () { JSON.parse('{}'); });
  web('util.diff', 'utils', 'Line diff', 'Show which lines differ between two texts.', { a: { type: 'string', required: true }, b: { type: 'string', required: true } }, ['diff', 'compare', 'changes'],
    async function (x) {
      var A = x.a.split('\n'), B = x.b.split('\n'), n = A.length, m = B.length; if (n * m > 4e6) throw new Error('texts too long for this tool');
      var L = []; for (var i = 0; i <= n; i++) { L.push(new Array(m + 1).fill(0)); }
      for (i = n - 1; i >= 0; i--) for (var j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
      var out = [], p = 0, q = 0; while (p < n && q < m) { if (A[p] === B[q]) { p++; q++; } else if (L[p + 1][q] >= L[p][q + 1]) out.push('- ' + A[p++]); else out.push('+ ' + B[q++]); }
      while (p < n) out.push('- ' + A[p++]); while (q < m) out.push('+ ' + B[q++]); return out.join('\n') || 'no differences';
    }, async function () { });
  web('util.base64', 'utils', 'Base64', 'Encode or decode text as Base64. mode: encode or decode.', { text: { type: 'string', required: true }, mode: { type: 'string', required: true } }, ['base64', 'encode', 'decode'],
    async function (a) { if (a.mode === 'decode') return decodeURIComponent(escape(atob(a.text))); return btoa(unescape(encodeURIComponent(a.text))); }, async function () { });
  web('util.regex', 'utils', 'Test a regex', 'Run a JavaScript regular expression on text and list matches.', { pattern: { type: 'string', required: true }, text: { type: 'string', required: true }, flags: 'string' }, ['regex', 'pattern', 'match'],
    async function (a) { if (a.pattern.length > 300 || a.text.length > 20000) throw new Error('too long'); var re = new RegExp(a.pattern, (a.flags || 'g').replace(/[^gimsuy]/g, '')), out = [], m; var g = re.global; var guard = 0; while ((m = re.exec(a.text)) && guard++ < 200) { out.push({ at: m.index, match: m[0], groups: m.slice(1) }); if (!g) break; if (m[0] === '') re.lastIndex++; } return out; }, async function () { });

  // P7 post-10, idea 2, slice 3: the page's own project write. The fix loop's patch must land in the map the app's output check
  // reads (runCheck, app3.js) and the preview draws (render, app.js) - fs.write is the helper's real disk, which neither sees.
  // Additive: a new tool, nothing existing changed. No network, and nothing here runs on its own.
  // One limit on a file's size, and it is the registry's own: checkArgs (core/forge-tools.js) refuses a string argument longer
  // than 20,000 characters, so a second cap here would be dead code. The fix loop's proposer refuses a file that large before
  // it ever reaches this tool, so the user gets a named refusal instead of "argument too long".
  var BAD_NAMES = ['__proto__', 'constructor', 'prototype'];
  function badPath(p) {
    if (typeof p !== 'string' || !p.trim()) return 'the path is empty';
    if (p.length > 300) return 'the path is too long';
    if (/^[\\/]/.test(p) || /^[A-Za-z]:/.test(p)) return 'the path must be relative to the project';
    if (p.split(/[\\/]/).some(function (x) { return x === '..' || x === '.'; })) return 'the path must not walk up the project';
    if (BAD_NAMES.indexOf(p) >= 0) return 'that is not a file name';
    if (/[\u0000]/.test(p)) return 'the path has a control character';
    return null;
  }
  T.register({
    id: 'project.write', group: 'project', tier: 'browser', risk: 'write',
    title: 'Write a project file', desc: 'Create or replace one file in the project the preview and the output check read. Undo restores it.',
    args: { path: { type: 'string', required: true }, content: { type: 'string', required: true } },
    keywords: ['write', 'file', 'project', 'fix', 'edit', 'save', 'ملف'],
    check: async function () { if (!(root.Forge && root.Forge.state && typeof root.Forge.state.getFiles === 'function')) throw new Error('the project is not loaded'); },
    run: function (a) {
      var bad = badPath(a.path); if (bad) throw new Error(bad);
      if (typeof a.content !== 'string') throw new Error('the content must be text');
      // The page keeps its project in V5's own map, and Forge.state.replaceFiles is the ONE write that keeps the editor, the
      // preview and save() in step with the mirror Forge.state.files. Mutating Forge.state.getFiles() and calling save() instead
      // wrote into a map the V6 facade had already replaced, and the next save() repointed the mirror at that old map: a project
      // written through the facade (the site scaffold) disappeared, and the write looked like it had destroyed every other file.
      var write = root.Forge.v6write;
      if (!root.Forge.state || typeof root.Forge.state.getFiles !== 'function' || typeof write !== 'function') throw new Error('the project is not loaded');
      var before = root.Forge.state.getFiles();
      var next = Object.assign({}, before);
      next[a.path] = a.content;
      try {
        // The declared owner for the files key: 'brain' is already a writer for it, so the write is the documented one and not a
        // second path into the store.
        write('brain', 'replaceFiles', next, 'fix write');
      } catch (e) {
        // save() writes localStorage with no try/catch (app.js), so a full or blocked store throws AFTER the map changed. Put the
        // project back exactly and refuse: it must never hold a change that was not persisted.
        try { write('brain', 'replaceFiles', before, 'fix write rollback'); } catch (e2) { /* the project keeps what it has */ }
        throw new Error('the file was not saved (storage is full or blocked): nothing was changed');
      }
      if (typeof root.render === 'function') root.render();
      return { path: a.path, chars: a.content.length };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
