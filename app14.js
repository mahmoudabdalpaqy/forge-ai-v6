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
  var NAMES = { discuss: 'Planning', architect: 'Step by step', build: 'Building', spec: 'Spec' };
  var lastReason = '';
  function paint() {
    tg.textContent = autoOn ? 'Auto: ON' : 'Auto: OFF';
    tg.title = autoOn ? 'Forge picks the mode from what you write. Tap to switch to manual.' : 'Manual mode. Tap to let Forge pick the mode.';
    badge.textContent = (autoOn ? 'Auto · ' : 'Manual · ') + (NAMES[sel.value] || sel.value);
    badge.title = lastReason ? 'Why: ' + lastReason : '';
  }
  tg.onclick = function () { autoOn = !autoOn; LS.setItem('forge.auto', autoOn ? 'on' : 'off'); lastReason = ''; paint(); };
  sel.addEventListener('change', function () { autoOn = false; LS.setItem('forge.auto', 'off'); lastReason = 'you chose it by hand'; paint(); });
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
  var _ask14 = ask, lastNorm = null;
  ask = async function (msgs, d, opt) {
    var r = await _ask14(msgs, d, opt);
    var main = msgs && msgs[0] && typeof msgs[0].content === 'string' && msgs[0].content.startsWith(SYS.slice(0, 60));
    lastNorm = null;
    if (main && !(opt && opt.list) && r && r.ok && typeof r.out === 'string') {
      var n = E.normalizeReply(r.out); lastNorm = n; r.out = n.text;
    }
    return r;
  };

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
      mk('Build mode is on, but this reply had no files. Ask me to write the files.');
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
})();
