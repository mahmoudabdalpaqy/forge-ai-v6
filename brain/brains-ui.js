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
        out.setAttribute('data-handoff-outcome', 'none');
        // The one sentence a person must be able to read after pressing the button: the same weight and colour as the line
        // above it, because a dim grey sentence on a dark card is the same as no sentence.
        out.style.color = '#e6edf3';
        out.style.fontWeight = '600';
        out.style.marginTop = '6px';
        startBtn.onclick = async () => {
          startBtn.disabled = true;
          out.setAttribute('data-handoff-outcome', 'starting');
          out.textContent = 'Accepting and running...';
          const made = Forge.handoff.produce({
            from: { role: 'brain', brainId: selectedBrainId },
            to: { role: 'brain', brainId: targetSel.value },
            intent: 'review ' + pathInp.value,
            refs: [pathInp.value],
            scopes: [pathInp.value],
            requestedAction: 'code.review',
          });
          if (!made.ok) {
            out.setAttribute('data-handoff-outcome', 'stopped');
            out.textContent = Forge.handoff.outcomeLine(made, 'en');
            startBtn.disabled = false;
            return;
          }
          const started = await Forge.handoff.start(made.envelope);
          out.setAttribute('data-handoff-outcome', started.ok ? 'ran' : 'stopped');
          out.textContent = Forge.handoff.outcomeLine(started, 'en');
          startBtn.disabled = false;
        };
        row.append(targetSel, startBtn);
        card.append(row, out);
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
