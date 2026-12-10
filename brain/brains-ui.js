// brain/brains-ui.js
// Phase 4 Integrated Brains UI Panel (#t-brains).
// Safe DOM rendering (textContent only, zero dynamic innerHTML), real registry/lifecycle/model actions,
// explicit user confirmation for permission grants/revocations, disable/enable, and applying proposed edits.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain || !Forge.brain.manager) {
    throw new Error('Forge.brain.manager must be loaded before brain/brains-ui.js');
  }

  let mounted = false;
  let selectedBrainId = null;
  let lastLocalProbe = null;
  let lastDiagnosticResult = null;
  let lastWorkflowProposal = null;
  // D2: the last thing the accept button and the write button said, kept here so a redraw (files:changed re-renders this panel)
  // does not wipe the sentence a person is reading.
  let lastHandoffOutcome = null;
  // The gate line is stored for the same reason: a redraw must not erase the result the gate produced.
  let lastGateLine = null;
  // The fix run's lines too: the card is redrawn on every state change, and a run that wrote a fix must not vanish with it.
  let lastFix = null;
  // The fix loop's write can be held for the person's permission, and that prompt has to be ON THIS CARD: a line that says
  // "press Allow in this panel" while the control sits on another tab is the defect this host replaces. One node for the life
  // of the page, moved into whichever card is live, so a redraw does not take the Allow button away mid-hold.
  let fixPendingHost = null;
  let lastSiteWrite = null;
  let uiNotice = null;
  let isRendering = false;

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

  function getHostContainer() {
    const rootEl = root.document.querySelector('#brains-root');
    if (rootEl) return rootEl;
    return root.document.querySelector('#t-brains');
  }

  function ensureReferenceBrainsLoaded() {
    if (Forge.brain.reference && typeof Forge.brain.reference.registerAll === 'function') {
      Forge.brain.reference.registerAll();
    }
  }

  function getSelectedDefinition(brains) {
    if (!brains.length) {
      selectedBrainId = null;
      return null;
    }
    const found = brains.find(b => b.brainId === selectedBrainId);
    if (found) return found;
    selectedBrainId = brains[0].brainId;
    return brains[0];
  }

  async function probeAllLocalModels() {
    const discovered = Forge.models.discoverLocalEndpoints ? Forge.models.discoverLocalEndpoints() : [];
    const targets = discovered.length ? discovered : [{ providerId: 'ollama' }, { providerId: 'lmstudio' }, { providerId: 'openai-local' }];
    const results = [];
    for (const ep of targets) {
      const pid = ep.providerId || ep.kind;
      const base = ep.baseUrl || ep.url || '';
      try {
        const res = await Forge.models.checkHealth(pid, base ? { baseUrl: base } : {});
        results.push({ providerId: pid, url: base, available: Boolean(res.available), models: res.models || [], error: res.error || null });
      } catch (err) {
        results.push({ providerId: pid, url: base, available: false, models: [], error: safeRedact(err && err.message ? err.message : err) });
      }
    }
    lastLocalProbe = { checkedAt: Date.now(), results };
    const connectedCount = results.filter(r => r.available).length;
    setNotice(
      connectedCount > 0 ? 'ok' : 'warn',
      connectedCount > 0
        ? `Connected local model endpoints: ${connectedCount}/${results.length}.`
        : 'No local model daemon responded (Ollama/LM Studio offline or unreachable). Static inspection remains available.'
    );
    render();
  }

  async function pingSelectedBrainModel(def) {
    const prefs = def.modelRequirements?.preferredProviders || ['ollama', 'lmstudio', 'openai-local'];
    let lastRes = null;
    for (const pid of prefs) {
      const res = await Forge.models.testConnection(pid);
      lastRes = res;
      if (res.ok) {
        setNotice('ok', `Local model ping succeeded via ${pid} (${res.modelId}).`);
        render();
        return res;
      }
    }
    setNotice('warn', `Local model ping failed for "${def.brainId}": ${(lastRes && lastRes.error) || 'No local endpoint active.'}`);
    render();
    return lastRes;
  }

  function confirmAction(message) {
    if (typeof root.confirm !== 'function') return false;
    return Boolean(root.confirm(message));
  }

  async function runSelfDiagnostic(brainId) {
    try {
      const health = await Forge.brain.manager.healthCheck(brainId);
      const cap = Forge.brain.capabilities.inspectBrainCapabilities(brainId);
      const mem = Forge.brain.memory.getUsage(brainId);
      const perms = Forge.brain.permissions.getProfileSnapshot(brainId);
      lastDiagnosticResult = {
        brainId,
        at: Date.now(),
        ok: health.state !== 'failed' && health.state !== 'disabled',
        state: health.state,
        healthStatus: health.healthStatus,
        runtimeAvailable: health.runtimeAvailable,
        modelAvailable: health.modelAvailable,
        declaredCaps: cap.declared.length,
        verifiedCaps: cap.verified.length,
        availableCaps: cap.available.length,
        memoryBytes: mem.bytes,
        grantedPerms: perms.granted.length,
        requestedPerms: perms.requested.length,
      };
      setNotice(
        lastDiagnosticResult.ok ? 'ok' : 'warn',
        `Diagnostic for "${brainId}": state=${health.state}, health=${health.healthStatus}, availableCapabilities=${cap.available.length}/${cap.declared.length}.`
      );
    } catch (err) {
      setNotice('err', `Diagnostic error for "${brainId}": ${err && err.message ? err.message : err}`);
    }
    render();
  }

  async function runDemoWorkflow(targetFileInput) {
    if (!Forge.brain.workflow) {
      setNotice('err', 'Workflow module is not loaded.');
      render();
      return;
    }
    try {
      let filePath = String(targetFileInput || '').trim();
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      if (!filePath) {
        filePath = Object.keys(fm).find(k => /\.(html|js|css)$/i.test(k)) || 'src/widget.js';
      }
      // If file does not exist yet in empty workspace, ask user before seeding a tiny safe demo fixture or inspect existing file
      if (!(filePath in fm)) {
        const allowSeed = confirmAction(`Workspace has no "${filePath}". Create a temporary sample frontend file "${filePath}" to run the bounded review demo?`);
        if (!allowSeed) {
          setNotice('warn', 'Bounded review demo cancelled (no target file in workspace).');
          render();
          return;
        }
        const sample = [
          '// Sample frontend widget for Phase 4 bounded multi-brain audit',
          'export function renderGreeting(el, rawName) {',
          '  el.innerHTML = "Hello " + rawName;',
          '}',
        ].join('\n');
        const nextFiles = Object.assign({}, fm, { [filePath]: sample });
        Forge.v6write('brain', 'replaceFiles', nextFiles, 'phase4-demo-seed');
      }

      // Grant ONLY bounded read/memory/write-scoped permissions requested if user confirms
      const neededBrains = ['core.architect', 'spec.frontend', 'spec.security', 'spec.qa'];
      const anyMissing = neededBrains.some(id => Forge.brain.permissions.getGrantedPermissions(id).length === 0);
      if (anyMissing) {
        const okGrant = confirmAction('Reference brains currently have zero granted permissions (default-deny). Grant their declared scoped permissions for this bounded workflow?');
        if (!okGrant) {
          setNotice('warn', 'Workflow aborted: user declined granting scoped permissions.');
          render();
          return;
        }
        for (const id of neededBrains) {
          const snap = Forge.brain.permissions.getProfileSnapshot(id);
          Forge.brain.permissions.grantPermissions(id, snap.requested, { actor: 'user-ui' });
        }
      }

      lastWorkflowProposal = await Forge.brain.workflow.runBoundedReviewWorkflow({
        filePath,
        problemStatement: `Audit ${filePath} for DOM/XSS hygiene without auto-applying edits.`,
        useLocalModel: Boolean(lastLocalProbe && lastLocalProbe.results.some(r => r.available)),
      });
      setNotice('ok', `Bounded review proposal ${lastWorkflowProposal.proposalId} ready for user review (${lastWorkflowProposal.frontend.proposedEdits.length} proposed edit(s)).`);
    } catch (err) {
      setNotice('err', `Workflow failed: ${err && err.message ? err.message : err}`);
    }
    render();
  }

  function renderBrainListItem(view, isSelected) {
    const def = view.definition;
    const status = Forge.brain.manager.getStatus(def.brainId);
    const btn = el('button', 'brain-item' + (isSelected ? ' on' : ''));
    btn.type = 'button';
    btn.setAttribute('data-brain-id', def.brainId);

    const top = el('div', 'brain-item-top');
    const title = el('b', 'brain-item-name', def.displayName);
    const stateBadge = el('span', 'brain-badge state-' + status.state, status.state);
    top.append(title, stateBadge);

    const sub = el('div', 'brain-item-sub', `${def.brainId} · ${def.brainType} / ${def.category}`);

    const tags = el('div', 'brain-item-tags');
    const modelText = status.modelAvailable ? 'Model Ready' : 'Model Offline';
    tags.append(el('span', 'brain-chip ' + (status.modelAvailable ? 'ok' : 'muted'), modelText));
    for (const lang of (def.supportedLanguages || []).slice(0, 3)) {
      tags.append(el('span', 'brain-chip', lang));
    }

    btn.append(top, sub, tags);
    btn.onclick = () => {
      selectedBrainId = def.brainId;
      render();
    };
    return btn;
  }

  function renderBrainDetails(view) {
    const def = view.definition;
    const status = Forge.brain.manager.getStatus(def.brainId);
    const capReport = Forge.brain.capabilities.inspectBrainCapabilities(def.brainId, def.version);
    const memUsage = Forge.brain.memory.getUsage(def.brainId);
    const permSnap = Forge.brain.permissions.getProfileSnapshot(def.brainId);
    const tasks = Forge.brain.manager.getTasks({ brainId: def.brainId }).slice(-8).reverse();
    const audits = Forge.brain.audit.getLog({ brainId: def.brainId }).slice(-12).reverse();

    const wrap = el('div', 'brain-detail-wrap');

    // Header & Identity
    const headCard = el('div', 'brain-card');
    const headRow = el('div', 'brain-card-hd');
    headRow.append(
      el('h3', '', `${def.displayName} (${def.brainId})`),
      el('span', 'brain-badge state-' + status.state, `${status.state} · ${status.healthStatus}`)
    );
    headCard.append(
      headRow,
      el('p', 'small', def.description),
      el('div', 'brain-meta-grid',
        `Type: ${def.brainType} | Category: ${def.category} | Version: ${def.version} | Languages: ${def.supportedLanguages.join(', ')} | Domains: ${def.domains.join(', ')}`
      ),
      el('div', 'small', `Isolation Boundary: ${status.isolationBoundary.level} (${status.isolationBoundary.osIsolated ? 'OS-isolated' : 'in-process soft-sandbox'}) — ${status.isolationBoundary.description}`)
    );
    if (status.lastError) {
      headCard.append(el('div', 'brain-err-box', `Last Error [${status.lastError.code}]: ${safeRedact(status.lastError.message)}`));
    }

    // Safe Lifecycle Controls
    const actionsRow = el('div', 'brain-actions');
    const makeBtn = (label, cls, handler) => {
      const b = el('button', cls || '', label);
      b.type = 'button';
      b.onclick = async () => {
        try {
          await handler();
        } catch (err) {
          setNotice('err', `${label} failed for "${def.brainId}": ${err && err.message ? err.message : err}`);
        }
        render();
      };
      return b;
    };

    actionsRow.append(
      makeBtn('Initialize', '', async () => {
        await Forge.brain.manager.initialize(def.brainId, { skipModelProbe: false });
        setNotice('ok', `Initialized "${def.brainId}".`);
      }),
      makeBtn('Activate (Require Model)', 'pri', async () => {
        const res = await Forge.brain.manager.activate(def.brainId, { allowDegraded: false });
        setNotice(res.ok ? 'ok' : 'warn', res.ok ? `Activated "${def.brainId}" -> READY.` : (res.error ? res.error.message : 'Activation degraded.'));
      }),
      makeBtn('Activate (Static/Offline)', '', async () => {
        const res = await Forge.brain.manager.activate(def.brainId, { skipModelProbe: true, allowDegraded: true });
        setNotice('warn', `Activated "${def.brainId}" in static/degraded state: ${res.status.state}.`);
      }),
      makeBtn(status.state === 'paused' ? 'Resume' : 'Pause', '', async () => {
        if (status.state === 'paused') {
          const st = await Forge.brain.manager.resume(def.brainId);
          setNotice('ok', `Resumed "${def.brainId}" -> ${st.state}.`);
        } else {
          const st = Forge.brain.manager.pause(def.brainId, 'paused-via-ui');
          setNotice('warn', `Paused "${def.brainId}" -> ${st.state}.`);
        }
      }),
      makeBtn('Health Check', '', async () => {
        const h = await Forge.brain.manager.healthCheck(def.brainId);
        setNotice(h.healthStatus === 'healthy' ? 'ok' : 'warn', `Health for "${def.brainId}": ${h.healthStatus} (runtime=${h.runtimeAvailable}, model=${h.modelAvailable}, tools=${h.toolsAvailable}).`);
      }),
      makeBtn('Run Self-Diagnostic', '', () => runSelfDiagnostic(def.brainId)),
      makeBtn(view.disabled ? 'Enable Brain' : 'Disable Brain', '', () => {
        if (view.disabled) {
          if (!confirmAction(`Enable brain "${def.brainId}"?`)) return;
          Forge.brain.registry.enableDefinition(def.brainId);
          setNotice('ok', `Enabled "${def.brainId}".`);
        } else {
          if (!confirmAction(`Disable brain "${def.brainId}"? It will no longer accept tasks until re-enabled.`)) return;
          Forge.brain.manager.disable(def.brainId, 'disabled-by-user');
          setNotice('warn', `Disabled "${def.brainId}".`);
        }
      })
    );
    headCard.append(actionsRow);
    wrap.append(headCard);

    // Capabilities Card (Declared vs Verified vs Available)
    const capCard = el('div', 'brain-card');
    capCard.append(el('h4', '', 'Capabilities (Declared / Verified / Available)'));
    const capTable = el('div', 'brain-cap-list');
    for (const d of capReport.details) {
      const row = el('div', 'brain-cap-row');
      const name = el('code', '', d.capabilityId);
      const tier = d.available ? 'AVAILABLE' : d.verified ? 'VERIFIED ONLY' : 'DECLARED ONLY';
      const tierBadge = el('span', 'brain-chip ' + (d.available ? 'ok' : d.verified ? 'warn' : 'muted'), tier);
      const reason = d.unavailableReasons.length
        ? el('span', 'small', 'Reasons: ' + d.unavailableReasons.join('; '))
        : el('span', 'small', 'All prerequisites satisfied.');
      row.append(name, tierBadge, reason);
      capTable.append(row);
    }
    capCard.append(capTable);
    wrap.append(capCard);

    // Linked Model & Memory Grid
    const midGrid = el('div', 'brain-two-col');

    const modelCard = el('div', 'brain-card');
    modelCard.append(
      el('h4', '', 'Linked Model Policy'),
      el('div', 'small', `Preferred Local Providers: ${(def.modelRequirements.preferredProviders || []).join(', ')}`),
      el('div', 'small', `Cloud Allowed: ${def.modelRequirements.allowCloud ? 'Yes' : 'No (Local-Only)'} | Fallback: ${def.modelRequirements.fallbackPolicy}`),
      el('div', 'small', `Current Model Status: ${status.modelAvailable ? 'Available' : 'Offline / Unverified'}`)
    );
    const pingBtn = el('button', '', 'Ping Selected Local Model');
    pingBtn.type = 'button';
    pingBtn.onclick = () => pingSelectedBrainModel(def);
    modelCard.append(pingBtn);

    const memCard = el('div', 'brain-card');
    memCard.append(
      el('h4', '', 'Isolated Memory Usage (5 Scopes)'),
      el('div', 'small', `Total: ${memUsage.totalEntries} entries (${memUsage.bytes} / ${memUsage.maxBytes} bytes) · Cross-Brain Sharing: ${def.memoryProfile.allowCrossBrainSharing ? 'Opt-In' : 'Blocked'}`)
    );
    const scopeList = el('div', 'brain-scope-grid');
    for (const scopeName of Forge.brain.memory.SCOPES) {
      scopeList.append(el('span', 'brain-chip', `${scopeName}: ${memUsage.countsByScope[scopeName] || 0}`));
    }
    memCard.append(scopeList);
    midGrid.append(modelCard, memCard);
    wrap.append(midGrid);

    // Permissions Profile (Default-Deny)
    const permCard = el('div', 'brain-card');
    permCard.append(
      el('h4', '', 'Permissions Profile (Default-Deny)'),
      el('div', 'small', `Requested: ${permSnap.requested.join(', ') || '(none)'}`),
      el('div', 'small', `Granted: ${permSnap.granted.join(', ') || '(none — default-deny active)'}`),
      el('div', 'small', `Path Scopes: ${permSnap.pathScopes.join(', ') || '(read-only or unscoped)'}`)
    );
    const permActions = el('div', 'brain-actions');
    const grantBtn = el('button', '', 'Grant Requested Permissions (Confirm)');
    grantBtn.type = 'button';
    grantBtn.onclick = () => {
      if (!confirmAction(`Grant declared permissions [${permSnap.requested.join(', ')}] to "${def.brainId}"?`)) return;
      const res = Forge.brain.permissions.grantPermissions(def.brainId, permSnap.requested, { actor: 'user-ui' });
      setNotice(res.ok ? 'ok' : 'warn', `Permissions updated for "${def.brainId}": ${res.granted.length} granted.`);
      render();
    };
    const revokeBtn = el('button', '', 'Revoke All Permissions');
    revokeBtn.type = 'button';
    revokeBtn.onclick = () => {
      if (!confirmAction(`Revoke all granted permissions from "${def.brainId}"?`)) return;
      Forge.brain.permissions.revokeAll(def.brainId, { actor: 'user-ui' });
      setNotice('warn', `All permissions revoked for "${def.brainId}".`);
      render();
    };
    permActions.append(grantBtn, revokeBtn);
    permCard.append(permActions);
    wrap.append(permCard);

    // Tasks & Audit Logs
    const logsCard = el('div', 'brain-card');
    logsCard.append(el('h4', '', `Tasks (${status.activeTasks} active, ${status.queuedTasks} queued) & Redacted Audit Log`));
    if (!tasks.length) {
      logsCard.append(el('div', 'small', 'No tasks executed yet for this brain.'));
    } else {
      for (const t of tasks) {
        logsCard.append(el('div', 'brain-log-row', `[${t.status}] ${t.taskId} (${t.taskType})${t.waitReason ? ' — ' + t.waitReason : ''}${t.error ? ' — ' + safeRedact(t.error) : ''}`));
      }
    }
    if (audits.length) {
      const audHdr = el('div', 'small', 'Recent Permission Audit Entries:');
      logsCard.append(audHdr);
      for (const a of audits) {
        logsCard.append(el('div', 'brain-log-row', `${a.decision.toUpperCase()} · ${a.action} · ${a.permission} · ${safeRedact(a.reason)}`));
      }
    }
    wrap.append(logsCard);

    return wrap;
  }

  function renderWorkflowPanel() {
    const card = el('div', 'brain-card brain-workflow-card');
    card.append(el('h4', '', 'Bounded Multi-Brain Review Demo (Architect -> Frontend -> Security -> QA)'));
    const controls = el('div', 'brain-actions');
    const pathInp = el('input', 'brain-path-input');
    pathInp.type = 'text';
    pathInp.placeholder = 'Target file path (e.g. src/widget.js)';
    const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
    const firstFile = Object.keys(fm).find(k => /\.(html|js|css)$/i.test(k)) || 'src/widget.js';
    pathInp.value = firstFile;

    const runBtn = el('button', 'pri', 'Run Bounded Review Demo');
    runBtn.type = 'button';
    runBtn.onclick = () => runDemoWorkflow(pathInp.value);
    controls.append(pathInp, runBtn);
    card.append(controls);

    // D2: the file half. A description is written into the page's own file map (the map the editor and the handoff both read),
    // so the envelope has something real to hash and the quality gate later checks the same bytes. The builder is pure and lives
    // in packages/planning/site-scaffold.js; this only puts its files where the rest of the app already looks.
    const planning = root.ForgeV6Planning;
    if (planning && typeof planning.scaffoldSite === 'function' && Forge.state && typeof Forge.state.setFiles === 'function') {
      const siteRow = el('div', 'brain-actions');
      const descInp = el('input', 'brain-path-input');
      descInp.type = 'text';
      descInp.placeholder = 'Describe the website (e.g. a bakery site with a menu and hours)';
      const writeBtn = el('button', 'pri', 'Write the website files');
      writeBtn.type = 'button';
      const wroteLine = el('div', 'small', '');
      wroteLine.setAttribute('data-site-write', lastSiteWrite ? lastSiteWrite.state : 'none');
      if (lastSiteWrite) wroteLine.textContent = lastSiteWrite.text;
      wroteLine.style.color = '#e6edf3';
      wroteLine.style.fontWeight = '600';
      wroteLine.style.marginTop = '6px';
      writeBtn.onclick = () => {
        const said = String(descInp.value || '').trim();
        if (!said) {
          lastSiteWrite = { state: 'stopped', text: 'Nothing was written: type a description first, because a page with no description has nothing to say.' };
          wroteLine.setAttribute('data-site-write', lastSiteWrite.state);
          wroteLine.textContent = lastSiteWrite.text;
          return;
        }
        const made = planning.scaffoldSite(said);
        // replaceFiles, not setFiles: V5's own replace is the write that keeps the map the editor, the preview and save() use
        // in step with Forge.state.files. setFiles moved the mirror and left V5's map stale, so the next save() dropped the site.
        Forge.v6write('brain', 'replaceFiles', Object.assign({}, made.files), 'site scaffold');
        pathInp.value = made.entry;
        lastSiteWrite = { state: 'wrote', text: 'Wrote ' + made.names.length + ' files: ' + made.names.join(', ') + '. They are the files a handoff will hash.' };
        wroteLine.setAttribute('data-site-write', lastSiteWrite.state);
        wroteLine.textContent = lastSiteWrite.text;
      };
      // D2, the piece that makes the number mean something: the MODEL writes the app. The scaffold above writes the same shell
      // for any description, so a green gate on it says nothing about a model's output. Here the description goes to the model
      // port, the answer is read as files or refused with its reason, and what it wrote is applied through the same write path
      // the rest of the page uses. The line names the model, so the moment a real model is in the seat the sentence says so.
      const modelBtn = el('button', '', 'Write the site with the model');
      modelBtn.type = 'button';
      const paintSite = (state, text) => {
        lastSiteWrite = { state, text };
        const live = document.querySelector('[data-site-write]');
        if (live) { live.setAttribute('data-site-write', state); live.textContent = text; }
      };
      modelBtn.onclick = async () => {
        const said = String(descInp.value || '').trim();
        if (!said) { paintSite('stopped', 'Nothing was written: type a description first, because a page with no description has nothing to say.'); return; }
        if (!Forge || typeof Forge.modelInvoke !== 'function') { paintSite('stopped', 'Nothing was written: this page has no model port.'); return; }
        if (!planning || typeof planning.parseSiteAnswer !== 'function' || typeof planning.buildSitePrompt !== 'function') {
          paintSite('stopped', 'Nothing was written: the model-write module is not loaded.');
          return;
        }
        modelBtn.disabled = true;
        paintSite('asking', 'Asking the model for the files...');
        try {
          const answer = await Forge.modelInvoke({ intent: planning.buildSitePrompt(said), timeoutMs: 300000 });
          const got = planning.parseSiteAnswer(answer, { parseFiles: root.parseFiles });
          if (!got.ok) { paintSite('stopped', 'Nothing was written: ' + got.why + '.'); return; }
          Forge.v6write('brain', 'replaceFiles', Object.assign({}, got.files), 'model write');
          pathInp.value = got.files['index.html'] ? 'index.html' : pathInp.value;
          paintSite('wrote', got.model + ' wrote ' + got.names.length + ' file' + (got.names.length === 1 ? '' : 's') + ': ' + got.names.join(', ') + '.');
        } catch (e) {
          paintSite('stopped', 'Nothing was written: the model call failed (' + String((e && e.message) || e) + ').');
        } finally {
          modelBtn.disabled = false;
        }
      };
      siteRow.append(descInp, writeBtn, modelBtn);
      card.append(siteRow, wroteLine);
    }

    // D2: the accept action. Producing an envelope and accepting it used to stop at the broker decision, so nothing ran; this
    // button starts the accepted work (Forge.handoff.start) and says what came back in one sentence, including the model's own
    // refusal when nothing is running to answer it. The sentence comes from core/forge-handoff.js so it is tested without a page.
    if (Forge.handoff && typeof Forge.handoff.start === 'function' && typeof Forge.handoff.outcomeLine === 'function'
      && Forge.brainsPorts && typeof Forge.brainsPorts.list === 'function' && selectedBrainId) {
      const ports = Forge.brainsPorts.list() || [];
      const targets = ports.filter(p => p.id !== selectedBrainId);
      if (targets.length) {
        const row = el('div', 'brain-actions');
        const targetSel = el('select', 'brain-path-input');
        for (const p of targets) {
          const opt = el('option', '', p.id + (p.version ? '@' + p.version : ''));
          opt.value = p.id;
          targetSel.append(opt);
        }
        const startBtn = el('button', 'pri', 'Accept and run a handoff');
        startBtn.type = 'button';
        const out = el('div', 'small', '');
        out.setAttribute('data-handoff-outcome', lastHandoffOutcome ? lastHandoffOutcome.state : 'none');
        if (lastHandoffOutcome) out.textContent = lastHandoffOutcome.text;
        // The one sentence a person must be able to read after pressing the button: the same weight and colour as the line
        // above it, because a dim grey sentence on a dark card is the same as no sentence.
        out.style.color = '#e6edf3';
        out.style.fontWeight = '600';
        out.style.marginTop = '6px';
        let paint = () => {};
        // D2: the fix loop, bound to the gate. A failing gate is the only thing that can put a fix on offer; the loop's own
        // check IS the gate, so "fixed" means the page loads and reports no errors; and a run that ends still failing says the
        // problem stands. The limit is in the question, before anything is spent. Nothing here starts on its own.
        const fixBtn = el('button', '', '');
        fixBtn.type = 'button';
        fixBtn.style.display = 'none';
        const fixOut = el('div', 'small', '');
        fixOut.setAttribute('data-fix-lines', lastFix ? lastFix.state : 'none');
        fixOut.style.color = '#e6edf3';
        fixOut.style.fontWeight = '600';
        fixOut.style.marginTop = '4px';
        fixOut.style.whiteSpace = 'pre-wrap';
        if (lastFix && lastFix.lines && lastFix.lines.length) fixOut.textContent = lastFix.lines.join('\n');
        const gateOut = el('div', 'small', '');
        gateOut.setAttribute('data-gate-line', lastGateLine ? 'shown' : 'none');
        if (lastGateLine) gateOut.textContent = lastGateLine;
        gateOut.style.color = '#e6edf3';
        gateOut.style.fontWeight = '600';
        gateOut.style.marginTop = '4px';
        let paintGate = () => {};
        startBtn.onclick = async () => {
          startBtn.disabled = true;
          out.setAttribute('data-handoff-outcome', 'starting');
          out.textContent = 'Accepting and running...';
          try {
            await runAccept();
          } catch (e) {
            // A throw in the middle must not leave a disabled button and no words: the sentence says what broke.
            paint('stopped', 'The handoff did not start: ' + String((e && e.message) || e) + '.');
          } finally {
            startBtn.disabled = false;
          }
        };
        paintGate = (state, text) => {
          lastGateLine = text;
          const live = document.querySelector('[data-gate-line]');
          if (live) {
            live.setAttribute('data-gate-line', state);
            live.textContent = text;
          }
        };
        const runAccept = async () => {
          const senderPort = Forge.brainsPorts.get(selectedBrainId);
          const targetPort = Forge.brainsPorts.get(targetSel.value);
          const made = Forge.handoff.produce({
            from: { role: 'brain', brainId: selectedBrainId, version: senderPort && senderPort.version },
            to: { role: 'brain', brainId: targetSel.value, version: targetPort && targetPort.version },
            intent: 'review ' + pathInp.value,
            refs: [pathInp.value],
            scopes: [pathInp.value],
            requestedAction: 'code.review',
          });
          // The run changes state, and a state change redraws this card, so the sentence is written to the stored outcome
          // first and then onto whichever node is live now. Writing only to the node captured here loses it on a redraw.
          paint = (state, text) => {
            lastHandoffOutcome = { state, text };
            const live = document.querySelector('[data-handoff-outcome]');
            if (live) {
              live.setAttribute('data-handoff-outcome', state);
              live.textContent = text;
            }
          };
          const say = (result) => {
            paint(result.ok ? 'ran' : 'stopped', Forge.handoff.outcomeLine(result, 'en'));
          };
          if (!made.ok) {
            say(made);
            return;
          }
          // The guard denies brain.communicate until the host grants it, and it refuses a brain granting itself. Accepting
          // a handoff is the person's decision, so the grant is asked for here in words and only for this permission.
          const guard = Forge.brain && Forge.brain.permissions;
          const held = guard && typeof guard.getGrantedPermissions === 'function'
            ? guard.getGrantedPermissions(Forge.handoff.deciderBrainId) : [];
          if (held.indexOf(Forge.handoff.permission) < 0) {
            const ask = typeof window.confirm === 'function' ? window.confirm(
              'Run this handoff? Forge will be allowed to hand work between brains (' + Forge.handoff.permission + ').'
            ) : false;
            if (!ask) {
              paint('stopped', 'The handoff did not run: you did not allow ' + Forge.handoff.permission + '.');
              return;
            }
            const granted = Forge.handoff.grant();
            if (!granted || granted.ok !== true) {
              paint('stopped', 'The handoff did not run: the permission could not be granted ('
                + String((granted && (granted.error || granted.reason)) || 'no reason given') + ').');
              return;
            }
          }
          const started = await Forge.handoff.start(made.envelope);
          say(started);
          // The gate runs after the execution and its result is shown, whatever it found. It is not allowed to be silent: a
          // run with no gate line would read as a run that passed one.
          if (started && started.ok === true) {
            const S = (Forge.toolStrings && typeof Forge.toolStrings.t === 'function') ? Forge.toolStrings
              : (root.ForgeToolStrings && typeof root.ForgeToolStrings.t === 'function' ? root.ForgeToolStrings : null);
            const lang = S && typeof S.readLang === 'function' && S.readLang() === 'ar' ? 'ar' : 'en';
            const say2 = (key, params) => (S ? S.t(lang, key, params) : key);
            // The map as it is NOW: the loop writes into it, so a check that read a snapshot taken before the write would pass
            // or fail on files the person no longer has.
            const filesNow = () => Object.assign({}, (Forge.state && Forge.state.files) || {});
            const files = filesNow();
            const QG = root.ForgeQualityGate;
            let gated = null;
            try {
              gated = await QG.pageProbe(files, { lang, load: () => QG.loadPageInFrame(files) });
              paintGate('shown', String((gated && gated.line) || ''));
            } catch (e) {
              paintGate('shown', 'Gate: the check could not run (' + String((e && e.message) || e) + '), so nothing here says the site works.');
            }
            // A gate that failed is the one thing that offers a fix. A gate that passed, or one that could not measure
            // anything, offers nothing: there is either nothing to fix or no measurement to fix against.
            if (gated && gated.state === 'fail') offerFix(gated);

            /** The pieces the loop needs, named. A missing piece means no offer, and the card says which one. */
            function fixMissingPieces() {
              const FL = root.ForgeFixLoop;
              const missing = [];
              if (!FL || typeof FL.createPageFixLoop !== 'function') missing.push('the fix loop module');
              if (!Forge || typeof Forge.modelInvoke !== 'function') missing.push('the model port');
              if (typeof root.parseFiles !== 'function') missing.push('the file-block reader');
              if (!QG || typeof QG.pageProbe !== 'function' || typeof QG.gateCheckResult !== 'function') missing.push('the page probe');
              if (!(Forge.state && Forge.state.files && typeof Forge.state.files === 'object')) missing.push('the project map');
              if (!Forge.toolRuntime || !Forge.toolRuntime.installed) missing.push('the guarded tool runtime');
              return missing;
            }

            function offerFix(failedGate) {
              const FL = root.ForgeFixLoop;
              const missing = fixMissingPieces();
              if (missing.length) {
                lastFix = { state: 'unavailable', lines: [say2('fixloop.unavailable', { why: missing.join(', ') })] };
                const live = document.querySelector('[data-fix-lines]');
                if (live) { live.setAttribute('data-fix-lines', lastFix.state); live.textContent = lastFix.lines.join('\n'); }
                return;
              }
              // One loop per card: the check is the gate, the proposal comes from the model port, the write goes through the
              // guarded runtime, and one snapshot is taken before the first write of a run.
              const loop = FL.createPageFixLoop({
                check: async () => {
                  const now = filesNow();
                  const probe = await QG.pageProbe(now, { lang, load: () => QG.loadPageInFrame(now) });
                  return QG.gateCheckResult(probe);
                },
                propose: FL.createProposer({ modelInvoke: Forge.modelInvoke, parseFiles: root.parseFiles, files: filesNow }),
                apply: FL.createFixApplier({ runtime: Forge.toolRuntime, toolId: 'project.write' }),
                snapshot: () => {
                  if (!Forge.state.snaps || typeof Forge.state.snaps.push !== 'function') throw new Error('no undo stack');
                  Forge.state.snaps.push(JSON.parse(JSON.stringify(filesNow())));
                },
                lang,
                attemptMs: FL.FIX_ATTEMPT_MS,
                totalMs: FL.FIX_TOTAL_MS,
              });
              // The gate has already failed: the loop's own offer is the same question the gate just earned, with the limit in it.
              // It is handed the gate's CHECK RESULT, not the probe, so the failure keeps the gate's own words and its failures.
              loop.afterCheck(QG.gateCheckResult(failedGate));
              const question = loop.offer();
              const paintFix = (state, lines) => {
                lastFix = { state, lines: lines || [] };
                const live = document.querySelector('[data-fix-lines]');
                if (live) { live.setAttribute('data-fix-lines', state); live.textContent = lastFix.lines.join('\n'); }
              };
              // The approval surface for a held write, over the host this card owns. Without it the loop's own sentence
              // would point at a control that is not here.
              const TR = root.ForgeToolRuntime;
              const pendingSurface = TR && typeof TR.mountPendingSurface === 'function' && fixPendingHost
                ? TR.mountPendingSurface({
                  doc: root.document,
                  root: fixPendingHost,
                  runtime: () => Forge.toolRuntime || null,
                  lang: () => lang,
                  t: (key, params) => say2(key, params),
                })
                : null;
              const drawPending = () => {
                if (!pendingSurface) return;
                try { Promise.resolve(pendingSurface.draw()).catch(() => {}); } catch { /* a prompt that cannot draw says nothing */ }
              };
              fixBtn.textContent = question || say2('fixloop.offerAction');
              fixBtn.style.display = '';
              fixBtn.disabled = false;
              fixBtn.onclick = async () => {
                // The question becomes the record: from here on the lines say what each attempt did.
                fixBtn.disabled = true;
                fixBtn.style.display = 'none';
                paintFix('running', []);
                try {
                  const out = await loop.run({
                    onProgress: (progress) => {
                      const line = FL.fixLoopProgressLine(lang, progress);
                      if (line) paintFix('running', [line]);
                      // A write the guard held is on the runtime's pending list: draw it now, while the attempt is alive.
                      if (progress && progress.step === 'waiting') drawPending();
                    },
                  });
                  if (!out || out.started !== true) {
                    paintFix('stopped', [String((out && out.why) || 'the fix did not start')]);
                    return;
                  }
                  // Attempt by attempt first, then the loop's own sentence: a stop at the limit reads "the problem stands" there.
                  paintFix(out.result && out.result.stopped === 'pass' ? 'passed' : 'stopped', [].concat(out.attemptLines || [], out.lines || []));
                } catch (e) {
                  paintFix('stopped', ['The fix stopped with an error: ' + String((e && e.message) || e)]);
                } finally {
                  fixBtn.disabled = false;
                  // A hold that is still unanswered when the attempt's clock ran out is shown too: the person can still answer
                  // it, and a prompt nobody sees would read as the app going quiet.
                  drawPending();
                }
              };
            }
          }
        };
        row.append(targetSel, startBtn);
        // The pending host exists only once there is a document to build it in; it is re-appended on every redraw so a held
        // write keeps its Allow button on screen.
        if (!fixPendingHost && root.document && typeof root.document.createElement === 'function') {
          fixPendingHost = root.document.createElement('div');
          fixPendingHost.setAttribute('data-fix-pending', 'none');
          fixPendingHost.hidden = true;
        }
        // D2's last two pieces: the site as it looks, and the project as one file to keep. Both act on what is in the project
        // now, and neither needs the network: the zip is written here, not by a script fetched from a CDN.
        const handRow = el('div', 'brain-actions');
        const previewBtn = el('button', '', 'Preview the site');
        previewBtn.type = 'button';
        previewBtn.onclick = () => {
          if (typeof root.render === 'function') root.render();
          const nav = root.document ? root.document.querySelector('#nav button[data-t="prev"]') : null;
          if (nav && typeof nav.click === 'function') nav.click();
          paintHand('preview', 'The preview shows the files as they are now.');
        };
        const zipBtn = el('button', '', 'Download the files as a zip');
        zipBtn.type = 'button';
        const handOut = el('div', 'small', '');
        handOut.setAttribute('data-handoff-file', 'none');
        handOut.style.color = '#e6edf3';
        handOut.style.fontWeight = '600';
        handOut.style.marginTop = '4px';
        const paintHand = (state, text) => {
          const live = document.querySelector('[data-handoff-file]');
          if (live) { live.setAttribute('data-handoff-file', state); live.textContent = text; }
          else { handOut.setAttribute('data-handoff-file', state); handOut.textContent = text; }
        };
        zipBtn.onclick = () => {
          const Z = root.ForgeHandoffZip;
          const now = Object.assign({}, (Forge.state && Forge.state.files) || {});
          const names = Object.keys(now);
          if (!Z || typeof Z.buildZipStore !== 'function') { paintHand('stopped', 'The zip could not be built: the archive module is not loaded.'); return; }
          if (!names.length) { paintHand('stopped', 'Nothing to hand over yet: the project has no files.'); return; }
          try {
            const bytes = Z.buildZipStore(now);
            const blob = new root.Blob([bytes], { type: 'application/zip' });
            const url = root.URL.createObjectURL(blob);
            const a = root.document.createElement('a');
            a.href = url;
            a.download = 'project.zip';
            root.document.body.appendChild(a);
            a.click();
            root.document.body.removeChild(a);
            root.setTimeout(() => { try { root.URL.revokeObjectURL(url); } catch { /* already gone */ } }, 10_000);
            paintHand('made', 'The zip has ' + names.length + ' file' + (names.length === 1 ? '' : 's') + ' (' + names.join(', ') + '). Open it to check the site before you send it anywhere.');
          } catch (e) {
            paintHand('stopped', 'The zip could not be built: ' + String((e && e.message) || e) + '.');
          }
        };
        handRow.append(previewBtn, zipBtn);
        card.append(row, out, gateOut, fixBtn, fixOut, handRow, handOut);
        if (fixPendingHost) card.append(fixPendingHost);
      }
    }

    if (lastWorkflowProposal) {
      const p = lastWorkflowProposal;
      card.append(
        el('div', 'small', `Proposal ${p.proposalId} · Target: ${p.targetFile} · Proposed Edits: ${p.frontend.proposedEdits.length} · Security Risk: ${p.security.riskLevel} · QA Tests: ${p.qa.testCases.length} · Applied: ${p.applied ? 'Yes' : 'No (Awaiting User Approval)'}`)
      );
      if (p.frontend.proposedEdits.length && !p.applied) {
        const applyBtn = el('button', '', 'Apply Proposed Patch (Confirm)');
        applyBtn.type = 'button';
        applyBtn.onclick = () => {
          const res = Forge.brain.workflow.applyProposal(p.proposalId);
          if (res.ok) {
            lastWorkflowProposal = Forge.brain.workflow.getProposal(p.proposalId);
            setNotice('ok', `Applied approved edits to "${p.targetFile}".`);
          } else {
            setNotice('warn', res.error || 'Patch not applied.');
          }
          render();
        };
        card.append(applyBtn);
      }
    }
    return card;
  }

  function render() {
    if (isRendering) return;
    const host = getHostContainer();
    if (!host) return;
    isRendering = true;
    try {
      const brains = Forge.brain.registry.list({ includeDisabled: true });
      const activeDef = getSelectedDefinition(brains);
      const allDiag = Forge.brain.diagnostics.getAllDiagnostics();
      const readyCount = allDiag.filter(d => d.status === 'ready' || d.status === 'busy').length;
      const degradedCount = allDiag.filter(d => d.status === 'degraded' || d.status === 'failed').length;

      host.textContent = '';

      // Top summary & local model probe bar
      const topBar = el('div', 'brain-topbar');
      const summary = el('div', 'brain-summary');
      summary.append(
        el('b', '', `Brains Workbench (${brains.length} registered)`),
        el('span', 'small', `Ready: ${readyCount} · Degraded/Failed: ${degradedCount} · Local-First Default-Deny`)
      );
      const topBtns = el('div', 'brain-actions');
      const factoryBtn = el('button', '', 'Open Brain Factory');
      factoryBtn.type = 'button';
      factoryBtn.onclick = () => {
        const navBtn = root.document.querySelector('nav button[data-t="factory"]');
        if (navBtn) navBtn.click();
      };
      const checkBtn = el('button', '', 'Check Local Models');
      checkBtn.type = 'button';
      checkBtn.onclick = () => probeAllLocalModels();
      const refreshBtn = el('button', '', 'Refresh');
      refreshBtn.type = 'button';
      refreshBtn.onclick = () => render();
      topBtns.append(factoryBtn, checkBtn, refreshBtn);
      topBar.append(summary, topBtns);
      host.append(topBar);

      if (uiNotice) {
        host.append(el('div', 'brain-notice kind-' + uiNotice.kind, uiNotice.message));
      }

      if (lastLocalProbe) {
        const probeBar = el('div', 'brain-probe-bar');
        for (const r of lastLocalProbe.results) {
          probeBar.append(el('span', 'brain-chip ' + (r.available ? 'ok' : 'muted'), `${r.providerId}: ${r.available ? 'Online (' + r.models.length + ')' : 'Offline'}`));
        }
        host.append(probeBar);
      }

      if (!brains.length) {
        const empty = el('div', 'brain-card');
        empty.append(el('p', 'small', 'No brains registered yet.'));
        const loadBtn = el('button', 'pri', 'Load Reference Brains');
        loadBtn.type = 'button';
        loadBtn.onclick = () => {
          ensureReferenceBrainsLoaded();
          render();
        };
        empty.append(loadBtn);
        host.append(empty);
        return;
      }

      const layout = el('div', 'brain-layout');
      const listCol = el('div', 'brain-list-col');
      for (const b of brains) {
        listCol.append(renderBrainListItem(b, activeDef && b.brainId === activeDef.brainId));
      }

      const detailCol = el('div', 'brain-detail-col');
      if (activeDef) detailCol.append(renderBrainDetails(activeDef));
      detailCol.append(renderWorkflowPanel());

      layout.append(listCol, detailCol);
      host.append(layout);
    } finally {
      isRendering = false;
    }
  }

  function onActivate() {
    ensureReferenceBrainsLoaded();
    mounted = true;
    render();
  }

  function mount() {
    return onActivate();
  }

  // Subscribe to lifecycle/model/workflow events so UI stays live once mounted
  const LIVE_EVENTS = [
    'brain:registered',
    'brain:initialized',
    'brain:ready',
    'brain:busy',
    'brain:paused',
    'brain:failed',
    'brain:disposed',
    'brain:permission-denied',
    'brain:memory-updated',
    'brain:workflow-proposal',
    'brain:workflow-applied',
    'brain:factory-registered',
    'brain:version-pinned',
    'brain:version-rolled-back',
    'model:connected',
    'model:error',
  ];
  for (const evt of LIVE_EVENTS) {
    Forge.events.on(evt, () => {
      if (mounted && !(Forge.state && Forge.state.ui && Forge.state.ui.activeTab && Forge.state.ui.activeTab !== 'brains')) render();
    });
  }
  Forge.events.on('tab:changed', data => {
    if (data && data.tab === 'brains') onActivate();
  });

  // In a real browser DOM (document.readyState is defined), register reference brains on DOM ready
  // while leaving headless test runtimes (where readyState is undefined) clean until explicitly activated.
  if (root.document && typeof root.document.readyState === 'string') {
    if (root.document.readyState === 'loading' && typeof root.document.addEventListener === 'function') {
      root.document.addEventListener('DOMContentLoaded', () => ensureReferenceBrainsLoaded());
    } else {
      ensureReferenceBrainsLoaded();
    }
  }

  Forge.brain.ui = {
    mount,
    onActivate,
    render,
    probeAllLocalModels,
    runSelfDiagnostic,
    selectBrain: id => {
      selectedBrainId = String(id || '');
      render();
    },
    getStateSnapshot: () => ({
      mounted,
      selectedBrainId,
      lastLocalProbe,
      lastDiagnosticResult,
      lastWorkflowProposal,
      notice: uiNotice,
    }),
  };

  Forge.modules.register('brain/brains-ui', {
    layer: 'brain',
    responsibility: 'Integrated safe-DOM Brains workbench tab UI with lifecycle, capability tiers, model health, memory, default-deny permissions, and bounded workflow controls',
    exports: ['Forge.brain.ui'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
