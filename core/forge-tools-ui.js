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
    var plan = installed && typeof runtime.lastPlan === 'function' ? runtime.lastPlan() : null;
    var attempts = installed ? runtime.attempts() : null;
    B.renderPanel({ doc: root.document, root: el, store: store(), records: B.TOOL_RECORDS, plan: plan, attempts: attempts });
    el.setAttribute('data-forge-tools-installed', installed ? '1' : '0');
    labelTab();
    return { mounted: true, installed: installed, panel: el };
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
