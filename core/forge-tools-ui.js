// P7 slice 10(d): the mount script for the tool panel. A classic script, because the page loads classic scripts: it reads the
// bundle's globals, builds the runtime behind the flag, and draws the panel into the app's own shell - a tab button in #nav and
// a .tab section in <main>, the same pair the app's own tabs use, so the app's tab handler opens it with no new listener.
// It decides nothing about the words (the string table owns them) and nothing about the records (the generated table owns those).
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) return;

  function store() {
    try { return root.localStorage || null; } catch (e) { return null; }
  }

  function strings() {
    return root.ForgeToolStrings || null;
  }

  // The language the page is set to. A page without the table (a bare harness) falls back to English rather than throwing.
  function lang() {
    var S = strings();
    try { return S ? S.readLang(store()) : 'en'; } catch (e) { return 'en'; }
  }

  // The tab's own name: V5's header already has a "Tools" button that opens its own tool overlay, so this tab says what it
  // holds - the list - and the two are not confused for each other.
  function title() {
    var S = strings();
    try { return S ? S.t(lang(), 'panel.tab') : 'Tool list'; } catch (e) { return 'Tool list'; }
  }

  // The panel's home: the app's shell when it is there, the body when it is not. Created once; every mount re-draws into it.
  function surface() {
    var d = root.document;
    // A page-like document without getElementById is not the app's page (a test harness, an odd embed). Nothing to draw into.
    if (!d || !d.body || typeof d.getElementById !== 'function') return null;
    var el = d.getElementById('forge-tools-panel');
    if (el) return el;
    el = d.createElement('div');
    el.id = 'forge-tools-panel';
    el.setAttribute('data-forge-tools-panel', '1');
    var nav = d.getElementById('nav');
    var main = d.querySelector ? d.querySelector('main') : null;
    if (nav && main) {
      var section = d.createElement('section');
      section.className = 'tab';
      section.id = 't-tools';
      section.appendChild(el);
      main.appendChild(section);
      var btn = d.createElement('button');
      btn.setAttribute('data-t', 'tools');
      btn.setAttribute('data-forge-tools-tab', '1');
      btn.textContent = title();
      nav.appendChild(btn);
    } else {
      d.body.appendChild(el);
    }
    return el;
  }

  function labelTab() {
    var d = root.document;
    var btn = d && d.querySelector ? d.querySelector('#nav button[data-forge-tools-tab]') : null;
    if (btn) btn.textContent = title();
  }

  // P7 post-10, idea 2, slice 3: the fix loop on the page. The loop itself decides nothing here - it is built from the pieces the
  // page already has, and it runs only when the button the panel draws is pressed. Nothing below starts a check, a model call or
  // a write on its own.
  var loopState = { runtime: null, loop: null, lastRun: null, watching: null };

  // Every piece the loop needs, named. A missing piece means no offer: a loop that cannot write must not offer to try.
  function missingPieces() {
    var FL = root.ForgeFixLoop;
    var missing = [];
    if (!FL || typeof FL.createPageFixLoop !== 'function') missing.push('the fix loop module');
    if (!Forge || typeof Forge.modelInvoke !== 'function') missing.push('the model port');
    if (typeof root.parseFiles !== 'function') missing.push('the file-block reader');
    if (typeof root.runCheck !== 'function') missing.push('the app\'s own check');
    if (!(Forge && Forge.state && typeof Forge.state.getFiles === 'function')) missing.push('the project map');
    if (!loopState.runtime || !loopState.runtime.installed) missing.push('the guarded tool runtime');
    return missing;
  }

  function projectMap() {
    return Forge.state.getFiles() || {};
  }

  function ensureLoop() {
    if (loopState.loop) return loopState.loop;
    if (missingPieces().length) return null;
    var FL = root.ForgeFixLoop;
    loopState.loop = FL.createPageFixLoop({
      // The app's own check, over the map the preview draws.
      check: function () { return root.runCheck(projectMap()); },
      propose: FL.createProposer({ modelInvoke: Forge.modelInvoke, parseFiles: root.parseFiles, files: projectMap }),
      // The patch lands in the project map, not on the disk: project.write is the page-local write the check can see.
      apply: FL.createFixApplier({ runtime: loopState.runtime, toolId: 'project.write' }),
      // One snapshot per run, in the unit Undo already works in.
      snapshot: function () {
        if (!Forge.state.snaps || typeof Forge.state.snaps.push !== 'function') throw new Error('no undo stack');
        Forge.state.snaps.push(JSON.parse(JSON.stringify(projectMap())));
      },
      lang: lang(),
    });
    return loopState.loop;
  }

  function drawFixLoop(el) {
    var B = root.ForgeToolRuntime;
    var loop = loopState.loop;
    var offer = loop && loop.offered() ? loop.offer() : null;
    var lines = loopState.lastRun && loopState.lastRun.lines ? loopState.lastRun.lines : [];
    var S = strings();
    var label = S ? S.t(lang(), 'fixloop.offerAction') : 'Fix it';
    B.renderPanel({
      doc: root.document, root: el, store: store(), records: B.TOOL_RECORDS,
      plan: loopState.runtime && loopState.runtime.installed && typeof loopState.runtime.lastPlan === 'function' ? loopState.runtime.lastPlan() : null,
      attempts: loopState.runtime && loopState.runtime.installed ? loopState.runtime.attempts() : null,
      fixloop: { offer: offer, offerLabel: label, lines: lines, onRun: function () { runFixLoopFromPanel(el); } },
    });
  }

  function runFixLoopFromPanel(el) {
    var loop = ensureLoop();
    if (!loop) return Promise.resolve({ started: false, why: 'the fix loop is not ready here: ' + missingPieces().join(', ') });
    return loop.run().then(function (out) {
      loopState.lastRun = out;
      try { drawFixLoop(el); } catch (e) { /* the run's lines are in the object; a failed redraw must not lose it */ }
      return out;
    });
  }

  // The app's check is the producer of an offer: V5 calls runCheck after a build, and this watches it rather than changing V5.
  // The original is always called, with its own arguments, and its answer is returned untouched.
  function watchCheck() {
    if (loopState.watching || typeof root.runCheck !== 'function') return;
    var original = root.runCheck;
    root.runCheck = function () {
      var out = original.apply(this, arguments);
      Promise.resolve(out).then(function (returned) {
        try {
          var loop = ensureLoop();
          if (!loop) return;
          loop.afterCheck(returned);
          var el = root.document && root.document.getElementById ? root.document.getElementById('forge-tools-panel') : null;
          if (el) drawFixLoop(el);
        } catch (e) { /* a watcher never breaks the check it watches */ }
      }, function () { /* a check that threw has no verdict to offer */ });
      return out;
    };
    loopState.watching = original;
  }

  function mount() {
    var B = root.ForgeToolRuntime;
    if (!B) return { mounted: false, reason: 'the tool runtime bundle is not loaded' };
    var el = surface();
    if (!el) return { mounted: false, reason: 'no document body yet' };
    var runtime = null;
    if (typeof root.fetch === 'function') {
      // installToolRuntime is flag-gated: with the flag off it installs nothing and the panel still draws the records.
      runtime = B.installToolRuntime({ Forge: Forge, records: B.TOOL_RECORDS, store: store(), fetchImpl: root.fetch.bind(root) });
    }
    var installed = !!(runtime && runtime.installed);
    loopState.runtime = runtime;
    // A language change rebuilds the loop's sentences.
    loopState.loop = null;
    var plan = installed && typeof runtime.lastPlan === 'function' ? runtime.lastPlan() : null;
    var attempts = installed ? runtime.attempts() : null;
    B.renderPanel({ doc: root.document, root: el, store: store(), records: B.TOOL_RECORDS, plan: plan, attempts: attempts });
    el.setAttribute('data-forge-tools-installed', installed ? '1' : '0');
    // The fix loop's surface: nothing is offered until a check fails, and nothing runs until the button is pressed.
    var missing = missingPieces();
    Forge.fixLoop = Object.freeze({
      installed: missing.length === 0,
      missing: missing,
      offer: function () { var l = ensureLoop(); return l ? l.offer() : null; },
      afterCheck: function (returned) { var l = ensureLoop(); return l ? l.afterCheck(returned) : false; },
      run: function () { return runFixLoopFromPanel(el); },
      last: function () { return loopState.lastRun; },
      redraw: function () { try { drawFixLoop(el); } catch (e) { /* see above */ } },
    });
    watchCheck();
    if (!missing.length) { try { drawFixLoop(el); } catch (e) { /* the panel is already drawn */ } }
    labelTab();
    return { mounted: true, installed: installed, panel: el, fixLoop: missing.length === 0, missing: missing };
  }

  Forge.toolPanel = Object.freeze({ mount: mount });
  // Drawing is the last thing this script may do: a page that cannot be drawn into must still run, so the automatic mount
  // never throws into the app's startup. A broken draw is still visible - the panel is simply not there.
  function autoMount() {
    try { mount(); } catch (e) { /* the page keeps working without the panel */ }
  }
  if (root.document && root.document.readyState !== 'loading') autoMount();
  else if (root.document && root.document.addEventListener) root.document.addEventListener('DOMContentLoaded', autoMount);
  // The language is a setting; changing it redraws. Nothing else listens, so the panel cannot start work on its own.
  if (root.addEventListener) root.addEventListener('storage', function (e) { if (!e || e.key === null || e.key === 'forge.ui.lang') mount(); });
})(typeof globalThis !== 'undefined' ? globalThis : this);
