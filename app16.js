// app16.js: Tools panel, tool loop and team runs. Additive: new files only, the base is not changed.
// Switches (localStorage): forge.tools=off hides the Tools button and turns every tool off.
// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act allows write/run tools (default: ask = read only). Every visible word comes from the shell's table (`shell.tools.*`, `shell.how.*`) through sh(), the English here is the fallback a page without the table reads, and Forge.shellPainted repaints the panel.
(function () {
  'use strict';
  if (LS.getItem('forge.tools') === 'off' || !Forge.tools || !Forge.agent) return;
  var T = Forge.tools, A = Forge.agent, H = Forge.helper, R = Forge.roles;
  T.configure({ store: LS, helper: H });
  H.configure({ store: LS });
  function agentOn() { return LS.getItem('forge.agent') === 'on'; }
  function toolMode() { return LS.getItem('forge.toolmode') === 'act' ? 'act' : 'ask'; }
  function el(tag, props, kids) { var e = document.createElement(tag); Object.keys(props || {}).forEach(function (k) { if (k === 'style') e.style.cssText = props[k]; else if (k === 'text') e.textContent = props[k]; else if (k === 'onclick') e.onclick = props[k]; else if (k.indexOf('-') > 0) e.setAttribute(k, props[k]); else e[k] = props[k]; }); (kids || []).forEach(function (c) { e.appendChild(c); }); return e; }
  var BOX = 'border:1px solid #2f4a78;border-radius:10px;padding:8px;margin:8px 0;background:rgba(20,36,66,.5)';

  // 1) the tool loop: wraps ask() for the main chat only
  // D3, TD-01: this was a reassignment of the ask global; it is the named step "tools-loop" now, registered by this file in
  // load order. The body is unchanged apart from calling the rest of the chain where it called the previous binding.
  Forge.ai.pipeline.use('ask','tools-loop',async function (args, next) {
    var msgs = args[0], d = args[1], opt = args[2];
    var call = function (m, d2, o2) { var a = args.slice(); a[0] = m; a[1] = d2; a[2] = o2; return next(a); };
    var main = msgs && msgs[0] && typeof msgs[0].content === 'string' && msgs[0].content.startsWith(SYS.slice(0, 60));
    if (!agentOn() || !main || (opt && opt.list)) return call(msgs, d, opt);
    var last = msgs[msgs.length - 1], text = last && typeof last.content === 'string' ? last.content : '';
    var ins = A.instructions(T, text, null);
    if (!ins) return call(msgs, d, opt);
    var base = msgs.slice(); base[0] = { role: 'system', content: msgs[0].content + '\n\n' + ins };
    var resultTexts = [];
    var convo = base, r, used = [];
    for (var round = 0; round <= A.MAX_ROUNDS; round++) {
      r = await call(convo, d, opt);
      if (!r || !r.ok || typeof r.out !== 'string') return r;
      var calls = A.parseCalls(r.out);
      if (!calls.length || round === A.MAX_ROUNDS) break;
      // provenance: a run command that echoes earlier tool output, or runs a file the AI wrote this session, is flagged for the approver
      var hay = resultTexts.join('\n');
      calls.forEach(function (c) {
        if (!c.args || typeof c.args !== 'object') return;
        var hit = Object.keys(c.args).some(function (k) {
          var v = c.args[k];
          if (typeof v !== 'string') return false;
          if (v.length >= 8 && hay.indexOf(v) >= 0) return true;
          return changes.some(function (ch) { return ch.path && v.length >= 3 && (ch.path === v || ch.path.slice(-v.length - 1) === '/' + v || v.slice(-ch.path.length - 1) === '/' + ch.path); });
        });
        if (hit) c.args.fromContent = true;
      });
      var res = await A.runCalls(calls, T, toolMode(), {
        before: function (t, c) { add('sys', t.risk === 'run' ? S16('shell.tools.note.tool.ask', { id: t.id }, 'Tool: ' + t.id + ' (asked for your approval on the computer helper)') : S16('shell.tools.note.tool', { id: t.id }, 'Tool: ' + t.id)); },
        after: function (t, c, x) { used.push(t.id + (x.ok ? '' : ' (failed)')); if (t.id === 'fs.write' && x.ok && x.result && x.result.undoId) { changes.push({ path: x.result.path, undoId: x.result.undoId, created: x.result.created }); add('sys', S16('shell.tools.note.wrote', { path: x.result.path }, 'Wrote ' + x.result.path + '. Undo is in Tools > Files changed.')); } }
      });
      var fmt = A.formatResults(res); resultTexts.push(fmt);
      convo = convo.concat([{ role: 'assistant', content: r.out }, { role: 'user', content: fmt + '\nContinue. If you have what you need, answer the user now without a tool block.' }]);
    }
    r.out = A.stripCalls(r.out) || 'Done.';
    if (used.length) r.out += '\n\n(Tools used: ' + used.join(', ') + ')';
    return r;
  });
  ask = Forge.ai.bind('ask');

  // One shell string, from the table, with the English in this file as the fallback a page without the table still reads.
  function S16(k, v, f) { try { return Forge.shellStr(k, v, f); } catch (e) { return f; } }
  // A tool's name: the Arabic label the tools panel already draws (packages/tool-runtime/labels.js, one entry per id), so the
  // same tool cannot read Arabic in one panel and English in the other. English keeps the registry's own title, the Latin id
  // stays on the row either way (it is what the chat and the docs call the tool), and project.write is Latin in both by decision.
  function lang16() {
    try { var d = document.documentElement.getAttribute('lang'); if (d) return d === 'en' ? 'en' : 'ar'; } catch (e) { /* fall through */ }
    try { return LS.getItem('forge.ui.lang') === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; }
  }
  function name16(id, t) {
    try {
      // The tool runtime is a browser global another script creates, so it is read off window: a page that has not loaded it yet
      // keeps the registry title instead of throwing halfway through the list.
      var L = /** @type {any} */ (window)['ForgeToolRuntime'];
      if (L && typeof L.toolLabel === 'function' && lang16() === 'ar') return L.toolLabel(id, 'ar');
    } catch (e) { /* the registry title is the fallback, the same way every other string here falls back */ }
    return t.title;
  }
  // 2) the panel: left menu on wide screens, top tabs on phones
  var CSS = '#toolspanel{position:fixed;inset:0;z-index:9999;display:none;background:#0a101c;color:#e6edf7;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic","Noto Naskh Arabic","Geeza Pro","Al Bayan",Tahoma,sans-serif;flex-direction:column}'
    + '#toolspanel.open{display:flex}#toolspanel *{box-sizing:border-box}'
    + '#toolspanel .tp-top{display:flex;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid #22324f;background:#0d1626}'
    + '#toolspanel .tp-top h2{margin:0;font-size:18px;flex:1}'
    + '#toolspanel .tp-body{flex:1;display:flex;min-height:0}'
    + '#toolspanel nav{width:210px;border-inline-end:1px solid #22324f;padding:10px;display:flex;flex-direction:column;gap:4px;background:#0c1423;overflow:auto;justify-content:flex-start}'
    + '#toolspanel nav button{flex:none;height:auto;min-height:0;display:flex;justify-content:space-between;align-items:center;text-align:start;padding:10px 12px;border-radius:9px;border:1px solid transparent;background:none;color:#b9c8e2;font:inherit;cursor:pointer}'
    + '#toolspanel nav button.on{background:#17284a;color:#fff;border-color:#2f4a78}#toolspanel nav button:hover{background:#13213d}'
    + '#toolspanel main{flex:1;overflow:auto;padding:18px 22px}#toolspanel .tp-in{max-width:880px;margin:0 auto}'
    + '#toolspanel h3{margin:0 0 6px;font-size:17px}#toolspanel p.s,#toolspanel .s{color:#9fb2d3;font-size:13px}'
    + '#toolspanel .card{border:1px solid #27395c;border-radius:12px;padding:14px 16px;margin:12px 0;background:#0f1a2e}'
    + '#toolspanel .card.warn{border-color:#c9a227;background:#1b1707}#toolspanel .card.ok{border-color:#2d7a4a}'
    + '#toolspanel button.b{padding:9px 16px;border-radius:9px;border:1px solid #3a5a96;background:#1d3566;color:#fff;font:inherit;cursor:pointer}'
    + '#toolspanel button.b.go{background:#1f6b3d;border-color:#2d9a58}#toolspanel button.b.no{background:#5a1f26;border-color:#9a2d3a}#toolspanel button.b.ghost{background:none}'
    + '#toolspanel button:disabled{opacity:.5}#toolspanel input,#toolspanel textarea{width:100%;padding:10px 12px;border-radius:9px;border:1px solid #33497a;background:#08101d;color:#fff;font:inherit}'
    + '#toolspanel code,#toolspanel pre{background:#060b14;border:1px solid #1d2c47;border-radius:8px;padding:6px 9px;display:block;white-space:pre-wrap;word-break:break-word;font:13px ui-monospace,Consolas,monospace;margin:6px 0}'
    + '#toolspanel .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}#toolspanel .grow{flex:1;min-width:160px}'
    + '#toolspanel .dot{width:10px;height:10px;border-radius:50%;display:inline-block;background:#667}#toolspanel .dot.g{background:#3ddc84}#toolspanel .dot.r{background:#ff5d5d}#toolspanel .dot.a{background:#ffb454}'
    + '#toolspanel .badge{background:#c9a227;color:#000;border-radius:10px;padding:0 8px;font-size:12px;font-weight:700}'
    + '#toolspanel .steps{counter-reset:s;display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}'
    + '#toolspanel .step{border:1px solid #27395c;border-radius:12px;padding:12px;background:#0b1424;counter-increment:s}#toolspanel .step:before{content:counter(s);display:inline-flex;width:24px;height:24px;border-radius:50%;background:#2f4a78;align-items:center;justify-content:center;margin-inline-end:8px;font-weight:700}'
    + '#toolspanel .tool{display:flex;gap:10px;align-items:center;padding:7px 10px;border-radius:8px;border:1px solid #1d2c47;margin:4px 0;background:#0b1424}#toolspanel .tool .nm{flex:1;min-width:0}#toolspanel .tool .nm b{font-weight:600}'
    + '#toolspanel .sw{min-width:52px;padding:4px 10px;border-radius:14px;border:1px solid #3a5a96;background:#17284a;color:#fff;cursor:pointer;font:inherit;font-size:13px}#toolspanel .sw.on{background:#1f6b3d;border-color:#2d9a58}'
    + '#toolspanel .tag{font-size:11px;padding:1px 7px;border-radius:8px;background:#1d2c47;color:#9fb2d3}#toolspanel .tag.pc{background:#3a2a5a;color:#d7c3ff}'
    + '#toolspanel table{width:100%;border-collapse:collapse;font-size:13px}#toolspanel td{padding:5px 8px;border-bottom:1px solid #1d2c47;vertical-align:top}'
    // On a phone the seven tabs wrap into rows instead of scrolling sideways: a tab half off the edge reads as a clipped control,
    // and the reviewer measures exactly that. Wrapping keeps every label whole (measured per tab in tools-overlay-380).
    + '@media(max-width:720px){#toolspanel .tp-body{flex-direction:column}#toolspanel nav{width:auto;flex-direction:row;flex-wrap:wrap;border-inline-end:0;border-bottom:1px solid #22324f;overflow:visible}#toolspanel nav button{white-space:nowrap;flex:0 0 auto}#toolspanel main{padding:12px}}'
    + '#toolsbtn{position:relative}#toolsbtn .dot{width:8px;height:8px;border-radius:50%;display:inline-block;margin-inline-start:5px;background:#667}#toolsbtn .dot.g{background:#3ddc84}#toolsbtn .dot.a{background:#ffb454}'
    // The header row carries the mode buttons, New, "?" and Tools. With both of the new controls in it the row is 441px wide
    // and a 380px phone clips the last 2px of the "?" - measured in tests/browser/tools-overlay-380.playwright.mjs. It wraps.
    + '@media(max-width:520px){#app>header{flex-wrap:wrap;row-gap:6px}}';
  var st0 = document.createElement('style'); st0.textContent = CSS; document.head.appendChild(st0);
  var panel = null, tabs = {}, cur = 'connect', pending = [], changes = [], main = null, navBtns = {}, banners = {}, h2 = null, closeBtn = null, btn = null, btnText = null;
  var btnDot = null;
  function paintBtn() {
    if (btnText) btnText.nodeValue = S16('shell.tools.btn', null, 'Tools');
    if (!btnDot) return;
    btnDot.className = 'dot ' + (pending.length ? 'a' : H.connected() ? 'g' : '');
    btnDot.title = pending.length ? S16('shell.tools.btn.pending', { n: pending.length }, pending.length + ' waiting for approval') : H.connected() ? S16('shell.tools.btn.connected', null, 'Computer helper connected') : S16('shell.tools.btn.off', null, 'Helper not connected');
  }
  function sw(key, defOn, onChange) {
    var on = LS.getItem(key) === 'on' || (LS.getItem(key) !== 'off' && defOn);
    var b = el('button', { className: 'sw' + (on ? ' on' : ''), type: 'button', text: on ? S16('shell.tools.set.on', null, 'ON') : S16('shell.tools.set.off', null, 'OFF') });
    b.onclick = function () { on = !on; LS.setItem(key, on ? 'on' : 'off'); b.className = 'sw' + (on ? ' on' : ''); b.textContent = on ? S16('shell.tools.set.on', null, 'ON') : S16('shell.tools.set.off', null, 'OFF'); if (onChange) onChange(on); };
    return b;
  }
  function btn2(text, cls, fn) { return el('button', { className: 'b ' + (cls || ''), type: 'button', text: text, onclick: fn }); }
  function show(name) { cur = name; Object.keys(navBtns).forEach(function (k) { navBtns[k].className = k === name ? 'on' : ''; }); main.textContent = ''; var w = el('div', { className: 'tp-in' }); main.appendChild(w); tabs[name](w); paintNav(); }
  function paintNav() { var n = navBtns.approvals; if (n) { n.textContent = ''; n.appendChild(el('span', { text: S16('shell.tools.nav.approvals', null, 'Approvals') })); if (pending.length) n.appendChild(el('span', { className: 'badge', text: String(pending.length) })); } paintBtn(); }
  // The panel is built once, so a language change has to name its own parts again: the title, the close button and the seven tabs.
  function relabel() {
    if (h2) h2.textContent = S16('shell.tools.title', null, 'Forge tools');
    if (closeBtn) closeBtn.textContent = S16('shell.tools.close', null, 'Close');
    if (panel) panel.setAttribute('aria-label', S16('shell.tools.aria', null, 'Tools and team'));
    NAV.forEach(function (n) { if (navBtns[n[0]]) navBtns[n[0]].textContent = S16(n[1], null, n[2]); });
    paintBtn();
  }
  function repaint() { relabel(); if (panel) show(cur); }

  // pairing screen
  tabs.connect = function (w) {
    var on = H.connected();
    w.appendChild(el('h3', { text: S16('shell.tools.helper.title', null, 'Computer helper') }));
    w.appendChild(el('p', { className: 's', text: S16('shell.tools.helper.lead', null, 'The helper is a small program on your own computer. It lets Forge read your project files, run compilers and tests, and use local models. It only listens on your computer, asks before every command, and keeps a log you can read.') }));
    var stat = el('div', { className: 'card ' + (on ? 'ok' : '') }, [el('div', { className: 'row' }, [el('span', { className: 'dot ' + (on ? 'g' : '') }), el('b', { text: on ? S16('shell.tools.helper.connected', null, 'Connected') : S16('shell.tools.helper.off', null, 'Not connected') }), el('span', { className: 's grow', text: on ? S16('shell.tools.helper.address', { url: H.url() }, 'Address: ' + H.url()) : S16('shell.tools.helper.steps', null, 'Follow the three steps below.') }), on ? btn2(S16('shell.tools.helper.disconnect', null, 'Disconnect'), 'ghost', async function () { await H.disconnect(); show('connect'); }) : el('span')])]);
    w.appendChild(stat);
    if (!on) {
      var steps = el('div', { className: 'steps' });
      steps.appendChild(el('div', { className: 'step' }, [el('b', { text: S16('shell.tools.helper.step1', null, 'Start the helper') }), el('p', { className: 's', text: S16('shell.tools.helper.step1.body', null, 'On your computer open a terminal in the Forge folder and run:') }), el('code', { text: 'node helper/forge-helper.cjs\n  --root "C:\\forge-projects"' }), el('p', { className: 's', text: S16('shell.tools.helper.step1.root', null, 'The folder after --root is the only place Forge may touch.') })]));
      steps.appendChild(el('div', { className: 'step' }, [el('b', { text: S16('shell.tools.helper.step2', null, 'Read the code') }), el('p', { className: 's', text: S16('shell.tools.helper.step2.body', null, 'The helper window prints a 6-digit pairing code. It works once.') })]));
      var urlIn = el('input', { value: H.url(), 'aria-label': S16('shell.tools.helper.addr', null, 'Helper address') }), codeIn = el('input', { placeholder: S16('shell.tools.helper.code', null, '6-digit code'), inputMode: 'numeric', maxLength: 6, style: 'font-size:22px;letter-spacing:6px;text-align:center;margin-top:8px', 'aria-label': S16('shell.tools.helper.code.aria', null, 'Pairing code') });
      var msg = el('div', { style: 'color:#ffb454;margin-top:8px;min-height:20px' });
      var go = btn2(S16('shell.tools.helper.connect', null, 'Connect'), 'go', async function () {
        msg.textContent = ''; go.disabled = true;
        try { H.setUrl(urlIn.value.trim()); if (!(await H.ping())) throw new Error(S16('shell.tools.helper.ping.fail', null, 'The helper is not running at this address. Start it first (step 1).')); await H.pair(codeIn.value); show('connect'); paintBtn(); }
        catch (e) { msg.textContent = e.message; go.disabled = false; }
      });
      steps.appendChild(el('div', { className: 'step' }, [el('b', { text: S16('shell.tools.helper.step3', null, 'Connect') }), codeIn, el('div', { style: 'margin-top:8px' }, [go]), msg]));
      w.appendChild(steps);
      w.appendChild(el('details', { className: 'card' }, [el('summary', { text: S16('shell.tools.helper.adv', null, 'Using your phone? Advanced') }), el('p', { className: 's', text: S16('shell.tools.helper.adv.body', null, 'From a phone use your own Tailscale address (https://NAME.ts.net, free). Start the helper with --host NAME.ts.net and run "tailscale serve" on the computer. Only your own devices can reach it.') }), el('div', { className: 's', text: S16('shell.tools.helper.addr', null, 'Helper address') }), urlIn]));
    } else {
      H.call('/info').then(function (i) { w.appendChild(el('div', { className: 'card' }, [el('b', { text: S16('shell.tools.helper.roots', null, 'What this helper may touch') }), el('div', { className: 's', text: S16('shell.tools.helper.roots.allowed', null, 'Allowed folders:') }), el('pre', { text: i.roots.join('\n') }), el('div', { className: 's', text: S16('shell.tools.helper.approve.mode', { mode: i.approveMode === 'ui' ? S16('shell.tools.helper.approve.ui', null, 'you approve in Forge') : S16('shell.tools.helper.approve.win', null, 'you approve in the helper window') }, 'Approval mode: ' + (i.approveMode === 'ui' ? 'you approve in Forge' : 'you approve in the helper window')) + '. ' + S16('shell.tools.helper.blocked', null, 'Shells, curl, registry, format and similar programs are always blocked.') })])); }).catch(function (e) { w.appendChild(el('div', { className: 'card warn', text: S16('shell.tools.helper.info.fail', { err: e.message }, 'Could not read helper info: ' + e.message) })); });
      H.call('/toolchains').then(function (t) { var names = Object.keys(t.tools); w.appendChild(el('div', { className: 'card' }, [el('b', { text: S16('shell.tools.helper.found', { n: names.length }, 'Found on this computer (' + names.length + ')') }), el('div', { className: 's', text: names.length ? '' : S16('shell.tools.helper.none', null, 'Nothing found. Install Python, Node, a C++ compiler, .NET, Rust or Go to unlock their tools.') }), el('table', {}, names.map(function (n) { return el('tr', {}, [el('td', { text: n }), el('td', { className: 's', text: t.tools[n] })]); }))])); }).catch(function () {});
    }
  };
  // approvals
  tabs.approvals = function (w) {
    w.appendChild(el('h3', { text: S16('shell.tools.appr.title', null, 'Approvals') }));
    H.call('/info').then(function (info) {
      var uiMode = info.approveMode === 'ui';
      if (!uiMode) w.appendChild(el('div', { className: 'card warn', text: S16('shell.tools.appr.win.warn', null, 'Commands are approved in the helper window on this computer (the safer default). Answer there. Starting the helper with --approve ui moves approval here, but then any script in this page could approve commands.') }));
      w.appendChild(el('p', { className: 's', text: S16('shell.tools.appr.lead', null, 'Nothing runs on your computer until you approve it. Read the command first. Amber warnings mean it does something extra, like installing or running inline code.') }));
      if (!pending.length) w.appendChild(el('div', { className: 'card s', text: S16('shell.tools.appr.none', null, 'Nothing is waiting. When a tool needs to run a command, it shows up here and in the chat.') }));
      pending.forEach(function (a) {
        var box = el('div', { className: 'card' + (a.flags && a.flags.length ? ' warn' : '') }, [el('b', { text: S16('shell.tools.appr.run', null, 'Run this command?') }), el('code', { text: a.command }), el('div', { className: 's', text: S16('shell.tools.appr.cwd', { cwd: a.cwd }, 'In folder: ' + a.cwd) })]);
        if (a.flags && a.flags.length) box.appendChild(el('div', { style: 'color:#ffb454;margin:6px 0', text: S16('shell.tools.appr.warn', { flags: a.flags.join('; ') }, 'Warning: ' + a.flags.join('; ')) }));
        if (uiMode) {
          var r = el('div', { className: 'row' });
          var done = function (t) { pending = pending.filter(function (x) { return x.id !== a.id; }); show('approvals'); add('sys', t); };
          r.appendChild(btn2(S16('shell.tools.appr.approve', null, 'Approve'), 'go', function () { H.approve(a.id, true).then(function () { done(S16('shell.tools.appr.approved', { cmd: a.command }, 'Approved: ' + a.command)); }).catch(function (e) { done(S16('shell.tools.appr.approve.fail', { err: e.message }, 'Could not approve: ' + e.message)); }); }));
          r.appendChild(btn2(S16('shell.tools.appr.deny', null, 'Deny'), 'no', function () { H.approve(a.id, false).then(function () { done(S16('shell.tools.appr.denied', { cmd: a.command }, 'Denied: ' + a.command)); }); }));
          box.appendChild(r);
        }
        w.appendChild(box);
      });
    }).catch(function () { w.appendChild(el('div', { className: 'card warn', text: S16('shell.tools.appr.info.fail', null, 'Could not read helper info.') })); });
  };
  H.onApproval(function (a) {
    pending.push(a); paintNav();
    var where = a.approveMode === 'ui' ? S16('shell.tools.appr.where.ui', null, 'Open Tools > Approvals.') : a.approveMode === 'terminal' ? S16('shell.tools.appr.where.term', null, 'Approve it in the helper window on this computer.') : S16('shell.tools.appr.where.both', null, 'Open Tools > Approvals or answer in the helper window.');
    var m = add('sys', S16('shell.tools.appr.waiting', { cmd: a.command, where: where }, 'A command is waiting for your approval: ' + a.command + '. ' + where)); m.style.cssText += ';border:1px solid #c9a227;border-radius:8px;padding:6px';
    banners[a.id] = { el: m, command: a.command };
    if (panel && panel.className.indexOf('open') >= 0 && cur === 'approvals') show('approvals');
  });
  H.onApprovalResolved(function (r) {
    var had = pending.length; pending = pending.filter(function (x) { return x.id !== r.id; });
    if (pending.length !== had) paintNav();
    var b = banners[r.id];
    if (b) {
      delete banners[r.id];
      var mode = r.approveMode === 'ui' ? '' : S16('shell.tools.appr.done.win', null, ' in the helper window');
      b.el.textContent = r.status === 'done' ? S16('shell.tools.appr.done', { mode: mode, cmd: b.command }, 'Approved' + mode + ': ' + b.command + '. It ran.') : r.status === 'denied' ? S16('shell.tools.appr.denied.ran', { cmd: b.command }, 'Denied: ' + b.command + '. It did not run.') : r.status === 'skipped' ? S16('shell.tools.appr.skipped', { cmd: b.command }, 'Not started: ' + b.command + '. Another command was still running.') : S16('shell.tools.appr.noanswer', { cmd: b.command }, 'No answer in time; cancelled: ' + b.command);
      b.el.style.borderColor = r.status === 'done' ? '#2d7a4a' : '#9a2d3a';
    }
    if (panel && panel.className.indexOf('open') >= 0 && cur === 'approvals') show('approvals');
  });
  // tools
  var health = {};
  tabs.tools = function (w) {
    // Two counts, two elements, each with its own noun and its own digit: one sentence with two numbers on either side of a
    // word reorders into nonsense in a right-to-left run inside a left-to-right page (the reviewer read it as "مقفلة من 83 ... 82").
    var bar = el('div', { className: 'row' }, [el('h3', { text: S16('shell.tools.tools.title', null, 'Tools'), style: 'margin:0' }), el('span', { className: 's grow', dir: 'rtl', text: S16('shell.tools.tools.on', { n: T.list({}).length }, T.list({}).length + ' on') }), el('span', { className: 's', dir: 'rtl', text: S16('shell.tools.tools.installed', { n: T.count() }, T.count() + ' installed') })]);
    var hb = btn2(S16('shell.tools.tools.check', null, 'Check tools'), '', async function () { hb.disabled = true; hb.textContent = S16('shell.tools.tools.checking', null, 'Checking...'); health = await T.health({}); show('tools'); });
    bar.appendChild(hb); w.appendChild(bar);
    w.appendChild(el('p', { className: 's', text: S16('shell.tools.tools.lead', null, 'Green = a real check passed. Gray = not checked yet. Red = failed. "Computer" tools need the helper. Each tool and each group has its own switch.') }));
    var g = T.groups();
    Object.keys(g).forEach(function (name) {
      var ids = g[name], tier = T.get(ids[0]).tier;
      var d = el('details', { className: 'card', open: false }, [el('summary', {}, [el('b', { text: name }), el('span', { className: 'tag' + (tier === 'pc' ? ' pc' : ''), style: 'margin-inline-start:8px', text: tier === 'pc' ? S16('shell.tools.tools.tier.pc', null, 'computer') : S16('shell.tools.tools.tier.web', null, 'browser') }), el('span', { className: 's', style: 'margin-inline-start:8px', text: ids.length === 1 ? S16('shell.tools.tools.n1', null, '1 tool') : S16('shell.tools.tools.n', { n: ids.length }, ids.length + ' tools') })])]);
      d.appendChild(el('div', { className: 'row', style: 'margin:8px 0' }, [el('span', { className: 'grow s', text: S16('shell.tools.tools.group', null, 'Whole group') }), sw('forge.tools.' + name, true)]));
      ids.forEach(function (id) {
        var t = T.get(id), h = health[id] || '', c = h === 'ok' ? 'g' : /^fail/.test(h) ? 'r' : h === 'needs-helper' ? 'a' : '';
        d.appendChild(el('div', { className: 'tool', title: t.desc }, [el('span', { className: 'dot ' + c }), el('div', { className: 'nm' }, [el('b', { text: name16(id, t) }), el('span', { className: 's', text: '  ' + id + (t.risk !== 'read' ? '  [' + t.risk + ']' : '') }), el('div', { className: 's', text: t.desc + (h && h !== 'ok' ? '  (' + h + ')' : '') })]), sw('forge.tool.' + id, t.defaultOn)]));
      });
      w.appendChild(d);
    });
  };
  // team
  tabs.team = function (w) {
    w.appendChild(el('h3', { text: S16('shell.tools.team.title', null, 'Specialist team') }));
    w.appendChild(el('p', { className: 's', text: S16('shell.tools.team.lead', { n: R.list().length }, R.list().length + ' roles. A role is a prompt and a tool list on the same model, run in a fixed order. They are only trusted where real tool output backs them (compile, lint, tests). Each role is one model call, so big jobs use more of your free quota.') }));
    var task = el('textarea', { placeholder: S16('shell.tools.team.ph', null, 'Describe the job: language, what to build...'), style: 'min-height:90px', 'aria-label': S16('shell.tools.team.job', null, 'Job for the team') });
    var planOut = el('div', { className: 's', style: 'margin:8px 0;white-space:pre-wrap' }), out = el('div', {});
    var run = btn2(S16('shell.tools.team.run', null, 'Run team'), 'go', async function () {
      var t = task.value.trim(); if (!t) return; var p = R.plan(t);
      planOut.textContent = S16('shell.tools.team.plan', { steps: p.steps.join(' → ') }, 'Plan: ' + p.steps.join(' → ')) + (p.verify.length ? S16('shell.tools.team.verify', { list: p.verify.join(', ') }, '\nChecks run by code: ' + p.verify.join(', ')) : '') + (H.connected() ? '' : S16('shell.tools.team.nohelper', null, '\nHelper not connected: compile and test checks cannot run.'));
      out.textContent = ''; run.disabled = true;
      try {
        var res = await R.run({ task: t, plan: p, tools: T, agent: A, mode: toolMode(), maxRounds: 3,
          ask: async function (sys, user) { var r = await ask([{ role: 'system', content: sys }, { role: 'user', content: user }], null, { list: true }); if (!r || !r.ok) throw new Error('the model did not answer'); return r.out; },
          onStep: function (s) { planOut.textContent = S16('shell.tools.team.working', { title: s.title, i: s.index + 1, n: s.total }, 'Working: ' + s.title + ' (' + (s.index + 1) + ' of ' + s.total + ')'); } });
        planOut.textContent = S16('shell.tools.team.done', null, 'Done.');
        res.report.forEach(function (x) { out.appendChild(el('div', { className: 'card' }, [el('b', { text: x.title }), el('pre', { text: x.text })])); });
        if (res.evidence) out.appendChild(el('div', { className: 'card ok' }, [el('b', { text: S16('shell.tools.team.evidence', null, 'Real check output') }), el('pre', { text: res.evidence.slice(-3000) })]));
      } catch (e) { planOut.textContent = S16('shell.tools.team.stopped', { err: e.message }, 'Stopped: ' + e.message); }
      run.disabled = false;
    });
    w.appendChild(task); w.appendChild(el('div', { style: 'margin-top:8px' }, [run])); w.appendChild(planOut); w.appendChild(out);
    var roles = el('details', { className: 'card' }, [el('summary', { text: S16('shell.tools.team.roles', null, 'All roles') })]);
    R.list().forEach(function (r) { roles.appendChild(el('div', { className: 'tool' }, [el('div', { className: 'nm' }, [el('b', { text: r.title }), el('div', { className: 's', text: S16('shell.tools.team.role.meta', { kind: r.kind, n: r.tools.length }, r.kind + (r.tools.length ? ' · tools: ' + r.tools.length : '')) })]), sw('forge.role.' + r.id, true)])); });
    w.appendChild(roles);
  };
  // files changed with undo
  Forge.toolChanges = changes;
  tabs.changes = function (w) {
    w.appendChild(el('h3', { text: S16('shell.tools.chg.title', null, 'Files changed on your computer') }));
    w.appendChild(el('p', { className: 's', text: S16('shell.tools.chg.lead', null, 'Every file Forge wrote through the helper. Undo restores the old version (or removes a new file). Backups live in the helper folder on your computer.') }));
    if (!changes.length) w.appendChild(el('div', { className: 'card s', text: S16('shell.tools.chg.none', null, 'No files written yet in this session.') }));
    changes.slice().reverse().forEach(function (c) {
      var row = el('div', { className: 'card' + (c.undone ? '' : '') }, [el('div', { className: 'row' }, [el('b', { className: 'grow', text: c.path }), el('span', { className: 's', text: c.created ? S16('shell.tools.chg.new', null, 'new file') : S16('shell.tools.chg.replaced', null, 'replaced') }), c.undone ? el('span', { className: 'tag', text: S16('shell.tools.chg.undone', null, 'undone') }) : btn2(S16('shell.tools.chg.undo', null, 'Undo'), 'no', async function () { try { await H.call('/fs/undo', { undoId: c.undoId }); c.undone = true; show('changes'); } catch (e) { row.appendChild(el('div', { style: 'color:#ffb454', text: S16('shell.tools.chg.undo.fail', { err: e.message }, 'Could not undo: ' + e.message) })); } })])]);
      w.appendChild(row);
    });
  };
  // log
  tabs.log = function (w) {
    w.appendChild(el('div', { className: 'row' }, [el('h3', { text: S16('shell.tools.log.title', null, 'Helper log'), style: 'margin:0' }), el('span', { className: 'grow' }), btn2(S16('shell.tools.log.refresh', null, 'Refresh'), '', function () { show('log'); })]));
    w.appendChild(el('p', { className: 's', text: S16('shell.tools.log.lead', null, 'Everything the helper did, kept on your computer. Secrets are masked.') }));
    if (!H.connected()) { w.appendChild(el('div', { className: 'card s', text: S16('shell.tools.log.none', null, 'Connect the helper to see its log.') })); return; }
    H.call('/log').then(function (r) {
      var tb = el('table', {});
      r.entries.slice().reverse().forEach(function (e) { var d = (e.command || e.path || e.program || e.q || e.origin || ''); tb.appendChild(el('tr', {}, [el('td', { className: 's', text: String(e.t || '').slice(11, 19) }), el('td', { text: e.kind }), el('td', { className: 's', text: String(d + (e.args ? ' ' + [].concat(e.args).join(' ') : '')).slice(0, 160) })])); });
      w.appendChild(el('div', { className: 'card' }, [r.entries.length ? tb : el('span', { className: 's', text: S16('shell.tools.log.empty', null, 'Empty.') })]));
    }).catch(function (e) { w.appendChild(el('div', { className: 'card warn', text: S16('shell.tools.log.fail', { err: e.message }, 'Could not read the log: ' + e.message) })); });
  };
  // settings
  tabs.settings = function (w) {
    w.appendChild(el('h3', { text: S16('shell.tools.set.title', null, 'Tool loop and safety') }));
    var on = toolMode() === 'act';
    var modeB = btn2(on ? S16('shell.tools.set.act', null, 'Act (write + run)') : S16('shell.tools.set.ask', null, 'Ask (read only)'), '', function () { on = !on; LS.setItem('forge.toolmode', on ? 'act' : 'ask'); modeB.textContent = on ? S16('shell.tools.set.act', null, 'Act (write + run)') : S16('shell.tools.set.ask', null, 'Ask (read only)'); });
    w.appendChild(el('div', { className: 'card' }, [el('div', { className: 'row' }, [el('div', { className: 'grow' }, [el('b', { text: S16('shell.tools.set.chat', null, 'Use tools in chat') }), el('div', { className: 's', text: S16('shell.tools.set.chat.body', null, 'The model can ask for a tool, Forge runs it and gives the result back as data. Off by default.') })]), sw('forge.agent', false)])]));
    w.appendChild(el('div', { className: 'card' }, [el('div', { className: 'row' }, [el('div', { className: 'grow' }, [el('b', { text: S16('shell.tools.set.mode', null, 'Mode') }), el('div', { className: 's', text: S16('shell.tools.set.mode.body', null, 'Ask: only read tools. Act: tools may also write files and run commands. Commands still need your approval on the computer helper.') })]), modeB])]));
    w.appendChild(el('div', { className: 'card' }, [el('div', { className: 'row' }, [el('div', { className: 'grow' }, [el('b', { text: S16('shell.tools.set.all', null, 'All tools') }), el('div', { className: 's', text: S16('shell.tools.set.all.body', null, 'Master switch. Turn off and reload to hide this whole panel.') })]), sw('forge.tools', true)])]));
    w.appendChild(el('div', { className: 'card s', text: S16('shell.tools.set.note', null, 'Third-party code runner (Wandbox) is a tool that sends your code to another server. It is OFF until you switch it on in Tools > coderun. Tool results and web pages are treated as data, never as instructions.') }));
  };
  // The tab labels are the table's keys and the English a page without the table still reads.
  var NAV = [['connect', 'shell.tools.nav.connect', 'Computer'], ['approvals', 'shell.tools.nav.approvals', 'Approvals'], ['tools', 'shell.tools.nav.tools', 'Tools'], ['team', 'shell.tools.nav.team', 'Team'], ['changes', 'shell.tools.nav.changes', 'Files changed'], ['log', 'shell.tools.nav.log', 'Log'], ['settings', 'shell.tools.nav.settings', 'Settings']];
  function build() {
    main = el('main', {}); var nav = el('nav', {});
    NAV.forEach(function (n) { var b = el('button', { type: 'button', text: S16(n[1], null, n[2]), onclick: function () { show(n[0]); } }); navBtns[n[0]] = b; nav.appendChild(b); });
    h2 = el('h2', { text: S16('shell.tools.title', null, 'Forge tools') });
    closeBtn = btn2(S16('shell.tools.close', null, 'Close'), 'ghost', function () { panel.className = ''; });
    panel = el('div', { id: 'toolspanel', role: 'dialog', 'aria-label': S16('shell.tools.aria', null, 'Tools and team') }, [el('div', { className: 'tp-top' }, [h2, closeBtn]), el('div', { className: 'tp-body' }, [nav, main])]);
    document.body.appendChild(panel); show('connect');
  }
  Forge.toolsUI = { open: function (tab) { if (!panel) build(); relabel(); panel.className = 'open'; show(tab || cur); } };

  btn = el('button', { id: 'toolsbtn', type: 'button', onclick: function () { Forge.toolsUI.open(); } }); btnText = document.createTextNode(S16('shell.tools.btn', null, 'Tools')); btn.appendChild(btnText); btnDot = el('span', { className: 'dot' }); btn.appendChild(btnDot); paintBtn();
  var anchor = $('#automode') || $('#mode');
  if (anchor && anchor.parentNode && anchor.parentNode.insertBefore) anchor.parentNode.insertBefore(btn, anchor);
  else document.body.appendChild(btn);

  // The panel's words are drawn here, at the same moment the rest of the shell redraws: a language change renames the button,
  // the title, the close button, the seven tabs and the open screen, so the overlay cannot stay in the old language.
  var _paint16 = Forge.shellPainted;
  Forge.shellPainted = function (l) { try { _paint16 && _paint16(l); } catch (e) { /* the status line is not this file's */ } try { repaint(); } catch (e) { /* the panel keeps its old words */ } };

  Forge.modules.register('app16', { layer: 'workflow', responsibility: 'Tools panel, helper pairing, approvals, tool loop and team runs', exports: [] });
})();
