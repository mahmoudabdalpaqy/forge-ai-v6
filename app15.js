// app15.js: additive safety layer. Wraps existing functions; the base files are not edited.
// Every part has its own kill switch: localStorage 'forge.hard.<name>' = 'off' (or 'forge.addons' = 'off' for all).
(function () {
  'use strict';
  if (LS.getItem('forge.addons') === 'off') return;
  var H = Forge.hardening;
  var on = function (n) { return LS.getItem('forge.hard.' + n) !== 'off'; };

  // ---- #4: unsafe paths never reach the files map or the zip ----
  // D3, TD-01: this was a reassignment of the ask global; it is the named step "safe-paths" now, registered by this file in load
  // order. The body is unchanged.
  Forge.ai.pipeline.use('ask','safe-paths',async function (args, next) {
    var opt = args[2];
    var r = await next(args);
    if (on('paths') && r && r.ok && typeof r.out === 'string' && !(opt && opt.list)) {
      var s = H.sanitizeReplyPaths(r.out);
      if (s.dropped.length) { r.out = s.text; try { Forge.errors.record(new Error('blocked unsafe path'), 'UNSAFE_PATH_BLOCKED', { count: s.dropped.length }); } catch (e) {} }
    }
    return r;
  });
  ask = Forge.ai.bind('ask');

  // ---- #1: model-written Python runs in an isolated frame, not in the main page ----
  // The frame has an opaque origin (sandbox without allow-same-origin): it cannot read window.Forge, keys or storage.
  var PY_SRC = '<script>(function(){var py=null,loading=null;function load(){if(py)return Promise.resolve(py);if(loading)return loading;' +
    'loading=new Promise(function(ok,no){var s=document.createElement("script");s.src="https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js";s.integrity="sha384-i3R37b3tF+HWudsUf1VSEOY2YxwSNMqY8DQa9Z0O3xh+NkJ9o+yjcGyIi5huj+nB";s.crossOrigin="anonymous";s.onload=function(){loadPyodide().then(function(p){py=p;ok(p)},no)};s.onerror=function(){no(new Error("could not load Python"))};document.head.appendChild(s)});return loading}' +
    'addEventListener("message",function(e){var m=e.data;if(!m||m.t!=="run")return;var buf="";load().then(function(p){p.setStdout({batched:function(t){buf+=t+"\\n"}});p.setStderr({batched:function(t){buf+=t+"\\n"}});' +
    'var fm=m.files||{};Object.keys(fm).forEach(function(k){if(k.slice(-3)===".py"){var d=k.split("/").slice(0,-1).join("/");if(d){try{p.FS.mkdirTree(d)}catch(x){}}p.FS.writeFile(k,fm[k])}});' +
    'return p.runPythonAsync(m.code).then(function(){parent.postMessage({t:"done",id:m.id,ok:true,out:buf},"*")},function(err){parent.postMessage({t:"done",id:m.id,ok:false,out:buf+String(err&&err.message||err).split("\\n").slice(-8).join("\\n")},"*")})}).catch(function(err){parent.postMessage({t:"done",id:m.id,ok:false,out:String(err&&err.message||err)},"*")})});parent.postMessage({t:"ready"},"*")})()<\/script>';
  var fr = null, ready = null, pending = {}, seq = 0;
  function killFrame() { window.removeEventListener('message', onMsg); if (fr && fr.parentNode) fr.parentNode.removeChild(fr); fr = null; ready = null; Object.keys(pending).forEach(function (k) { pending[k]({ ok: false, out: 'Python stopped.' }); delete pending[k]; }); }
  function ensureFrame() {
    if (fr) return ready;
    fr = document.createElement('iframe'); fr.setAttribute('sandbox', 'allow-scripts'); fr.setAttribute('referrerpolicy', 'no-referrer');
    fr.style.cssText = 'display:none;width:0;height:0;border:0'; fr.srcdoc = PY_SRC;
    ready = new Promise(function (ok) { fr._ok = ok; });
    window.addEventListener('message', onMsg);
    document.body.appendChild(fr); return ready;
  }
  var onMsg = function (e) {
    if (!fr || e.source !== fr.contentWindow) return;
    var m = e.data; if (!m || typeof m !== 'object') return;
    if (m.t === 'ready' && fr._ok) { fr._ok(); return; }
    if (m.t === 'done' && pending[m.id]) { var f = pending[m.id]; delete pending[m.id]; f({ ok: !!m.ok, out: String(m.out || '') }); }
  };
  var _runPy15 = runPy;
  runPy = async function (code, fileMap) {
    if (!on('pyiso') || typeof HTMLIFrameElement === 'undefined' || !('srcdoc' in HTMLIFrameElement.prototype)) return _runPy15(code, fileMap);
    await ensureFrame();
    var fm = {}; Object.entries(fileMap || files).forEach(function (kv) { if (typeof kv[1] === 'string' && kv[0].slice(-3) === '.py') fm[kv[0]] = kv[1]; });
    var id = ++seq;
    return new Promise(function (res) {
      var timer = setTimeout(function () { if (pending[id]) { delete pending[id]; res({ ok: false, out: 'Python took longer than 90 seconds and was stopped.' }); killFrame(); } }, 90000);
      pending[id] = function (r) { clearTimeout(timer); res(r); };
      fr.contentWindow.postMessage({ t: 'run', id: id, code: String(code), files: fm }, '*');
    });
  };
  Forge.hardeningState = { pyIsolated: function () { return on('pyiso'); }, killPython: killFrame };

  // ---- #2: a "custom" endpoint only counts as local when the host really is localhost / 127.x / ::1 ----
  if (on('localurl') && Forge.models && typeof Forge.models.discoverLocalEndpoints === 'function') {
    var _disc = Forge.models.discoverLocalEndpoints;
    Forge.models.discoverLocalEndpoints = function () {
      return _disc.apply(this, arguments).filter(function (x) { return !(x && x.source === 'forge.cfg' && x.providerId === 'openai-local' && !H.isLocalUrl(x.baseUrl)); });
    };
  }

  // ---- #3: JSZip comes from our own repo (vendor/), not a CDN. Pyodide.js is pinned with an integrity hash (see PY_SRC) ----
  if (on('vendor') && !window.JSZip && document.head && typeof document.head.appendChild === 'function') {
    var js = document.createElement('script'); js.src = 'vendor/jszip-3.10.1.min.js'; js.async = true;
    js.onerror = function () { /* base loader falls back to the CDN if the local file is missing */ };
    document.head.appendChild(js);
  }

  // ---- #5: Gemini key goes in a header, not in the URL ----
  if (on('keyheader') && typeof window.fetch === 'function') {
    var _fetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var mv = H.moveGeminiKey(url);
        if (mv && typeof input === 'string') {
          init = Object.assign({}, init || {});
          var h = new Headers(init.headers || {}); h.set('x-goog-api-key', mv.key); init.headers = h;
          return _fetch(mv.url, init);
        }
      } catch (e) {}
      return _fetch(input, init);
    };
  }

  // ---- #6: CSP meta tag in the preview page ----
  if (on('csp') && typeof assemble === 'function') {
    var _asm = assemble;
    assemble = function () { return H.addCsp(_asm.apply(this, arguments)); };
  }

  // ---- #7: size/count limits on a reply, and a "what changed" note with one-tap undo ----
  // D3, TD-01: the reply cap was a reassignment of the ask global; it is the named step "cap-reply" now. capNote stays in this
  // closure because the after-reply note below reads it.
  Forge.ai.pipeline.use('ask','cap-reply',async function (args, next) {
    var opt = args[2];
    var r = await next(args);
    if (on('limits') && r && r.ok && typeof r.out === 'string' && !(opt && opt.list)) {
      var c = H.capReply(r.out, files);
      if (c.dropped.length) { r.out = c.text; capNote = c.dropped; }
    }
    return r;
  });
  ask = Forge.ai.bind('ask');
  var capNote = null;
  var _send15 = send;
  send = async function (auto) {
    var before = on('limits') ? JSON.parse(JSON.stringify(files)) : null;
    capNote = null;
    var res = await _send15(auto);
    try {
      if (before) {
        var df = H.diffFiles(before, files);
        var written = []; try { (Forge.toolChanges || []).forEach(function (c) { if (c && c.path) written.push(String(c.path).replace(/\\/g, '/')); }); } catch (e) { written = []; }
        var onDisk = df.added.concat(df.changed).filter(function (p) { return written.indexOf(String(p).replace(/\\/g, '/')) >= 0; });
        var note = H.changeNote({ diff: df, onDisk: onDisk, capNote: capNote, probeNote: (function(){var pf=Forge.workflow&&Forge.workflow.probeFailed;return pf&&pf.paths&&pf.paths.length?'Probe: '+pf.paths.join(', ')+' did not do what was asked - '+pf.reason:''})() });
        if (note.text) {
          var old = document.querySelector('#log .diffnote'); if (old) old.remove();
          var box = add('sys diffnote', note.text); box.style.cssText += ';padding:8px;border:1px solid #2f4a78;border-radius:10px;white-space:pre-wrap';
          if (note.canUndo) { var b = document.createElement('button'); b.textContent = 'Undo this change'; b.style.marginTop = '6px'; b.onclick = function () { var u = $('#undo'); if (u) u.click(); box.textContent = 'Undone.'; }; box.appendChild(document.createElement('br')); box.appendChild(b); }
          $('#log').scrollTop = 1e9;
        }
      }
    } catch (e) { Forge.errors.record(e, 'DIFF_NOTE_ERROR'); }
    return res;
  };

  // ---- #10: tell him when the browser storage is full (the base behavior is unchanged) ----
  if (on('quota') && window.Storage && Storage.prototype && !Storage.prototype.__forgeQuota) {
    var _set = Storage.prototype.setItem, warned = 0;
    Storage.prototype.setItem = function (k, v) {
      try { return _set.call(this, k, v); }
      catch (e) {
        if (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014) && Date.now() - warned > 60000) {
          warned = Date.now();
          try { var st = document.querySelector('#stat'); if (st) st.textContent = 'Browser storage is FULL. Your latest work may not be saved. Download the zip now.'; if (window.add) add('sys err', 'Browser storage is full, so your latest work may not be saved. Download the project (zip) now and free some space (delete old projects).'); } catch (x) {}
        }
        throw e;
      }
    };
    Storage.prototype.__forgeQuota = true;
  }

  Forge.modules.register('app15', { layer: 'security', responsibility: 'Additive safety layer: path blocking, isolated Python', exports: ['Forge.hardeningState'] });
})();
