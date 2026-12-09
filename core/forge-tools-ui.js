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
  var settingsSurface = null;
  var lastApproval = null;
  var loopState = { runtime: null, loop: null, lastRun: null, watching: null, live: null, running: false, inflight: null };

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
      // The clocks a whole-project fix needs: one fix-sized model call plus the check around it, and room for two of those.
      // The loop's own defaults are a ping's clocks and would cut an honest proposal short.
      attemptMs: FL.FIX_ATTEMPT_MS,
      totalMs: FL.FIX_TOTAL_MS,
    });
    return loopState.loop;
  }

  function drawPanel(el) {
    var B = root.ForgeToolRuntime;
    var loop = loopState.loop;
    // No offer while a run is in flight: the panel is redrawn on every step so a person can see the work move, and a redraw
    // that drew the question again would invite a second run over the first.
    var offer = loop && !loopState.running && loop.offered() ? loop.offer() : null;
    var lines = loopState.lastRun && loopState.lastRun.lines ? loopState.lastRun.lines : [];
    var S = strings();
    var label = S ? S.t(lang(), 'fixloop.offerAction') : 'Fix it';
    // renderPanel replaceChildren()s the panel, which would destroy the Steps-move host and leave a fresh EMPTY one until the
    // async view() resolves - every redraw blanked the panel for one storage round-trip. Detach the live host first and hand
    // it back after, so its sentence stays on screen while the new view is read.
    var keepHost = el.querySelector ? el.querySelector('#forge-fold-host') : null;
    if (keepHost && keepHost.parentNode) keepHost.parentNode.removeChild(keepHost);
    B.renderPanel({
      doc: root.document, root: el, store: store(), records: B.TOOL_RECORDS,
      plan: loopState.runtime && loopState.runtime.installed && typeof loopState.runtime.lastPlan === 'function' ? loopState.runtime.lastPlan() : null,
      attempts: loopState.runtime && loopState.runtime.installed ? loopState.runtime.attempts() : null,
      fixloop: { offer: offer, offerLabel: label, lines: lines, live: loopState.live, onRun: function () { runFixLoopFromPanel(el); } },
      snapshots: snapshotsInput(),
      presets: settingsSurface ? {
        current: settingsSurface.preset(),
        onPick: function (name) { settingsSurface.set(name); redrawPanel(el); },
      } : null,
      pending: loopState.runtime && loopState.runtime.installed ? {
        items: pendingItems(),
        onGrant: function (id) { answerPending(el, id, 'grant'); },
        onRefuse: function (id) { answerPending(el, id, 'refuse'); },
        lastLine: lastApproval ? lastApproval.line : null,
        lastTone: lastApproval ? lastApproval.tone : 'ok',
      } : null,
    });
    mountFoldHost(el, keepHost);
    mountKeptHost(el, el.querySelector ? el.querySelector('#forge-kept-host') : null);
  }
  // The Steps-move panel. Mounted only over a launcher the page was handed (root.ForgeStepsLauncher); the page builds none itself, so
  // with no launcher nothing is drawn and no step is ever moved. A panel that throws never takes the page down. A host that
  // survives a redraw is re-mounted as it is and only re-drawn: its sentence never leaves the screen while the view is read.
  function mountFoldHost(el, existing) {
    var P = root.ForgeV6Persistence;
    var L = root.ForgeStepsLauncher;
    if (!P || !L || typeof P.mountFoldPanel !== 'function' || !root.document) return;
    try {
      var host = existing || root.document.createElement('div');
      // Only a new host needs its id: re-setting it on the kept host is a no-op that still mutates, and a watcher cannot tell
      // that mutation from a draw.
      if (!host.getAttribute || !host.getAttribute('id')) host.setAttribute('id', 'forge-fold-host');
      var draw = host.__foldDraw;
      if (typeof draw !== 'function') {
        draw = P.mountFoldPanel({ doc: root.document, root: host, launcher: L, lang: lang }).draw;
        host.__foldDraw = draw;
      }
      // The Steps panel leads the Tools tab: a sentence about where your steps live is not the bottom of a long page.
      if (typeof el.insertBefore === 'function') el.insertBefore(host, el.firstChild || null);
      else el.appendChild(host);
      var drawn = draw();
      if (drawn && typeof drawn.then === 'function') drawn.then(null, function () {});
    } catch (e) { /* the page keeps its panel */ }
  }

  // The kept-aside copy. When a saved project could not be opened, the boot keeps every work key under forge.unreadable.<key>;
  // this host is the only place that reads them, and it offers one thing: save them to a file. It is empty and hidden unless
  // there is a copy to show, so a page that never hit an unreadable copy draws exactly what it drew before.
  function mountKeptHost(el, existing) {
    var P = root.ForgeV6Persistence;
    if (!P || typeof P.mountKeptCopyPanel !== 'function' || !root.document) return;
    try {
      var host = existing || root.document.createElement('div');
      if (!host.getAttribute || !host.getAttribute('id')) host.setAttribute('id', 'forge-kept-host');
      var draw = host.__keptDraw;
      if (typeof draw !== 'function') {
        draw = P.mountKeptCopyPanel({ doc: root.document, root: host, store: function () { return root.ForgeKeyStore; }, lang: lang }).draw;
        host.__keptDraw = draw;
      }
      if (typeof el.appendChild === 'function') el.appendChild(host);
      var drawn = draw();
      if (drawn && typeof drawn.then === 'function') drawn.then(null, function () {});
    } catch (e) { /* the panel is the page's, not the other way round */ }
  }

  var drawFixLoop = drawPanel;

  /** Redraw the panel; a failed redraw must not lose the answer that caused it. */
  function redrawPanel(el) { try { drawPanel(el); } catch (e) { /* the state is kept; the next redraw draws it */ } }

  /** The held calls, as a person reads them: the tool, and the plain sentence for why it is waiting. */
  function pendingItems() {
    var rt = loopState.runtime;
    var A = root.ForgeApprovals;
    if (!rt || !rt.installed || typeof rt.pending !== 'function') return [];
    var lg = lang();
    return rt.pending().map(function (entry) {
      return {
        id: entry.id,
        tool: entry.toolId,
        line: A && typeof A.describeVerdict === 'function' ? A.describeVerdict(lg, { decision: 'ask', why: entry.why }) : String(entry.why),
      };
    });
  }

  /** Grant runs the call once; refuse drops it. Either way the entry leaves the list and the panel says what happened. */
  function answerPending(el, id, action) {
    var rt = loopState.runtime;
    var S = strings();
    var lg = lang();
    if (!rt || !rt.installed || typeof rt.resolvePending !== 'function') return Promise.resolve(null);
    return rt.resolvePending(id, action).then(function (out) {
      var granted = !!(out && out.granted);
      // A granted call that the tool itself failed is not a success: the line says both things.
      var ok = granted && !!(out && out.result && out.result.ok);
      var key = !granted ? 'preset.refusedByUser' : (ok ? 'preset.granted' : 'preset.grantedFailed');
      lastApproval = { tone: ok ? 'ok' : 'refused', line: S ? S.t(lg, key) : String(action) };
      redrawPanel(el);
      return out;
    }, function () {
      lastApproval = { tone: 'refused', line: S ? S.t(lg, 'preset.refusedByUser') : String(action) };
      redrawPanel(el);
      return null;
    });
  }

  function runFixLoopFromPanel(el) {
    var loop = ensureLoop();
    if (!loop) return Promise.resolve({ started: false, why: 'the fix loop is not ready here: ' + missingPieces().join(', ') });
    // One run at a time. The panel is redrawn while a run is in flight, so a second press is the same run and not a second one.
    if (loopState.inflight) return loopState.inflight;
    var FL = root.ForgeFixLoop;
    var draw = function () { try { drawFixLoop(el); } catch (e) { /* the run's lines are in the object; a failed redraw must not lose it */ } };
    loopState.running = true;
    loopState.live = null;
    // A slow local model answers in minutes. The step sentence says what is happening; this adds how long it has been going, so a
    // person watching a long call is not looking at a still screen. It is elapsed time only: nothing here claims how much is left.
    var tick = null;
    var stepLine = null;
    var stepStarted = 0;
    var stopTick = function () { if (tick) { clearInterval(tick); tick = null; } };
    var startTick = function () {
      stopTick();
      if (typeof setInterval !== 'function') return;
      stepStarted = Date.now();
      tick = setInterval(function () {
        if (!stepLine) return;
        var secs = Math.round((Date.now() - stepStarted) / 1000);
        loopState.live = stepLine + ' · ' + (FL && typeof FL.fixLoopElapsedLine === 'function' ? FL.fixLoopElapsedLine(lang(), secs) : '');
        draw();
      }, 15000);
    };
    var run = loop.run({
      // Which attempt is running and what it is doing, as the loop reports each step. The sentence comes from the string table,
      // and a step the table has no sentence for draws nothing rather than a guess.
      onProgress: function (p) {
        stepLine = FL && typeof FL.fixLoopProgressLine === 'function' ? FL.fixLoopProgressLine(lang(), p) || null : null;
        loopState.live = stepLine;
        startTick();
        draw();
      },
    });
    loopState.inflight = run.then(function (out) {
      // The line goes the moment the run stops, before the result is drawn: a screen that keeps saying work is happening after
      // it stopped is worse than the silence it replaced. The tick goes with it, or it would keep redrawing a finished run.
      stopTick();
      stepLine = null;
      loopState.live = null;
      loopState.running = false;
      loopState.inflight = null;
      loopState.lastRun = out;
      draw();
      return out;
    }, function (e) {
      stopTick();
      stepLine = null;
      loopState.live = null;
      loopState.running = false;
      loopState.inflight = null;
      draw();
      throw e;
    });
    return loopState.inflight;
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

  // P7 post-10, idea 3, slice 2: the per-step snapshots. The store is the one slice 1 proved; what changes here is the database
  // under it (IndexedDB) and the way the page reaches it. Nothing restores on its own: the buttons this draws are the only way
  // in, and a refusal is drawn as a refusal.
  var snapState = { ready: false, starting: false, unavailable: false, store: null, page: null, busy: false, step: null, outcome: [], tone: null, undo: false, watching: false };

  function say() {
    var S = strings();
    var L = lang();
    return function (key, vars) {
      try { return S ? S.t(L, key, vars || {}) : key; } catch (e) { return key; }
    };
  }

  function snapshotsInput() {
    var w = say();
    var stepNumber = snapState.step ? String(snapState.step.id).replace(/^step-/, '') : null;
    var stepLabel = stepNumber ? w('snap.step', { n: stepNumber }) : w(snapState.unavailable ? 'snap.unavailable' : 'snap.none');
    var actions = [];
    if (snapState.ready && snapState.step) {
      actions = [
        { scope: 'files', label: w('snap.restore.files') },
        { scope: 'conversation', label: w('snap.restore.conversation') },
        { scope: 'both', label: w('snap.restore.both') },
      ];
    }
    return {
      title: w('snap.title'),
      stepLabel: stepLabel,
      actions: actions,
      outcome: snapState.outcome,
      tone: snapState.tone,
      undo: { visible: !!snapState.undo, label: w('snap.undo') },
      onRestore: function (scope) { return runRestore(scope); },
      onUndo: function () { return runUndo(); },
    };
  }

  function panelElement() {
    var d = root.document;
    return d && typeof d.getElementById === 'function' ? d.getElementById('forge-tools-panel') : null;
  }

  // A step that could not be saved or listed is said, never swallowed: the person must know this step has no copy, and why.
  function tellFailure(err) {
    var code = err && err.code;
    // The launcher's own map (moving and no-store have their own sentences; moving says no copy of this step was saved). Absent or
    // throwing, the three-code map below still says something.
    var P = root.ForgeV6Persistence;
    if (P && typeof P.stepFailureSentence === 'function') {
      try {
        var own = P.stepFailureSentence(lang(), err);
        if (typeof own === 'string' && own) { snapState.outcome = [own]; snapState.tone = 'refused'; snapState.undo = false; return; }
      } catch (e) { /* the map below answers */ }
    }
    if (code === 'sealed') snapState.outcome = [say()('snap.refused.sealedBegin')];
    else if (code === 'moved') snapState.outcome = [say()('snap.moved')];
    else if (code === 'kept') snapState.outcome = [say()('snap.kept')];
    else snapState.outcome = [say()('snap.storeFailed')]; // any other failure is still said: silence looks like the app freezing
    snapState.tone = 'refused'; snapState.undo = false;
  }

  // A refusal because the store moved away (sealed or moved) means the facts already say where the steps live now. Adopt FIRST -
  // the same open() the boot runs (a read of the finished move, allowed on heartbeat too) - and only then say and draw: a panel
  // drawn before the adoption would name the new place while this window still holds the sealed old store, a state that is not
  // true. While a move is still running elsewhere the decider says so and open() adopts nothing.
  function adoptAfter(err) {
    var code = err && err.code;
    if (code !== 'sealed' && code !== 'moved') return null;
    var L = root.ForgeStepsLauncher;
    if (!L || typeof L.open !== 'function') return null;
    try { return Promise.resolve(L.open()).then(function () {}, function () {}); } catch (e) { return null; }
  }

  function readoptAfterRefusal(err) {
    var p = adoptAfter(err);
    if (p) return p.then(function () { tellFailure(err); redraw(); }, function () { tellFailure(err); redraw(); });
    tellFailure(err);
    redraw();
    return null;
  }

  // A restore refused by the store comes back as a RESULT (never a throw), so the sealed one is told apart by its refusal entry.
  function refusedSealed(out) {
    return !!(out && out.tone === 'refused' && out.refused && out.refused.some(function (r) { return r && r.why === 'sealed'; }));
  }

  function refreshSnapshots() {
    if (!snapState.page) return Promise.resolve(null);
    // A list that fails sealed is the same news as a refused save: adopt first, then say it - the caller's redraw follows.
    return snapState.page.current().then(function (step) { snapState.step = step; return step; }, function (err) {
      var p = adoptAfter(err);
      if (p) return p.then(function () { tellFailure(err); return null; }, function () { tellFailure(err); return null; });
      tellFailure(err);
      return null;
    });
  }

  function redraw() {
    var el = panelElement();
    if (!el) return;
    try { drawPanel(el); } catch (e) { /* the panel is already drawn; a redraw must not lose a result */ }
  }

  function runRestore(scope) {
    if (!snapState.page || snapState.busy) return Promise.resolve(null);
    snapState.busy = true;
    var last = null;
    var adopt = null;
    return snapState.page.restore(scope).then(function (out) {
      last = out;
      snapState.outcome = out && out.lines ? out.lines : [];
      // The tone comes from the result, not from `ok` alone: a restore that refused a path reports ok for the rest and must
      // still be drawn as a refusal.
      snapState.tone = out && out.tone ? out.tone : (out && out.ok === true ? 'ok' : 'refused');
      snapState.undo = !!(out && out.undoable === true);
      // A restore refused sealed is this window's first news of the move: adopt at THAT refusal, not one step later.
      if (refusedSealed(out)) adopt = { code: 'sealed' };
      return refreshSnapshots();
    }, function (err) {
      snapState.outcome = [say()('snap.failed')];
      snapState.tone = 'refused';
      snapState.undo = false;
      adopt = err;
    }).then(function () { return adoptAfter(adopt) || null; }).then(function () { snapState.busy = false; redraw(); return last; });
  }

  function runUndo() {
    if (!snapState.page || snapState.busy) return Promise.resolve(null);
    snapState.busy = true;
    var last = null;
    var adopt = null;
    return snapState.page.undo().then(function (out) {
      last = out;
      snapState.outcome = out && out.lines ? out.lines : [];
      snapState.tone = out && out.tone ? out.tone : (out && out.ok === true ? 'ok' : 'refused');
      snapState.undo = false;
      if (refusedSealed(out)) adopt = { code: 'sealed' };
      return refreshSnapshots();
    }, function (err) {
      snapState.outcome = [say()('snap.failed')];
      snapState.tone = 'refused';
      adopt = err;
    }).then(function () { return adoptAfter(adopt) || null; }).then(function () { snapState.busy = false; redraw(); return last; });
  }

  // The step boundary is V5's own: it takes a whole-project undo copy immediately before it applies a build's files, and saves
  // after. Watching those two calls is how the step is seen without changing V5 - the same choice the fix loop made for runCheck.
  // Both wrappers always call the original, with its own arguments, and return its answer untouched.
  function watchSteps() {
    if (snapState.watching) return;
    snapState.watching = true;
    var arr = Forge && Forge.state ? Forge.state.snaps : null;
    if (arr && typeof arr.push === 'function' && !arr.__forgeSnapWatch) {
      var push = arr.push;
      var watched = function () {
        var out = push.apply(this, arguments);
        try {
          // A restore pushes the transcript it produced back onto V5's undo stack as part of its own work. That is not a new
          // build step: capturing one there would record a step that wrote nothing, and move "the current step" away from the
          // one a person just restored. Only a push outside a restore starts a step.
          if (!snapState.busy && snapState.page) snapState.page.begin().then(function () { return refreshSnapshots(); }, readoptAfterRefusal).then(redraw, function () {});
        } catch (e) { /* a watcher never breaks the call it watches */ }
        return out;
      };
      try { watched.__forgeSnapWatch = true; arr.push = watched; } catch (e) { /* a frozen array simply means no automatic steps */ }
    }
    // The app's save is typed as a plain function, so the marker is carried on an `any` view of it rather than added to the
    // global's type: the marker is this script's own bookkeeping, not part of the app's surface.
    var originalSave = /** @type {any} */ (root.save);
    if (typeof originalSave === 'function' && !originalSave.__forgeSnapWatch) {
      var save = originalSave;
      var saved = function () {
        var out = save.apply(this, arguments);
        try {
          if (snapState.page) snapState.page.end().then(function (done) { if (done) return refreshSnapshots(); return null; }, readoptAfterRefusal).then(redraw, function () {});
        } catch (e) { /* see above */ }
        return out;
      };
      try { saved.__forgeSnapWatch = true; root.save = saved; } catch (e) { /* no hook, no automatic steps */ }
    }
  }

  function ensureSnapshots() {
    if (snapState.ready || snapState.starting) return Promise.resolve(snapState.ready);
    var S = root.ForgeSnapshots;
    if (!S || typeof S.openSnapshotDb !== 'function' || typeof S.createSnapshotStore !== 'function') {
      snapState.unavailable = true;
      return Promise.resolve(false);
    }
    snapState.starting = true;
    // When boot handed the page a Steps launcher, the store is built over launcher.db - the step switch's forwarding db - so a
    // fold moves the very db Steps read and write, and no second adapter sits beside the switch. Boot's readiness promise is
    // created at its script's parse time, before this mount can run; while it is pending the store waits. When it settles null
    // (or boot is absent), the old adapter opens directly, exactly as before the switch existed.
    var L = root.ForgeStepsLauncher || null;
    var waiting = L ? Promise.resolve(L)
      : (root.ForgeStepsLauncherReady && typeof root.ForgeStepsLauncherReady.then === 'function' ? root.ForgeStepsLauncherReady : Promise.resolve(null));
    return waiting.then(function (launcher) {
      if (launcher && launcher.db) return launcher.db;
      return S.openSnapshotDb();
    }).then(function (db) {
      if (!db) { snapState.unavailable = true; return false; }
      snapState.store = S.createSnapshotStore({ db: db });
      snapState.page = S.createPageSnapshots({
        store: snapState.store,
        files: projectMap,
        hist: function () { return Forge.state.hist; },
        snaps: function () { return Forge.state.snaps; },
        lang: lang,
        // The restore wrote into the live map and V5's arrays: persist and redraw through the app's own calls.
        onChange: function () {
          try { if (typeof root.save === 'function') root.save(); } catch (e) { /* the files are already in the map */ }
          try { if (typeof root.render === 'function') root.render(); } catch (e) { /* see above */ }
        },
      });
      snapState.ready = true;
      watchSteps();
      return refreshSnapshots().then(function () { return true; });
    }).then(function (ok) {
      snapState.starting = false;
      redraw();
      return ok;
    }, function () {
      snapState.starting = false;
      snapState.unavailable = true;
      redraw();
      return false;
    });
  }

  function mount() {
    var B = root.ForgeToolRuntime;
    if (!B) return { mounted: false, reason: 'the tool runtime bundle is not loaded' };
    var el = surface();
    if (!el) return { mounted: false, reason: 'no document body yet' };
    var runtime = null;
    if (typeof root.fetch === 'function') {
      // installToolRuntime is flag-gated: with the flag off it installs nothing and the panel still draws the records.
      // The approval engine comes from the stored preset, which the settings surface owns. Nothing stored means ask-all, so the
      // page path fails closed: a call nobody approved does not run.
      var approvals = root.ForgeApprovals || null;
      // The settings surface is the only writer of the preset, and the only holder of the capability the setter requires. Its
      // engine is what the guard consults; nothing else here can move the preset.
      settingsSurface = approvals && typeof approvals.createSettingsSurface === 'function'
        ? approvals.createSettingsSurface({ store: store() })
        : null;
      runtime = B.installToolRuntime({
        Forge: Forge,
        records: B.TOOL_RECORDS,
        store: store(),
        fetchImpl: root.fetch.bind(root),
        approval: settingsSurface ? settingsSurface.engine() : undefined,
      });
    }
    var installed = !!(runtime && runtime.installed);
    loopState.runtime = runtime;
    // A language change rebuilds the loop's sentences.
    loopState.loop = null;
    var plan = installed && typeof runtime.lastPlan === 'function' ? runtime.lastPlan() : null;
    var attempts = installed ? runtime.attempts() : null;
    B.renderPanel({
      doc: root.document, root: el, store: store(), records: B.TOOL_RECORDS, plan: plan, attempts: attempts, snapshots: snapshotsInput(),
      // The permission row is drawn from the first paint, not only when the fix loop is ready: it is the app's own setting.
      presets: settingsSurface ? { current: settingsSurface.preset(), onPick: function (name) { settingsSurface.set(name); redrawPanel(el); },
        dangerous: { on: settingsSurface.dangerous(), onToggle: function (on) { settingsSurface.setDangerous(on); redrawPanel(el); } } } : null,
      pending: installed ? {
        items: pendingItems(),
        onGrant: function (id) { answerPending(el, id, 'grant'); },
        onRefuse: function (id) { answerPending(el, id, 'refuse'); },
        lastLine: lastApproval ? lastApproval.line : null,
        lastTone: lastApproval ? lastApproval.tone : 'ok',
      } : null,
    });
    el.setAttribute('data-forge-tools-installed', installed ? '1' : '0');
    // The fix loop's surface: nothing is offered until a check fails, and nothing runs until the button is pressed.
    // Live, not a snapshot. The model port and the guarded tool runtime arrive after the page loads - a provider is set and a
    // build installs the runtime - so a flag frozen here would answer about the world at init forever, and any UI that gates the
    // Fix it offer on it would never show the loop to the person the loop is for.
    Forge.fixLoop = Object.freeze({
      get installed() { return missingPieces().length === 0; },
      get missing() { return missingPieces(); },
      offer: function () { var l = ensureLoop(); return l ? l.offer() : null; },
      afterCheck: function (returned) { var l = ensureLoop(); return l ? l.afterCheck(returned) : false; },
      run: function () { return runFixLoopFromPanel(el); },
      last: function () { return loopState.lastRun; },
      redraw: function () { try { drawFixLoop(el); } catch (e) { /* see above */ } },
    });
    watchCheck();
    if (!missingPieces().length) { try { drawPanel(el); } catch (e) { /* the panel is already drawn */ } }
    // The snapshot store opens once, and the row is redrawn when it is ready: a browser without IndexedDB keeps the page and says
    // so in the row instead of failing to load.
    Forge.snapshots = Object.freeze({
      ready: function () { return snapState.ready; },
      unavailable: function () { return snapState.unavailable; },
      current: function () { return snapState.page ? snapState.page.current() : Promise.resolve(null); },
      begin: function () { return snapState.page ? snapState.page.begin() : Promise.resolve(null); },
      end: function () { return snapState.page ? snapState.page.end() : Promise.resolve(null); },
      restore: function (scope) { return runRestore(scope); },
      undo: function () { return runUndo(); },
      redraw: redraw,
    });
    ensureSnapshots();
    labelTab();
    // The shell's own words are drawn from their table here, on every mount: the same place the panel is drawn, so a language
    // change redraws both and the two can never be in different languages.
    try { var R = root.ForgeToolRuntime; if (R && typeof R.applyShell === 'function') R.applyShell(root.document, lang()); } catch (e) { /* the page keeps its own text */ }
    // The app's own scripts (the status line, the run light, the header toggle) redraw through this one hook, in the same
    // language, at the same moment. Nothing else in the page writes those strings.
    try { if (typeof Forge.shellPainted === 'function') Forge.shellPainted(lang()); } catch (e) { /* the page keeps its old words */ }
    return { mounted: true, installed: installed, panel: el, fixLoop: missingPieces().length === 0, missing: missingPieces() };
  }

  Forge.toolPanel = Object.freeze({ mount: mount });
  /**
   * One shell string for the app's own scripts (app.js, app5.js, app14.js), which are plain scripts and cannot import. The
   * caller always passes the English it used to print, so a page without the table - or a key that somehow is not there - still
   * reads, and the fallback is the sentence that was in the file before this table existed.
   */
  Forge.shellStr = function (key, vars, fallback) {
    var R = root.ForgeToolRuntime;
    if (!R || typeof R.shellT !== 'function') return fallback;
    try { return R.shellT(lang(), key, vars); } catch (e) { return fallback; }
  };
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
