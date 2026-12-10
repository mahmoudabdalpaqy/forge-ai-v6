// app14.js: automatic mode switching, reply normalizing, "save as files" notice, Continue, Files hint.
// All decisions are plain code in core/forge-engine.js. The model is not asked to choose modes or parse files.
(function () {
  'use strict';
  var E = Forge.engine;
  // kill switch: localStorage forge.addons = 'off' leaves the app exactly as it was before this file
  if (LS.getItem('forge.addons') === 'off') return;
  var sel = $('#mode');
  var autoOn = LS.getItem('forge.auto') !== 'off';

  // header: Auto toggle + active-mode badge (the manual dropdown stays as the override)
  var tg = document.createElement('button');
  tg.id = 'automode'; tg.type = 'button';
  var badge = document.createElement('span');
  badge.id = 'modebadge'; badge.className = 'small'; badge.setAttribute('translate', 'no');
  badge.style.cssText = 'padding:2px 7px;border-radius:9px;border:1px solid #2f4a78;background:rgba(20,36,66,.6);color:#cfe0ff;white-space:nowrap';
  if (sel.parentNode && typeof sel.parentNode.insertBefore === 'function') { sel.parentNode.insertBefore(tg, sel); sel.parentNode.insertBefore(badge, sel); }
  var NAMES = { get discuss() { return sh('shell.mode.planning', null, 'Planning'); }, get architect() { return sh('shell.mode.stepByStep', null, 'Step by step'); }, get build() { return sh('shell.mode.building', null, 'Building'); }, get spec() { return sh('shell.mode.spec', null, 'Spec'); } };
  var lastReason = '';
  function paint() {
    tg.textContent = autoOn ? sh('shell.auto.on', null, 'Auto: ON') : sh('shell.auto.off', null, 'Auto: OFF');
    tg.title = autoOn ? sh('shell.auto.title.on', null, 'Forge picks the mode from what you write. Tap to switch to manual.') : sh('shell.auto.title.off', null, 'Manual mode. Tap to let Forge pick the mode.');
    badge.textContent = (autoOn ? sh('shell.auto.prefix', null, 'Auto · ') : sh('shell.manual.prefix', null, 'Manual · ')) + (NAMES[sel.value] || sel.value);
    badge.title = lastReason ? sh('shell.auto.why', { reason: lastReason }, 'Why: ' + lastReason) : '';
  }
  tg.onclick = function () { autoOn = !autoOn; LS.setItem('forge.auto', autoOn ? 'on' : 'off'); lastReason = ''; paint(); };
  sel.addEventListener('change', function () { autoOn = false; LS.setItem('forge.auto', 'off'); lastReason = sh('shell.auto.why.hand', null, 'you chose it by hand'); paint(); });
  paint();

  // 1) before sending: pick the mode with rules
  var _send14 = send;
  send = async function (auto) {
    if (!busy && autoOn && !auto && !(typeof pendingCarry !== 'undefined' && pendingCarry)) {
      var text = $('#inp').value;
      if (text.trim()) {
        var lastA = ''; for (var i = hist.length - 1; i >= 0; i--) if (hist[i].role === 'assistant') { lastA = hist[i].content; break; }
        var r = E.detectMode(text, sel.value, { lastAssistant: lastA, hasFiles: Object.keys(files).length > 0 });
        if (r.mode && r.mode !== sel.value) { sel.value = r.mode; sel.dispatchEvent(new Event('forge:automode')); }
        if (r.mode) lastReason = r.reason;
        paint();
      }
    }
    var before = hist.length;
    var res = await _send14(auto);
    try { afterReply(before); } catch (e) { Forge.errors.record(e, 'AUTO_NOTICE_ERROR'); }
    return res;
  };

  // 2) the model reply: plain code boxes that name a file become files; a cut-off last file is closed
  // D3, TD-01: this was a reassignment of the ask global; it is the named step "normalise-reply" now, registered by this file in
  // load order. lastNorm stays in this closure because the after-reply notice below reads it.
  var lastNorm = null;
  Forge.ai.pipeline.use('ask','normalise-reply',async function (args, next) {
    var msgs = args[0], opt = args[2];
    var r = await next(args);
    var main = msgs && msgs[0] && typeof msgs[0].content === 'string' && msgs[0].content.startsWith(SYS.slice(0, 60));
    lastNorm = null;
    if (main && !(opt && opt.list) && r && r.ok && typeof r.out === 'string') {
      var n = E.normalizeReply(r.out); lastNorm = n; r.out = n.text;
    }
    return r;
  });
  ask = Forge.ai.bind('ask');

  // 3) after the reply: tell him when code was not saved as files, and offer one-tap fixes
  function noticeButton(box, label, fn) { var b = document.createElement('button'); b.textContent = label; b.style.marginInlineEnd = '6px'; b.onclick = fn; box.appendChild(b); return b; }
  function afterReply(before) {
    var oldN = document.querySelector('#log .autonote'); if (oldN) oldN.remove();
    if (hist.length <= before + 1 || !lastNorm) return;
    var n = lastNorm, last = hist[hist.length - 1];
    if (!last || last.role !== 'assistant') return;
    var made = E.parseFileBlocks(last.content).length;
    var box = null;
    function mk(msg) { box = add('sys autonote', msg); box.style.cssText += ';padding:8px;border:1px solid #2f4a78;border-radius:10px'; return box; }
    if (n.truncated) {
      mk('The reply was cut off, so ' + n.incomplete + ' may be incomplete.');
      noticeButton(box, 'Continue', function () { box.remove(); sel.value = 'build'; $('#inp').value = 'Continue exactly where you stopped and finish the incomplete file. Write the complete file.'; send(); });
    } else if (!made && n.plain.length) {
      mk('I found ' + n.plain.length + ' code box(es) in this reply, but no files were created' + (sel.value === 'build' ? ' because the code had no file name.' : '. Files are written in Build mode.'));
      noticeButton(box, 'Save as files', function () {
        var m = E.filesFromPlain(n.plain, files); snaps.push(JSON.parse(JSON.stringify(files)));
        Object.keys(m).forEach(function (k) { files[k] = m[k]; }); save(); showCode();
        box.textContent = 'Saved: ' + Object.keys(m).join(', ') + '. Open the Files tab.';
      });
      noticeButton(box, 'Write it as files (Build)', function () { box.remove(); sel.value = 'build'; $('#inp').value = 'Write all of this as complete files now, each in its own file block.'; send(); });
    } else if (!made && sel.value === 'build' && !n.plain.length) {
      var T14 = window.ForgeToolRuntime;
      var ref14 = (T14 && typeof T14.refusalKind === 'function') ? T14.refusalKind(last.content) : { refusal: false };
      if (ref14.refusal) mk((T14 && typeof T14.refusalSentence === 'function') ? T14.refusalSentence({ model: (Forge.state && Forge.state.cfg && Forge.state.cfg.model) || '', objection: ref14.objection }) : 'The model declined the task. Nothing was written.');
      else mk('Build mode is on, but this reply had no files. Ask me to write the files.');
    }
    if (box) { paint(); $('#log').scrollTop = 1e9; }
    paint();
  }

  // 4) Files tab hint when empty
  var _sc14 = showCode;
  showCode = function () {
    var r = _sc14.apply(this, arguments);
    if (!Object.keys(files).length) $('#src').textContent = 'No files yet. Files appear here when Forge writes them in Build mode (it switches to Build when you say "start writing the code"). If the chat shows code but this stays empty, tap "Save as files" under that message.';
    return r;
  };

  Forge.modules.register('app14', { layer: 'workflow', responsibility: 'Auto mode switching UI, mode badge, reply normalizing hooks, save-as-files and Continue notices', exports: ['Forge.engine'] });

// The header toggle is part of the shell, so it is repainted when the shell is painted in the page's language. Inside this file's
// own scope, where `paint` lives, and below every line the lint baseline knows.
var _paint14 = Forge.shellPainted; Forge.shellPainted = function (l) { try { _paint14 && _paint14(l); } catch (e) { /* the status line is not this file's */ } try { paint(); } catch (e) { /* the toggle keeps its old words */ } };
/* global sh */
})();
