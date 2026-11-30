// brain/skills-ui.js
// Skills tab (#t-skills / #skills-root): a safe-DOM panel over Forge.brain.skills.
// Browse registered skills/languages/frameworks, register new entries with explicit confirmation,
// define session-only lab tests and run them against a real connected model, and import/export
// JSON skill packages (never code). Kill switch: localStorage forge.skillsui=off hides the tab.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain || !Forge.brain.skills) {
    throw new Error('Forge.brain.skills must be loaded before brain/skills-ui.js');
  }

  const LS = root.localStorage;
  const KINDS = Forge.brain.skills.KINDS;
  let mounted = false;
  let activeSubTab = 'browse'; // 'browse' | 'register' | 'lab' | 'package'
  let selectedSkillId = null;
  let searchQuery = '';
  let kindFilter = '';
  let uiNotice = null;
  let lastLabResult = null;
  let pendingImport = null; // { report, pkg }
  let exportedJson = '';
  let isRendering = false;
  let labRunning = false;

  function el(tag, className, text) {
    const node = root.document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function field(host, name) {
    return host.querySelector('[data-skills-field="' + name + '"]');
  }

  function setNotice(kind, message) {
    let msg = String(message == null ? '' : message);
    try { msg = Forge.security.redactSecrets(msg); } catch { /* keep original */ }
    uiNotice = { kind, message: msg, at: Date.now() };
  }

  function getHost() {
    return root.document.querySelector('#skills-root') || root.document.querySelector('#t-skills');
  }

  function inputRow(labelText, fieldName, opts = {}) {
    const wrap = el('div', 'skills-field');
    wrap.append(el('label', 'small', labelText));
    const tag = opts.textarea ? 'textarea' : (opts.select ? 'select' : 'input');
    const input = el(tag, opts.textarea ? 'factory-textarea' : 'factory-input');
    input.setAttribute('data-skills-field', fieldName);
    if (opts.textarea) input.rows = opts.rows || 3;
    if (opts.placeholder) input.setAttribute('placeholder', opts.placeholder);
    if (opts.value !== undefined) input.value = opts.value;
    if (opts.select) {
      for (const v of opts.select) {
        const o = el('option', '', v.label || v);
        o.value = v.value !== undefined ? v.value : v;
        if (opts.value !== undefined && o.value === opts.value) o.selected = true;
        input.appendChild(o);
      }
    }
    wrap.append(input);
    return wrap;
  }

  function readDraft(host, names) {
    const out = {};
    for (const n of names) {
      const f = field(host, n);
      out[n] = f ? String(f.value || '').trim() : '';
    }
    return out;
  }

  // ---------- Browse ----------

  function renderBrowse(host) {
    const bar = el('div', 'brain-actions');
    const search = el('input', 'factory-input');
    search.setAttribute('data-skills-field', 'search');
    search.setAttribute('placeholder', 'Search skills...');
    search.value = searchQuery;
    search.addEventListener('change', () => { searchQuery = String(search.value || ''); render(); });
    const kindSel = el('select', 'factory-input');
    kindSel.setAttribute('data-skills-field', 'kindfilter');
    const all = el('option', '', 'All kinds'); all.value = ''; kindSel.appendChild(all);
    for (const k of KINDS) { const o = el('option', '', k); o.value = k; if (k === kindFilter) o.selected = true; kindSel.appendChild(o); }
    kindSel.addEventListener('change', () => { kindFilter = String(kindSel.value || ''); render(); });
    bar.append(search, kindSel);
    host.append(bar);

    let list = Forge.brain.skills.listSkills(kindFilter || undefined);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      list = list.filter(s => s.id.includes(q) || (s.label || '').toLowerCase().includes(q));
    }
    host.append(el('div', 'small', list.length + ' registered entr' + (list.length === 1 ? 'y' : 'ies') + '. Declaring a skill never raises its level; only real test runs do.'));

    if (!list.length) {
      host.append(el('div', 'brain-notice', 'Nothing registered yet. Use the Register tab to add a skill, language or framework.'));
      return;
    }

    const table = el('div', 'skills-list');
    for (const s of list) {
      const row = el('button', 'skills-row' + (s.id === selectedSkillId ? ' on' : ''));
      row.type = 'button';
      row.setAttribute('data-skill-id', s.id);
      row.append(
        el('span', 'skills-row-id', s.id + '@' + s.version),
        el('span', 'skills-chip', s.kind),
        el('span', 'small', s.dependsOn.length ? 'deps: ' + s.dependsOn.join(', ') : 'no deps')
      );
      row.addEventListener('click', () => { selectedSkillId = s.id; render(); });
      table.append(row);
    }
    host.append(table);

    if (selectedSkillId) renderDetail(host, selectedSkillId);
  }

  function renderDetail(host, id) {
    const s = Forge.brain.skills.getSkill(id);
    if (!s) { selectedSkillId = null; return; }
    const card = el('div', 'brain-card skills-detail');
    card.append(el('b', '', s.label + '  (' + s.id + ')'));
    if (s.description) card.append(el('p', 'small', s.description));
    card.append(el('div', 'small', 'Kind: ' + s.kind + '   Latest: ' + s.version + '   Versions: ' + Forge.brain.skills.getVersions(s.id).join(', ')));

    const deps = Forge.brain.skills.getDependencies(s.id);
    card.append(el('div', 'small', 'Dependencies: ' + (deps.dependencies.length ? deps.dependencies.join(', ') : 'none') +
      (deps.missing.length ? '   MISSING: ' + deps.missing.join(', ') : '')));
    if (deps.missing.length) card.append(el('div', 'brain-notice kind-warn', 'This entry depends on unregistered ids: ' + deps.missing.join(', ')));

    if (s.references.length) {
      card.append(el('b', '', 'References'));
      for (const r of s.references) {
        card.append(el('div', 'brain-log-row', (r.title || '(untitled)') + (r.url ? ' - ' + r.url : '') + (r.note ? ' - ' + r.note : '')));
      }
    }

    card.append(el('b', '', 'Proficiency (per brain)'));
    card.append(el('div', 'small', 'Levels come only from counted evidence: live model runs and executed tests.'));
    const prow = el('div', 'brain-actions');
    const bin = el('input', 'factory-input');
    bin.setAttribute('data-skills-field', 'brainid');
    bin.setAttribute('placeholder', 'brain id (e.g. core.coder)');
    const pbtn = el('button', '', 'Check proficiency');
    pbtn.type = 'button'; pbtn.id = 'skills-prof-btn';
    pbtn.addEventListener('click', () => {
      const b = String(bin.value || '').trim();
      if (!b) { setNotice('warn', 'Enter a brain id to check.'); render(); return; }
      const p = Forge.brain.skills.computeProficiency(b, s.id);
      setNotice('ok', b + ' on ' + s.id + ': ' + p.level + (p.score === null ? ' (no counted evidence yet)' : ' score ' + p.score + ', ' + p.evidenceCount + ' counted runs, pass rate ' + p.passRate));
      render();
    });
    prow.append(bin, pbtn);
    card.append(prow);
    host.append(card);
  }

  // ---------- Register ----------

  function renderRegister(host) {
    host.append(el('div', 'small', 'Add a skill, language, framework, runtime or tool. Ids are lowercase; versions are semver (x.y.z). Registering the same version twice with different content is refused; bump the version instead.'));
    const form = el('div', 'brain-card');
    form.append(inputRow('Id (lowercase, e.g. python or web-a11y)', 'id', { placeholder: 'my-skill' }));
    form.append(inputRow('Kind', 'kind', { select: KINDS, value: 'skill' }));
    form.append(inputRow('Version', 'version', { placeholder: '1.0.0', value: '1.0.0' }));
    form.append(inputRow('Label', 'label', { placeholder: 'Human readable name' }));
    form.append(inputRow('Description', 'description', { textarea: true, rows: 3, placeholder: 'What this entry covers' }));
    form.append(inputRow('Depends on (comma separated ids)', 'dependsOn', { placeholder: 'python, pytest' }));
    form.append(inputRow('Target (runtime/tool only)', 'target', { placeholder: 'e.g. node >= 18' }));
    const btn = el('button', 'pri', 'Register entry');
    btn.type = 'button'; btn.id = 'skills-register-btn';
    btn.addEventListener('click', () => {
      const d = readDraft(host, ['id', 'kind', 'version', 'label', 'description', 'dependsOn', 'target']);
      if (!d.id) { setNotice('warn', 'An id is required.'); render(); return; }
      const entry = {
        id: d.id, kind: d.kind || 'skill', version: d.version || '1.0.0',
        label: d.label || d.id, description: d.description,
        dependsOn: d.dependsOn ? d.dependsOn.split(',').map(x => x.trim()).filter(Boolean) : [],
      };
      if (d.target) entry.target = d.target;
      const okgo = root.confirm('Register ' + entry.id + '@' + entry.version + ' (' + entry.kind + ')? This only declares it; proficiency still needs real test runs.');
      if (!okgo) { setNotice('warn', 'Registration cancelled.'); render(); return; }
      try {
        const saved = Forge.brain.skills.registerSkill(entry);
        setNotice('ok', 'Registered ' + saved.id + '@' + saved.version + '. Level stays "unverified" until real test runs pass.');
        selectedSkillId = saved.id;
        activeSubTab = 'browse';
      } catch (e) {
        setNotice('err', 'Refused: ' + (e && e.message ? e.message : e));
      }
      render();
    });
    form.append(btn);
    host.append(form);
  }

  // ---------- Lab ----------

  function renderLab(host) {
    host.append(el('div', 'small', 'The lab sends prompts to a healthy local model only. It records simple text checks, not proof of real programming ability. Lab tests live in memory for this session only.'));
    const all = Forge.brain.skills.listSkills();
    if (!all.length) { host.append(el('div', 'brain-notice', 'Register a skill first.')); return; }

    const skillId = selectedSkillId && all.some(s => s.id === selectedSkillId) ? selectedSkillId : all[0].id;
    const form = el('div', 'brain-card');
    const skillRow = inputRow('Skill', 'labskill', { select: all.map(s => ({ value: s.id, label: s.id })), value: skillId });
    form.append(skillRow);
    form.append(inputRow('Brain id the run counts for', 'labbrain', { placeholder: 'core.coder' }));
    host.append(form);
    field(form, 'labskill').addEventListener('change', ev => { selectedSkillId = String(ev && ev.target ? ev.target.value : field(form, 'labskill').value); lastLabResult = null; render(); });

    const tests = Forge.brain.skills.listLabTests(skillId);
    const tcard = el('div', 'brain-card');
    tcard.append(el('b', '', 'Tests for ' + skillId + ' (' + tests.length + ')'));
    for (const t of tests) {
      tcard.append(el('div', 'brain-log-row', t.id + ': ' + t.prompt.slice(0, 140)));
    }
    tcard.append(el('div', 'small', 'Add a test (session only): the pass rule is a plain "output must contain" check.'));
    tcard.append(inputRow('Test id', 'testid', { placeholder: 'smoke-1' }));
    tcard.append(inputRow('Prompt sent to the model', 'testprompt', { textarea: true, rows: 3 }));
    tcard.append(inputRow('Pass rule: output must contain', 'testmust', { placeholder: 'expected text' }));
    const addBtn = el('button', '', 'Add test');
    addBtn.type = 'button'; addBtn.id = 'skills-addtest-btn';
    addBtn.addEventListener('click', () => {
      const d = readDraft(host, ['testid', 'testprompt', 'testmust']);
      if (!d.testid || !d.testmust) { setNotice('warn', 'A test needs an id and a pass rule.'); render(); return; }
      try {
        const must = d.testmust;
        Forge.brain.skills.defineLabTest(skillId, {
          id: d.testid,
          prompt: d.testprompt || ('Reply with: ' + must),
          check: out => out.includes(must),
        });
        setNotice('ok', 'Test ' + d.testid + ' added for this session.');
      } catch (e) {
        setNotice('err', 'Refused: ' + (e && e.message ? e.message : e));
      }
      render();
    });
    tcard.append(addBtn);

    const runBtn = el('button', 'pri', 'Run against the connected model');
    runBtn.type = 'button'; runBtn.id = 'skills-run-btn';
    if (!tests.length || labRunning) runBtn.disabled = true;
    runBtn.addEventListener('click', async () => {
      if (labRunning) return;
      const d = readDraft(host, ['labbrain']);
      if (!d.labbrain) { setNotice('warn', 'Enter the brain id this run counts for.'); render(); return; }
      if (!Forge.models || typeof Forge.models.invoke !== 'function' || !Forge.models.listAdapters().some(a => a.adapterType === 'local' && a.health && a.health.available)) {
        setNotice('warn', 'No model connected yet. Add a provider in Settings first, then run. Nothing was recorded.');
        render(); return;
      }
      labRunning = true;
      setNotice('ok', 'Running ' + tests.length + ' test(s) against the connected model...');
      render();
      try {
        const res = await Forge.brain.skills.runVerification(d.labbrain, skillId, {
          source: 'live-model',
          invoke: async prompt => {
            const r = await Forge.models.invoke({ preferLocal: true, allowCloud: false, allowCloudFallback: false, cloudConsent: false, messages: [{ role: 'user', content: prompt }] });
            if (!r || !r.ok) throw new Error(r && r.error ? r.error.message : 'Model call failed');
            return String(r.content || '');
          },
        });
        if (!res.ok) throw new Error(res.error || 'Run failed.');
        lastLabResult = res;
        setNotice('ok', 'Run finished. Level for ' + d.labbrain + ' on ' + skillId + ': ' + res.proficiency.level + '.');
      } catch (e) {
        setNotice('err', 'Run error: ' + (e && e.message ? e.message : e));
      } finally { labRunning = false; }
      render();
    });
    tcard.append(runBtn);
    host.append(tcard);

    if (lastLabResult) {
      const rc = el('div', 'brain-card');
      rc.append(el('b', '', 'Last run'));
      for (const r of lastLabResult.results) {
        rc.append(el('div', 'brain-log-row', r.testId + ': score ' + r.score + (r.passed ? ' PASS' : ' FAIL') + (r.counted ? ' (counted)' : ' (not counted)') + (r.note ? ' - ' + r.note : '')));
      }
      host.append(rc);
    }
  }

  // ---------- Package ----------

  function renderPackage(host) {
    const card = el('div', 'brain-card');
    card.append(el('b', '', 'Export / import skill packages (JSON only, never code)'));
    const expBtn = el('button', '', 'Export all to JSON');
    expBtn.type = 'button'; expBtn.id = 'skills-export-btn';
    expBtn.addEventListener('click', () => {
      const pkg = Forge.brain.skills.exportPackage();
      exportedJson = JSON.stringify(pkg, null, 2);
      setNotice('ok', 'Exported ' + pkg.skills.length + ' entries. Copy the JSON below.');
      render();
    });
    card.append(expBtn);
    const area = el('textarea', 'factory-textarea');
    area.setAttribute('data-skills-field', 'package');
    area.rows = 8;
    area.value = exportedJson;
    card.append(area);

    const impBtn = el('button', '', 'Check package for import');
    impBtn.type = 'button'; impBtn.id = 'skills-import-btn';
    impBtn.addEventListener('click', () => {
      let pkg;
      try { pkg = JSON.parse(String(area.value || '')); } catch { setNotice('err', 'Not valid JSON.'); render(); return; }
      const report = Forge.brain.skills.importPackage(pkg, { dryRun: true });
      pendingImport = { report, pkg };
      setNotice(report.ok ? 'ok' : 'warn', 'Check done: ' + report.accepted.length + ' accepted, ' + report.rejected.length + ' rejected, ' + report.conflicts.length + ' conflicts. Review below, then confirm.');
      render();
    });
    card.append(impBtn);
    host.append(card);

    if (pendingImport) {
      const rc = el('div', 'brain-card');
      rc.append(el('b', '', 'Import review (nothing imported yet)'));
      for (const a of pendingImport.report.accepted) rc.append(el('div', 'brain-log-row', 'accept: ' + a));
      for (const r of pendingImport.report.rejected) rc.append(el('div', 'brain-log-row', 'reject: ' + r.id + ' - ' + r.error));
      for (const c of pendingImport.report.conflicts) rc.append(el('div', 'brain-log-row', 'conflict: ' + c));
      const okBtn = el('button', 'pri', 'Confirm import');
      okBtn.type = 'button'; okBtn.id = 'skills-import-confirm-btn';
      okBtn.addEventListener('click', () => {
        const go = root.confirm('Import ' + pendingImport.report.accepted.length + ' entries? Conflicting or rejected entries are skipped.');
        if (!go) { setNotice('warn', 'Import cancelled.'); pendingImport = null; render(); return; }
        const report = Forge.brain.skills.importPackage(pendingImport.pkg, { allowPartial: true });
        setNotice(report.ok ? 'ok' : 'warn', 'Imported ' + report.accepted.length + ', rejected ' + report.rejected.length + ', conflicts ' + report.conflicts.length + '.');
        pendingImport = null;
        exportedJson = '';
        render();
      });
      const cancelBtn = el('button', '', 'Discard');
      cancelBtn.type = 'button'; cancelBtn.id = 'skills-import-cancel-btn';
      cancelBtn.addEventListener('click', () => { pendingImport = null; setNotice('warn', 'Import discarded.'); render(); });
      rc.append(okBtn, cancelBtn);
      host.append(rc);
    }
  }

  // ---------- Frame ----------

  function render() {
    if (isRendering) return;
    const host = getHost();
    if (!host) return;
    isRendering = true;
    try {
      host.textContent = '';
      const topbar = el('div', 'brain-topbar');
      const sum = el('div', 'brain-summary');
      sum.append(
        el('b', '', 'Skills & languages'),
        el('span', 'small', Forge.brain.skills.listSkills().length + ' entries registered')
      );
      const subNav = el('div', 'brain-actions');
      const mkTab = (id, label) => {
        const b = el('button', activeSubTab === id ? 'pri' : '', label);
        b.type = 'button';
        b.setAttribute('data-skills-subtab', id);
        b.addEventListener('click', () => { activeSubTab = id; render(); });
        return b;
      };
      subNav.append(mkTab('browse', 'Browse'), mkTab('register', 'Register'), mkTab('lab', 'Lab'), mkTab('package', 'Package'));
      topbar.append(sum, subNav);
      host.append(topbar);
      if (uiNotice) host.append(el('div', 'brain-notice kind-' + uiNotice.kind, uiNotice.message));
      if (activeSubTab === 'browse') renderBrowse(host);
      else if (activeSubTab === 'register') renderRegister(host);
      else if (activeSubTab === 'lab') renderLab(host);
      else renderPackage(host);
    } finally {
      isRendering = false;
    }
  }

  function onActivate() {
    mounted = true;
    render();
  }

  Forge.events.on('tab:changed', data => {
    if (data && data.tab === 'skills') onActivate();
  });
  for (const evt of ['brain:skill-registered', 'brain:skill-evidence']) {
    Forge.events.on(evt, () => {
      if (mounted && Forge.state && Forge.state.ui && Forge.state.ui.activeTab === 'skills') render();
    });
  }

  Forge.brain.skillsUi = {
    mount: onActivate,
    onActivate,
    render,
    setSubTab: tab => { activeSubTab = tab; render(); },
    selectSkill: id => { selectedSkillId = id; render(); },
    getStateSnapshot: () => ({
      mounted,
      activeSubTab,
      selectedSkillId,
      searchQuery,
      kindFilter,
      notice: uiNotice,
      hasPendingImport: Boolean(pendingImport),
      lastLabOk: lastLabResult ? lastLabResult.ok : null,
    }),
  };

  Forge.modules.register('brain/skills-ui', {
    layer: 'brain',
    responsibility: 'Safe-DOM Skills tab: browse/register skills, session lab with real-model runs, JSON package import/export',
    exports: ['Forge.brain.skillsUi'],
  });

  // Kill switch: hide the tab entirely.
  try {
    if (LS && LS.getItem('forge.skillsui') === 'off') {
      const btn = root.document && root.document.querySelector('nav button[data-t="skills"]');
      if (btn) btn.style.display = 'none';
    }
  } catch { /* storage unavailable: keep the tab */ }
})(typeof globalThis !== 'undefined' ? globalThis : window);
