// brain/factory-ui.js
// Phase 5 Integrated Brain Factory UI (#t-factory / #factory-root).
// Pure safe DOM (textContent only, zero dynamic innerHTML), real factory/versioning/import-export/template actions,
// explicit user confirmation for registration, version creation, rollback, and template deletion.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain || !Forge.brain.factory) {
    throw new Error('Forge.brain.factory must be loaded before brain/factory-ui.js');
  }

  let mounted = false;
  let activeSubTab = 'create'; // 'create' | 'manage' | 'templates'
  let activePreview = null;
  let selectedManageBrainId = null;
  let versionDiffResult = null;
  let exportedJsonPayload = null;
  let searchFilter = { query: '', type: '', language: '' };
  let uiNotice = null;
  let isRendering = false;

  // Draft form state preserved across re-renders
  const draftForm = {
    prompt: '',
    templateId: '',
    useModel: false,
    consultRefs: true,
  };

  function el(tag, className, text) {
    const node = root.document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function safeRedact(val) {
    try {
      return Forge.security.redactSecrets(String(val ?? ''));
    } catch {
      return String(val ?? '');
    }
  }

  function setNotice(kind, message) {
    uiNotice = { kind, message: safeRedact(message), at: Date.now() };
  }

  function parseCsv(val) {
    return String(val || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }

  function getHost() {
    return root.document.querySelector('#factory-root') || root.document.querySelector('#t-factory');
  }

  function ensureBrainsReady() {
    if (Forge.brain.reference && typeof Forge.brain.reference.registerAll === 'function') {
      Forge.brain.reference.registerAll();
    }
  }

  async function handleGenerateDraft() {
    if (!draftForm.prompt.trim() && !draftForm.templateId) {
      setNotice('warn', 'Enter a brain description or select a starter template.');
      render();
      return;
    }
    try {
      const draft = await Forge.brain.factory.createBrainDraft(
        { prompt: draftForm.prompt, templateId: draftForm.templateId || undefined },
        { useModel: draftForm.useModel }
      );
      activePreview = await Forge.brain.factory.prepareBrainRegistration(draft, {
        consultReferenceBrains: draftForm.consultRefs,
        skipModelProbe: !draftForm.useModel,
        autoRegisterType: true,
        autoRegisterCapabilities: true,
      });
      setNotice(
        activePreview.readyToApprove ? 'ok' : 'warn',
        `Prepared preview "${activePreview.definition.brainId}" (${draft.modelAssistance.mode}). Review security & tests before approving.`
      );
    } catch (err) {
      setNotice('err', `Draft generation error: ${err && err.message ? err.message : err}`);
    }
    render();
  }

  function renderCreateSubTab(container) {
    const templates = Forge.brain.factory.listTemplates();

    // Step 1: Natural Language / Template Input Card
    const formCard = el('div', 'brain-card');
    formCard.append(el('h3', '', '1. Describe New Brain (Natural Language / Manual / Template)'));

    const promptArea = el('textarea', 'factory-textarea');
    promptArea.id = 'factory-prompt';
    promptArea.rows = 3;
    promptArea.placeholder = 'Example: Create a specialist brain for Python and FastAPI APIs, or Accounting & Financial Systems...';
    promptArea.value = draftForm.prompt;
    promptArea.oninput = e => { draftForm.prompt = e.target.value; };

    const controlsRow = el('div', 'brain-actions');
    const tplSelect = el('select', '');
    tplSelect.id = 'factory-template';
    const optNone = el('option', '', 'No Template (Auto-Detect / Custom)');
    optNone.value = '';
    tplSelect.append(optNone);
    for (const t of templates) {
      const o = el('option', '', t.name);
      o.value = t.templateId;
      if (draftForm.templateId === t.templateId) o.selected = true;
      tplSelect.append(o);
    }
    tplSelect.onchange = e => { draftForm.templateId = e.target.value; };

    const useModelLbl = el('label', 'factory-check');
    const useModelChk = el('input', '');
    useModelChk.type = 'checkbox';
    useModelChk.id = 'factory-use-model';
    useModelChk.checked = draftForm.useModel;
    useModelChk.onchange = e => { draftForm.useModel = Boolean(e.target.checked); };
    useModelLbl.append(useModelChk, el('span', '', 'Use Local Model (falls back to manual if offline)'));

    const refsLbl = el('label', 'factory-check');
    const refsChk = el('input', '');
    refsChk.type = 'checkbox';
    refsChk.id = 'factory-consult-refs';
    refsChk.checked = draftForm.consultRefs;
    refsChk.onchange = e => { draftForm.consultRefs = Boolean(e.target.checked); };
    refsLbl.append(refsChk, el('span', '', 'Consult Reference Brains'));

    const genBtn = el('button', 'pri', 'Generate Brain Definition');
    genBtn.id = 'factory-generate-btn';
    genBtn.type = 'button';
    genBtn.onclick = () => handleGenerateDraft();

    controlsRow.append(tplSelect, useModelLbl, refsLbl, genBtn);
    formCard.append(promptArea, controlsRow);
    container.append(formCard);

    if (!activePreview) return;

    const p = activePreview;
    const def = p.definition;

    // Step 2: Pipeline Status, Validation, Security, Tests, Conflicts
    const stagesCard = el('div', 'brain-card');
    stagesCard.append(el('h4', '', `Creation Pipeline Preview (${p.previewId})`));

    const badgeBar = el('div', 'brain-item-tags');
    badgeBar.append(
      el('span', 'brain-chip ' + (p.validation.valid ? 'ok' : 'warn'), `Contract: ${p.validation.valid ? 'VALID' : 'INVALID'}`),
      el('span', 'brain-chip ' + (p.security.passed ? 'ok' : 'warn'), `Security: ${p.security.passed ? 'PASSED' : 'BLOCKED'} (Risk: ${p.security.riskLevel.toUpperCase()})`),
      el('span', 'brain-chip ' + (p.testReport.offlinePassed ? 'ok' : 'warn'), `Offline Checks: ${p.testReport.offlinePassed ? 'PASS' : 'FAIL'}`),
      el('span', 'brain-chip ' + (p.testReport.readyForExecution ? 'ok' : 'muted'), `Live Runtime: ${p.testReport.readyForExecution ? 'READY' : 'PREREQS OFFLINE'}`),
      el('span', 'brain-chip ' + (!p.conflicts.hasBlockingConflicts ? 'ok' : 'warn'), `Conflicts: ${p.conflicts.conflicts.length}`)
    );
    stagesCard.append(badgeBar);

    if (p.validation.errors.length) {
      stagesCard.append(el('div', 'brain-err-box', 'Contract Errors: ' + p.validation.errors.map(e => `${e.field}: ${e.message}`).join(' | ')));
    }
    if (p.security.blockedReasons.length) {
      stagesCard.append(el('div', 'brain-err-box', 'Security Blocked Reasons: ' + p.security.blockedReasons.join(' | ')));
    }
    if (p.security.warnings.length) {
      stagesCard.append(el('div', 'brain-notice kind-warn', 'Security Warnings: ' + p.security.warnings.join(' | ')));
    }
    if (p.testReport.missingRequirements.length) {
      stagesCard.append(el('div', 'small', 'Unavailable Requirements (honest runtime status): ' + p.testReport.missingRequirements.join(', ')));
    }
    for (const c of p.conflicts.conflicts) {
      stagesCard.append(el('div', 'brain-err-box', `Conflict: ${c.message} Suggestion: ${c.suggestedResolution}`));
    }
    for (const adv of p.conflicts.advisories) {
      stagesCard.append(el('div', 'brain-log-row', `[${adv.type}] ${adv.message} — ${adv.suggestedResolution}`));
    }
    if (p.referenceAdvice && p.referenceAdvice.consulted) {
      const r = p.referenceAdvice.reports;
      if (r.architect) stagesCard.append(el('div', 'brain-log-row', `Architect Review: ${r.architect.scopeAssessment}`));
      if (r.security) stagesCard.append(el('div', 'brain-log-row', `Security Brain Audit: risk=${r.security.riskLevel}, passed=${r.security.passed}`));
      if (r.qa) stagesCard.append(el('div', 'brain-log-row', `QA Brain Assertions (${r.qa.authoredAssertions.length}): ${r.qa.authoredAssertions.join(' | ')}`));
      if (r.reviewer) stagesCard.append(el('div', 'brain-log-row', `Reviewer Brain: maintainabilityOk=${r.reviewer.maintainabilityOk}`));
    }
    container.append(stagesCard);

    // Step 3: Editable Definition Review & Final Approval
    const editCard = el('div', 'brain-card');
    editCard.append(el('h4', '', 'Review & Edit Definition Before Approval (Default-Deny Enforced)'));

    const fieldsGrid = el('div', 'brain-two-col');
    const inputs = {};
    const addInput = (key, label, value) => {
      const box = el('div', '');
      box.append(el('label', '', label));
      const inp = el('input', 'factory-input');
      inp.type = 'text';
      inp.setAttribute('data-factory-field', key);
      inp.value = value;
      box.append(inp);
      fieldsGrid.append(box);
      inputs[key] = inp;
    };

    addInput('brainId', 'Brain ID', def.brainId);
    addInput('displayName', 'Display Name', def.displayName);
    addInput('version', 'Version (SemVer)', def.version);
    addInput('brainType', 'Brain Type (open)', def.brainType);
    addInput('category', 'Category', def.category);
    addInput('supportedLanguages', 'Languages (comma-separated)', (def.supportedLanguages || []).join(', '));
    addInput('frameworks', 'Frameworks (comma-separated)', (def.frameworks || []).join(', '));
    addInput('domains', 'Domains (comma-separated)', (def.domains || []).join(', '));
    addInput('skills', 'Skills (comma-separated)', (def.skills || []).join(', '));
    addInput('capabilities', 'Capabilities (comma-separated)', (def.capabilities || []).join(', '));
    addInput('permissions', 'Requested Permissions (Default-Deny)', (def.permissionProfile?.permissions || []).join(', '));
    addInput('pathScopes', 'Path Scopes (comma-separated)', (def.permissionProfile?.pathScopes || []).join(', '));

    editCard.append(fieldsGrid);

    const descLbl = el('label', '', 'Description');
    const descInp = el('textarea', 'factory-textarea');
    descInp.rows = 2;
    descInp.setAttribute('data-factory-field', 'description');
    descInp.value = def.description;
    editCard.append(descLbl, descInp);

    const collectPatch = () => ({
      brainId: inputs.brainId.value.trim(),
      displayName: inputs.displayName.value.trim(),
      version: inputs.version.value.trim(),
      brainType: inputs.brainType.value.trim().toLowerCase(),
      category: inputs.category.value.trim(),
      description: descInp.value.trim(),
      supportedLanguages: parseCsv(inputs.supportedLanguages.value),
      frameworks: parseCsv(inputs.frameworks.value),
      domains: parseCsv(inputs.domains.value),
      skills: parseCsv(inputs.skills.value),
      capabilities: parseCsv(inputs.capabilities.value),
      permissionProfile: Object.assign({}, def.permissionProfile, {
        permissions: parseCsv(inputs.permissions.value),
        pathScopes: parseCsv(inputs.pathScopes.value),
      }),
    });

    const actionRow = el('div', 'brain-actions');
    const updateBtn = el('button', '', 'Apply Edits & Re-Validate');
    updateBtn.id = 'factory-update-btn';
    updateBtn.type = 'button';
    updateBtn.onclick = async () => {
      const res = await Forge.brain.factory.updatePreviewDefinition(p.previewId, collectPatch(), {
        consultReferenceBrains: draftForm.consultRefs,
        skipModelProbe: true,
        autoRegisterType: true,
        autoRegisterCapabilities: true,
      });
      if (res.ok) {
        activePreview = res.preview;
        setNotice(activePreview.readyToApprove ? 'ok' : 'warn', `Updated preview for "${activePreview.definition.brainId}".`);
      } else {
        setNotice('err', res.error || 'Failed to update preview.');
      }
      render();
    };

    const approveBtn = el('button', 'pri', 'Approve & Register Brain');
    approveBtn.id = 'factory-approve-btn';
    approveBtn.type = 'button';
    approveBtn.disabled = !p.readyToApprove;
    approveBtn.onclick = async () => {
      const regRes = await Forge.brain.factory.registerGeneratedBrain(p.previewId, {
        skipModelProbe: true,
      });
      if (regRes.ok) {
        selectedManageBrainId = regRes.registered.brainId;
        activePreview = null;
        setNotice('ok', `Registered "${regRes.registered.brainId}" v${regRes.registered.version} with Default-Deny (0 auto-granted permissions).`);
      } else {
        setNotice('warn', regRes.error || 'Registration cancelled or blocked.');
      }
      render();
    };

    const cancelBtn = el('button', '', 'Cancel Registration');
    cancelBtn.id = 'factory-cancel-btn';
    cancelBtn.type = 'button';
    cancelBtn.onclick = () => {
      Forge.brain.factory.cancelPreview(p.previewId);
      activePreview = null;
      setNotice('warn', 'Cancelled preview; nothing was registered.');
      render();
    };

    actionRow.append(updateBtn, approveBtn, cancelBtn);
    editCard.append(actionRow);
    container.append(editCard);
  }

  function renderManageSubTab(container) {
    ensureBrainsReady();
    const allBrains = Forge.brain.registry.list({ includeDisabled: true });

    // Filter bar
    const filterCard = el('div', 'brain-card');
    filterCard.append(el('h3', '', 'Manage Brains, SemVer Versions & Safe Import / Export'));
    const filterRow = el('div', 'brain-actions');

    const qInp = el('input', 'factory-input');
    qInp.placeholder = 'Search ID, name, domain, language...';
    qInp.value = searchFilter.query;
    qInp.oninput = e => { searchFilter.query = e.target.value; render(); };

    const typeSel = el('select', '');
    const optAll = el('option', '', 'All Types');
    optAll.value = '';
    typeSel.append(optAll);
    for (const bt of Forge.brain.contract.listBrainTypes()) {
      const o = el('option', '', bt.id);
      o.value = bt.id;
      if (searchFilter.type === bt.id) o.selected = true;
      typeSel.append(o);
    }
    typeSel.onchange = e => { searchFilter.type = e.target.value; render(); };
    filterRow.append(qInp, typeSel);
    filterCard.append(filterRow);
    container.append(filterCard);

    const qLower = searchFilter.query.trim().toLowerCase();
    const filtered = allBrains.filter(b => {
      if (searchFilter.type && b.definition.brainType !== searchFilter.type) return false;
      if (!qLower) return true;
      const d = b.definition;
      const hay = [b.brainId, d.displayName, d.category, ...(d.supportedLanguages || []), ...(d.domains || [])].join(' ').toLowerCase();
      return hay.includes(qLower);
    });

    const layout = el('div', 'brain-layout');
    const listCol = el('div', 'brain-list-col');
    for (const b of filtered) {
      const item = el('button', 'brain-item' + (selectedManageBrainId === b.brainId ? ' on' : ''));
      item.type = 'button';
      item.setAttribute('data-manage-brain', b.brainId);
      item.append(
        el('b', 'brain-item-name', `${b.definition.displayName} (v${b.version})`),
        el('div', 'brain-item-sub', `${b.brainId} · versions: ${b.availableVersions.join(', ')}`),
        el('div', 'small', `Languages: ${b.definition.supportedLanguages.join(', ') || '-'} · Domains: ${b.definition.domains.join(', ') || '-'}`)
      );
      item.onclick = () => {
        selectedManageBrainId = b.brainId;
        versionDiffResult = null;
        exportedJsonPayload = null;
        render();
      };
      listCol.append(item);
    }

    const detailCol = el('div', 'brain-detail-col');
    const active = filtered.find(b => b.brainId === selectedManageBrainId) || filtered[0] || null;
    if (active) {
      selectedManageBrainId = active.brainId;
      const vers = active.availableVersions || [active.version];

      // Version Control & Rollback Card
      const verCard = el('div', 'brain-card');
      verCard.append(
        el('h4', '', `Version Management: ${active.brainId}`),
        el('div', 'small', `Active Version: v${active.version} | Latest: v${active.latestVersion} | Pinned: ${active.pinnedVersion || 'none (following latest)'} | All Versions: ${vers.join(', ')}`)
      );

      // Compare + Rollback controls
      const verControls = el('div', 'brain-actions');
      const selA = el('select', '');
      const selB = el('select', '');
      for (const v of vers) {
        const oa = el('option', '', 'v' + v);
        oa.value = v;
        selA.append(oa);
        const ob = el('option', '', 'v' + v);
        ob.value = v;
        if (v === active.version) ob.selected = true;
        selB.append(ob);
      }

      const cmpBtn = el('button', '', 'Compare Versions');
      cmpBtn.type = 'button';
      cmpBtn.onclick = () => {
        versionDiffResult = Forge.brain.factory.compareBrainVersions(active.brainId, selA.value, selB.value);
        render();
      };

      const rbBtn = el('button', '', 'Rollback to A (Confirm)');
      rbBtn.type = 'button';
      rbBtn.onclick = async () => {
        const res = await Forge.brain.factory.rollbackBrainVersion(active.brainId, selA.value);
        if (res.ok) setNotice('ok', `Rolled back "${active.brainId}" to v${res.activeVersion} (previous versions preserved).`);
        else setNotice('warn', res.error || 'Rollback cancelled.');
        render();
      };

      const expBtn = el('button', '', 'Export JSON');
      expBtn.type = 'button';
      expBtn.onclick = () => {
        const exp = Forge.brain.factory.exportBrainDefinition(active.brainId, active.version);
        if (exp.ok) {
          exportedJsonPayload = exp;
          if (Forge.dom && typeof Forge.dom.downloadBlob === 'function') {
            Forge.dom.downloadBlob(exp.fileName, exp.json, 'application/json');
          }
          setNotice('ok', `Exported ${exp.fileName} safely.`);
        } else {
          setNotice('err', exp.error);
        }
        render();
      };

      verControls.append(el('span', 'small', 'A:'), selA, el('span', 'small', 'B:'), selB, cmpBtn, rbBtn, expBtn);
      verCard.append(verControls);

      if (versionDiffResult && versionDiffResult.ok) {
        const d = versionDiffResult;
        verCard.append(el('div', 'brain-notice kind-warn', `Diff ${d.fromVersion} -> ${d.toVersion}: ${d.changes.length} change(s), sensitive: [${d.sensitiveChanges.join(', ') || 'none'}]`));
        for (const ch of d.changes) {
          verCard.append(el('div', 'brain-log-row', `${ch.sensitive ? '[SENSITIVE] ' : ''}${ch.field}: ${JSON.stringify(ch.before)} -> ${JSON.stringify(ch.after)}`));
        }
      }

      if (exportedJsonPayload) {
        const pre = el('pre', 'brain-log-row', exportedJsonPayload.json);
        verCard.append(pre);
      }

      // Create New Version inline form
      const bumpRow = el('div', 'brain-actions');
      const nextVerInp = el('input', 'factory-input');
      nextVerInp.placeholder = 'New SemVer (e.g. 1.0.1)';
      const parts = active.version.split('-')[0].split('.').map(Number);
      nextVerInp.value = `${parts[0] || 1}.${parts[1] || 0}.${(parts[2] || 0) + 1}`;
      const nextDescInp = el('input', 'factory-input');
      nextDescInp.placeholder = 'Updated description';
      nextDescInp.value = active.definition.description;

      const bumpBtn = el('button', 'pri', 'Create New Version (Confirm)');
      bumpBtn.type = 'button';
      bumpBtn.onclick = async () => {
        const res = await Forge.brain.factory.createBrainVersion(active.brainId, {
          version: nextVerInp.value.trim(),
          description: nextDescInp.value.trim(),
        });
        if (res.ok) setNotice('ok', `Created "${active.brainId}" v${res.newVersion}.`);
        else setNotice('warn', res.error || 'Version creation cancelled.');
        render();
      };
      bumpRow.append(nextVerInp, nextDescInp, bumpBtn);
      verCard.append(bumpRow);

      // Version history ledger
      const hist = Forge.brain.factory.getVersionHistory(active.brainId);
      if (hist.length) {
        verCard.append(el('div', 'small', 'Version History Ledger:'));
        for (const h of hist.slice(-6).reverse()) {
          verCard.append(el('div', 'brain-log-row', `${h.action} -> v${h.version}${h.fromVersion ? ' (from v' + h.fromVersion + ')' : ''}`));
        }
      }
      detailCol.append(verCard);
    }

    // Safe JSON Import Card
    const impCard = el('div', 'brain-card');
    impCard.append(el('h4', '', 'Safe Untrusted Brain JSON Import (Staged Preview — Never Auto-Registers)'));
    const impArea = el('textarea', 'factory-textarea');
    impArea.id = 'factory-import-json';
    impArea.rows = 4;
    impArea.placeholder = 'Paste exported .brain.json payload here...';
    const impBtn = el('button', '', 'Validate & Stage Import Preview');
    impBtn.id = 'factory-import-btn';
    impBtn.type = 'button';
    impBtn.onclick = async () => {
      const res = await Forge.brain.factory.importBrainDefinition(impArea.value);
      if (res.preview) {
        activePreview = res.preview;
        activeSubTab = 'create';
        setNotice(res.ok ? 'ok' : 'warn', res.ok ? `Staged imported brain "${res.preview.definition.brainId}" in Create/Preview tab (requires your approval).` : `Import flagged issues: ${res.error}`);
      } else {
        setNotice('err', res.error || 'Import failed.');
      }
      render();
    };
    impCard.append(impArea, impBtn);
    detailCol.append(impCard);

    layout.append(listCol, detailCol);
    container.append(layout);
  }

  function renderTemplatesSubTab(container) {
    const tpls = Forge.brain.factory.listTemplates();

    const tplCard = el('div', 'brain-card');
    tplCard.append(el('h3', '', 'Dynamic Brain Templates'));
    for (const t of tpls) {
      const row = el('div', 'brain-cap-row');
      row.append(
        el('code', '', t.templateId),
        el('span', 'brain-chip', t.brainType),
        el('span', 'small', `${t.name} — ${t.description}`)
      );
      const useBtn = el('button', '', 'Use Template');
      useBtn.type = 'button';
      useBtn.onclick = () => {
        draftForm.templateId = t.templateId;
        activeSubTab = 'create';
        setNotice('ok', `Selected template "${t.name}".`);
        render();
      };
      row.append(useBtn);
      if (!t.builtIn) {
        const delBtn = el('button', '', 'Delete');
        delBtn.type = 'button';
        delBtn.onclick = () => {
          const d = Forge.brain.factory.deleteTemplate(t.templateId);
          setNotice(d.ok ? 'warn' : 'muted', d.ok ? `Deleted template "${t.templateId}".` : d.error);
          render();
        };
        row.append(delBtn);
      }
      tplCard.append(row);
    }

    // Create / Save custom template
    tplCard.append(el('h4', '', 'Create & Save Custom Template'));
    const tGrid = el('div', 'brain-two-col');
    const tId = el('input', 'factory-input');
    tId.placeholder = 'templateId (e.g. template.fintech)';
    const tName = el('input', 'factory-input');
    tName.placeholder = 'Template Name';
    const tType = el('input', 'factory-input');
    tType.placeholder = 'brainType (e.g. domain / custom)';
    tType.value = 'domain';
    const tCaps = el('input', 'factory-input');
    tCaps.placeholder = 'Capabilities CSV (e.g. code.review, security.audit)';
    tCaps.value = 'code.review, documentation.write';
    tGrid.append(tId, tName, tType, tCaps);
    const saveTplBtn = el('button', 'pri', 'Save Custom Template');
    saveTplBtn.type = 'button';
    saveTplBtn.onclick = () => {
      const res = Forge.brain.factory.saveTemplate({
        templateId: tId.value.trim(),
        name: tName.value.trim() || tId.value.trim(),
        brainType: tType.value.trim() || 'custom',
        defaultCapabilities: parseCsv(tCaps.value),
      });
      setNotice(res.ok ? 'ok' : 'err', res.ok ? `Saved template "${res.template.templateId}".` : res.error);
      render();
    };
    tplCard.append(tGrid, saveTplBtn);
    container.append(tplCard);

    // Open-ended metadata registration (Languages, Frameworks, Domains, Skills, Brain Types, Capabilities)
    const metaCard = el('div', 'brain-card');
    metaCard.append(el('h3', '', 'Open Taxonomy & Extensible Metadata (No Closed Lists)'));
    const metaRow = el('div', 'brain-actions');
    const kindSel = el('select', '');
    ['languages', 'frameworks', 'domains', 'skills', 'brainType', 'capability'].forEach(k => {
      const o = el('option', '', k);
      o.value = k;
      kindSel.append(o);
    });
    const metaId = el('input', 'factory-input');
    metaId.placeholder = 'New identifier (e.g. zig, solidjs, quantum-sim)';
    const addMetaBtn = el('button', '', 'Register Open Metadata');
    addMetaBtn.type = 'button';
    addMetaBtn.onclick = () => {
      const k = kindSel.value;
      const val = metaId.value.trim();
      try {
        if (k === 'brainType') Forge.brain.contract.registerBrainType(val, { label: val });
        else if (k === 'capability') Forge.brain.capabilities.registerCapability({ id: val, label: val, requiredPermissions: ['file.read'], requiredTools: [] });
        else Forge.brain.capabilities.registerMetadata(k, val);
        setNotice('ok', `Registered open metadata [${k}]: "${val}" (zero permissions granted by label).`);
      } catch (err) {
        setNotice('err', err && err.message ? err.message : String(err));
      }
      render();
    };
    metaRow.append(kindSel, metaId, addMetaBtn);
    metaCard.append(metaRow);
    const metaAll = Forge.brain.capabilities.listMetadata();
    metaCard.append(el('div', 'small', `Registered custom metadata -> Languages: ${metaAll.languages.length} | Frameworks: ${metaAll.frameworks.length} | Domains: ${metaAll.domains.length} | Skills: ${metaAll.skills.length}`));
    container.append(metaCard);
  }

  function render() {
    if (isRendering) return;
    const host = getHost();
    if (!host) return;
    isRendering = true;
    try {
      host.textContent = '';
      const status = Forge.brain.factory.getFactoryStatus();

      const topbar = el('div', 'brain-topbar');
      const sum = el('div', 'brain-summary');
      sum.append(
        el('b', '', `Dynamic Brain Factory (${status.totalRegisteredBrains} registered, ${status.factoryCreatedBrains} factory-created)`),
        el('span', 'small', `Templates: ${status.templatesCount} · Pending Previews: ${status.pendingPreviewsCount} · Local Models Connected: ${status.localModelsConnected.join(', ') || 'None (Manual/Template Mode Ready)'}`)
      );
      const subNav = el('div', 'brain-actions');
      const mkTab = (id, label) => {
        const b = el('button', activeSubTab === id ? 'pri' : '', label);
        b.type = 'button';
        b.setAttribute('data-factory-subtab', id);
        b.onclick = () => { activeSubTab = id; render(); };
        return b;
      };
      subNav.append(
        mkTab('create', 'Create Brain'),
        mkTab('manage', 'Manage & Versions'),
        mkTab('templates', 'Templates & Taxonomy')
      );
      topbar.append(sum, subNav);
      host.append(topbar);

      if (uiNotice) {
        host.append(el('div', 'brain-notice kind-' + uiNotice.kind, uiNotice.message));
      }

      if (activeSubTab === 'create') renderCreateSubTab(host);
      else if (activeSubTab === 'manage') renderManageSubTab(host);
      else renderTemplatesSubTab(host);
    } finally {
      isRendering = false;
    }
  }

  function onActivate() {
    mounted = true;
    ensureBrainsReady();
    render();
  }

  Forge.events.on('tab:changed', data => {
    if (data && data.tab === 'factory') onActivate();
  });
  for (const evt of ['brain:factory-registered', 'brain:version-pinned', 'brain:version-rolled-back', 'brain:template-saved']) {
    Forge.events.on(evt, () => {
      if (mounted && !(Forge.state && Forge.state.ui && Forge.state.ui.activeTab && Forge.state.ui.activeTab !== 'factory')) render();
    });
  }

  Forge.brain.factoryUi = {
    mount: onActivate,
    onActivate,
    render,
    setSubTab: tab => { activeSubTab = tab; render(); },
    setPrompt: text => { draftForm.prompt = String(text || ''); render(); },
    generateDraft: handleGenerateDraft,
    getStateSnapshot: () => ({
      mounted,
      activeSubTab,
      hasActivePreview: Boolean(activePreview),
      activePreviewId: activePreview ? activePreview.previewId : null,
      selectedManageBrainId,
      notice: uiNotice,
    }),
  };

  Forge.modules.register('brain/factory-ui', {
    layer: 'brain',
    responsibility: 'Safe-DOM Dynamic Brain Factory UI for creation, security/compatibility review, versioning, rollback, templates, and JSON import/export',
    exports: ['Forge.brain.factoryUi'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
