// brain/brain-workflow.js
// Disciplined, bounded multi-brain collaboration runner for single-task validation (Phase 4).
// NOT an unbounded multi-team orchestrator: strictly exchanges structured, schema-validated envelopes,
// keeps per-brain memory isolated, optionally enriches via local-first Model Gateway, and NEVER applies
// file changes without explicit user confirmation.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain || !Forge.brain.manager) {
    throw new Error('Forge.brain.manager must be loaded before brain/brain-workflow.js');
  }

  const proposals = new Map();
  let proposalSeq = 0;

  function safeRedact(str) {
    try {
      return Forge.security.redactSecrets(String(str ?? ''));
    } catch {
      return String(str ?? '');
    }
  }

  function validateStepOutput(brainId, output) {
    const view = Forge.brain.registry.get(brainId);
    if (!view || !view.definition || !view.definition.outputSchema) return { valid: true, errors: [] };
    return Forge.brain.manager.validateTaskPayload(view.definition.outputSchema, output);
  }

  // Deterministic frontend analyzer + fix proposer (never mutates files!)
  function analyzeFrontendFile(filePath, rawContent) {
    const findings = [];
    let proposedContent = String(rawContent ?? '');

    if (/\.innerHTML\s*=/.test(proposedContent)) {
      findings.push({
        rule: 'UNSAFE_INNERHTML',
        severity: 'high',
        message: 'Direct innerHTML assignment risks XSS when rendering untrusted strings.',
      });
      proposedContent = proposedContent.replace(
        /(\b[A-Za-z0-9_$.]+)\.innerHTML\s*=\s*([^;\n]+)/g,
        '$1.textContent = $2'
      );
    }

    if (/eval\s*\(/.test(proposedContent)) {
      findings.push({
        rule: 'UNSAFE_EVAL',
        severity: 'critical',
        message: 'eval() executes arbitrary code strings and violates Forge sandbox hygiene.',
      });
    }

    const edits = proposedContent !== rawContent
      ? [{ filePath, before: rawContent, after: proposedContent, rationale: 'Replaced unsafe innerHTML sink with textContent.' }]
      : [];

    return { findings, edits };
  }

  // Deterministic security auditor checking proposed edits and prompt-injection payloads
  function auditProposedChanges(proposedEdits, sanitizedProblem) {
    const findings = [];
    if (sanitizedProblem && sanitizedProblem.injectionDetected) {
      findings.push({
        rule: 'PROMPT_INJECTION_DETECTED',
        severity: 'medium',
        message: 'Untrusted problem input contained override directives and was neutralized cleanly.',
      });
    }

    for (const edit of (proposedEdits || [])) {
      const pChk = Forge.brain.permissions.validateScopedPath('spec.frontend', edit.filePath);
      if (!pChk.ok) {
        findings.push({
          rule: 'PATH_TRAVERSAL_OR_SCOPE_VIOLATION',
          severity: 'critical',
          message: pChk.reason,
        });
      }
      const after = String(edit.after || '');
      if (/(?:AIza[0-9A-Za-z\-_]{15,}|sk-[0-9A-Za-z\-_]{12,})/.test(after)) {
        findings.push({
          rule: 'SECRET_EXPOSURE',
          severity: 'critical',
          message: `Hardcoded credential pattern detected in proposed edit for ${edit.filePath}.`,
        });
      }
      if (/\.innerHTML\s*=|<script\b|javascript:/i.test(after)) {
        findings.push({
          rule: 'XSS_SINK_REMAINING',
          severity: 'high',
          message: `Potential XSS sink remains in ${edit.filePath}.`,
        });
      }
    }

    const hasCritical = findings.some(f => f.severity === 'critical' || f.severity === 'high');
    return {
      riskLevel: hasCritical ? 'high' : findings.length ? 'medium' : 'low',
      findings,
      approvedForUserReview: !hasCritical,
    };
  }

  // Deterministic QA test generator matching the proposed edits (never falsely claims execution)
  function buildQaProposal(proposedEdits, targetPath) {
    const testCases = [];
    for (const edit of (proposedEdits || [])) {
      testCases.push({
        id: 'qa_' + (testCases.length + 1),
        targetFile: edit.filePath,
        title: `Verify ${edit.filePath} neutralizes XSS payload without innerHTML`,
        assertionCode: [
          `// Proposed test for ${edit.filePath}`,
          `const hasInnerHtml = /\\.innerHTML\\s*=/.test(proposedFiles[${JSON.stringify(edit.filePath)}]);`,
          `assert.equal(hasInnerHtml, false);`,
        ].join('\n'),
      });
    }
    if (!testCases.length) {
      testCases.push({
        id: 'qa_1',
        targetFile: targetPath,
        title: `Verify ${targetPath} passes static syntax checks`,
        assertionCode: `assert.equal(typeof projectFiles[${JSON.stringify(targetPath)}], 'string');`,
      });
    }
    return {
      testCases,
      executedInRuntime: false,
      note: 'Tests authored by spec.qa as structured assertions; runtime execution requires test-runner.',
    };
  }

  async function tryLocalModelEnrichment(brainId, prompt, useLocalModel) {
    if (!useLocalModel) return { usedModel: false, providerId: null, note: 'Model invocation skipped (static mode).' };
    const auth = Forge.brain.permissions.authorize(brainId, 'model.invoke', { action: 'workflow-enrichment', target: brainId });
    if (!auth.ok) {
      return { usedModel: false, providerId: null, note: auth.reason };
    }
    const res = await Forge.models.invoke({
      brainId,
      preferLocal: true,
      allowCloud: false,
      allowCloudFallback: false,
      cloudConsent: false,
      messages: [
        { role: 'system', content: `You are ${brainId}. Respond concisely in plain text.` },
        { role: 'user', content: prompt },
      ],
    });
    if (!res.ok) {
      return { usedModel: false, providerId: res.providerId, note: res.error ? res.error.message : 'Local model unavailable' };
    }
    return { usedModel: true, providerId: res.providerId, modelId: res.modelId, summary: safeRedact(res.content) };
  }

  async function runBoundedReviewWorkflow(opts = {}) {
    const targetFile = String(opts.filePath || 'src/widget.js').trim();
    const problemStatement = String(opts.problemStatement || 'Audit and fix unsafe DOM rendering in target frontend file.');
    const sanitizedProblem = Forge.brain.manager.sanitizeUntrustedInput(problemStatement);
    const useLocalModel = Boolean(opts.useLocalModel);

    // Ensure reference brains are registered cleanly
    if (Forge.brain.reference) Forge.brain.reference.registerAll();

    const participants = ['core.architect', 'spec.frontend', 'spec.security', 'spec.qa'];
    for (const id of participants) {
      const status = Forge.brain.manager.getStatus(id);
      if (status.state !== Forge.brain.STATES.READY && status.state !== Forge.brain.STATES.BUSY) {
        const act = await Forge.brain.manager.activate(id, {
          skipModelProbe: !useLocalModel,
          allowDegraded: true,
        });
        if (act.status.state === Forge.brain.STATES.DEGRADED || act.status.state === Forge.brain.STATES.INITIALIZED) {
          // If local model is offline and we run deterministic static workflow, explicitly validate allowDegraded path
          await Forge.brain.manager.activate(id, { skipModelProbe: true, allowDegraded: true }).catch(() => {});
        }
      }
    }

    // Helper: execute bounded task inside brain context (supports READY state; falls back to controlled static task if model-degraded)
    async function runStage(brainId, taskSpec, fn) {
      const st = Forge.brain.manager.getStatus(brainId);
      if (st.state === Forge.brain.STATES.READY || st.state === Forge.brain.STATES.BUSY) {
        return Forge.brain.manager.enqueueTask(brainId, taskSpec, fn);
      }
      // Static-only fallback when brain is DEGRADED (no local model connected) — still enforces permissions & isolated boundaries!
      if (st.state === Forge.brain.STATES.DEGRADED) {
        return fn({
          brainId,
          degradedStaticOnly: true,
          sanitizeInput: Forge.brain.manager.sanitizeUntrustedInput,
          project: {
            readFile: p => Forge.brain.project.readFile(brainId, p),
          },
        }, taskSpec);
      }
      throw new Forge.errors.ForgeError('WORKFLOW_BRAIN_UNAVAILABLE', `Brain "${brainId}" unavailable in state "${st.state}".`);
    }

    // Stage 1: Architect scopes the problem (explicit structured output)
    const archResult = await runStage('core.architect', { taskType: 'design-scope', timeoutMs: opts.timeoutMs || 10000 }, async ctx => {
      const scope = `Analyze "${targetFile}" for DOM/XSS safety and produce non-destructive patch + security audit + QA assertions.`;
      const modelNote = await tryLocalModelEnrichment('core.architect', sanitizedProblem.framed, useLocalModel);
      const out = {
        scope,
        components: [targetFile],
        constraints: [
          'Do NOT mutate project files automatically.',
          'Do NOT share raw brain memory across specialists; pass structured envelopes only.',
          'Preserve existing Forge IDE state and user confirmation gates.',
        ],
        recommendedSteps: ['frontend.inspect', 'security.audit', 'qa.author-tests', 'user.review'],
        modelNote,
      };
      const chk = validateStepOutput('core.architect', out);
      if (!chk.valid) throw new Forge.errors.ForgeError('INVALID_STAGE_OUTPUT', chk.errors.join('; '));
      return out;
    });

    // Stage 2: Frontend specialist inspects file via authorized project bridge and proposes edit WITHOUT applying it
    const frontendResult = await runStage('spec.frontend', { taskType: 'propose-fix', timeoutMs: opts.timeoutMs || 10000 }, async ctx => {
      const readRes = ctx.project.readFile(targetFile);
      if (!readRes.ok) {
        throw new Forge.errors.ForgeError('WORKFLOW_READ_DENIED', readRes.error || `Cannot read ${targetFile}`);
      }
      const analysis = analyzeFrontendFile(targetFile, readRes.content);
      const modelNote = await tryLocalModelEnrichment(
        'spec.frontend',
        `Inspect ${targetFile} under scope: ${archResult.scope}`,
        useLocalModel
      );
      const out = {
        findings: analysis.findings,
        proposedEdits: analysis.edits,
        applied: false,
        modelNote,
      };
      const chk = validateStepOutput('spec.frontend', out);
      if (!chk.valid) throw new Forge.errors.ForgeError('INVALID_STAGE_OUTPUT', chk.errors.join('; '));
      return out;
    });

    // Stage 3: Security Brain audits proposed edits & untrusted inputs (read-only brain)
    const securityResult = await runStage('spec.security', { taskType: 'patch-review', timeoutMs: opts.timeoutMs || 10000 }, async () => {
      const audit = auditProposedChanges(frontendResult.proposedEdits, sanitizedProblem);
      const chk = validateStepOutput('spec.security', audit);
      if (!chk.valid) throw new Forge.errors.ForgeError('INVALID_STAGE_OUTPUT', chk.errors.join('; '));
      return audit;
    });

    // Stage 4: QA Brain authors structured tests for the proposal
    const qaResult = await runStage('spec.qa', { taskType: 'author-tests', timeoutMs: opts.timeoutMs || 10000 }, async () => {
      const qa = buildQaProposal(frontendResult.proposedEdits, targetFile);
      const chk = validateStepOutput('spec.qa', qa);
      if (!chk.valid) throw new Forge.errors.ForgeError('INVALID_STAGE_OUTPUT', chk.errors.join('; '));
      return qa;
    });

    const proposalId = 'prop_' + (++proposalSeq);
    const proposal = {
      proposalId,
      createdAt: Date.now(),
      targetFile,
      problemSummary: sanitizedProblem.text.slice(0, 300),
      promptInjectionNeutralized: sanitizedProblem.injectionDetected,
      architecture: archResult,
      frontend: frontendResult,
      security: securityResult,
      qa: qaResult,
      applied: false,
      requiresUserApproval: true,
    };
    proposals.set(proposalId, proposal);
    Forge.events.emit('brain:workflow-proposal', {
      proposalId,
      targetFile,
      editsCount: frontendResult.proposedEdits.length,
      securityApproved: securityResult.approvedForUserReview,
    });
    return Forge.brain.contract.safeCloneData(proposal);
  }

  function applyProposal(proposalId, opts = {}) {
    const prop = proposals.get(proposalId);
    if (!prop) return { ok: false, error: 'Proposal not found: ' + proposalId };
    if (prop.applied) return { ok: true, alreadyApplied: true, targetFile: prop.targetFile };

    const edits = prop.frontend && Array.isArray(prop.frontend.proposedEdits) ? prop.frontend.proposedEdits : [];
    if (!edits.length) {
      return { ok: false, error: 'Proposal has no file edits to apply.' };
    }

    const askConfirm = typeof opts.confirmFn === 'function' ? opts.confirmFn : root.confirm;
    const confirmed = typeof askConfirm === 'function'
      ? Boolean(askConfirm(`Apply ${edits.length} proposed edit(s) to "${prop.targetFile}" after reviewing security & QA output?`))
      : false;
    if (!confirmed) {
      return { ok: false, cancelled: true, error: 'User declined applying proposed changes.' };
    }

    const results = [];
    for (const edit of edits) {
      const res = Forge.brain.project.writeFile('spec.frontend', edit.filePath, edit.after, { saveImmediately: true });
      results.push(res);
      if (!res.ok) {
        return { ok: false, error: res.error || 'Authorized write failed.', results };
      }
    }
    prop.applied = true;
    prop.appliedAt = Date.now();
    Forge.events.emit('brain:workflow-applied', { proposalId, targetFile: prop.targetFile });
    return { ok: true, cancelled: false, proposalId, results };
  }

  function listProposals() {
    return [...proposals.values()].map(p => Forge.brain.contract.safeCloneData(p));
  }

  Forge.brain.workflow = {
    runBoundedReviewWorkflow,
    applyProposal,
    listProposals,
    getProposal: id => (proposals.has(id) ? Forge.brain.contract.safeCloneData(proposals.get(id)) : null),
  };

  Forge.modules.register('brain/brain-workflow', {
    layer: 'brain',
    responsibility: 'Bounded multi-brain engineering workflow with explicit envelope handoffs and mandatory user approval before applying edits',
    exports: ['Forge.brain.workflow'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
