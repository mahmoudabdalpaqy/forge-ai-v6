// brain/reference-brains.js
// First Reference Brains suite tailored for Forge AI:
// 1. core.architect   (Software Architect Brain)
// 2. spec.frontend    (Frontend Engineering Brain)
// 3. spec.security    (Security Engineering Brain)
// 4. spec.qa          (Testing & QA Brain)
// 5. spec.reviewer    (Code Review & Maintainability Brain)
// Strictly respects Default-Deny: registration NEVER auto-grants permissions.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain || !Forge.brain.registry) {
    throw new Error('Forge.brain.registry must be loaded before brain/reference-brains.js');
  }

  const REFERENCE_BRAINS = [
    {
      brainId: 'core.architect',
      name: 'software-architect-brain',
      displayName: 'Software Architect Brain',
      description: 'Analyzes engineering requirements, defines problem scope, designs component boundaries, and specifies safe change plans.',
      version: '1.0.0',
      brainType: 'domain',
      category: 'architecture',
      supportedLanguages: ['javascript', 'typescript', 'html', 'css', 'python', 'sql'],
      frameworks: ['vanilla-js', 'vite', 'express', 'nodejs'],
      domains: ['architecture', 'system-design', 'modularity'],
      skills: ['boundary-design', 'dependency-mapping', 'risk-scoping'],
      capabilities: ['architecture.design', 'code.review'],
      modelRequirements: {
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat'],
        preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
        fallbackPolicy: 'local-only',
      },
      toolRequirements: {
        required: ['ide-workspace'],
        optional: ['static-diagnostics'],
      },
      runtimeRequirements: {
        target: 'browser-sandbox',
        isolationLevel: 'soft-sandbox',
        runtimes: ['browser-js'],
      },
      permissionProfile: {
        permissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: [],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      },
      memoryProfile: {
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 40,
        maxBytes: 32768,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      },
      inputSchema: {
        type: 'object',
        required: ['problemStatement'],
        properties: {
          problemStatement: { type: 'string' },
          targetFiles: { type: 'array' },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['scope', 'components', 'constraints', 'recommendedSteps'],
        properties: {
          scope: { type: 'string' },
          components: { type: 'array' },
          constraints: { type: 'array' },
          recommendedSteps: { type: 'array' },
        },
      },
      taskTypes: ['analyze-problem', 'design-scope'],
      qualityRequirements: { structuredOutput: true, deterministicFallback: true },
      securityRequirements: { defaultDeny: true, redactSecrets: true, readOnlyProject: true },
      lifecycleConfiguration: { initTimeoutMs: 5000, taskTimeoutMs: 15000, maxConcurrentTasks: 1, autoRecover: false },
      metadata: { tier: 'reference', phase: 4, role: 'architect' },
    },
    {
      brainId: 'spec.frontend',
      name: 'frontend-engineering-brain',
      displayName: 'Frontend Engineering Brain',
      description: 'Inspects HTML/CSS/JS frontend modules, detects DOM/XSS/rendering bugs, and proposes scoped patches without auto-applying writes.',
      version: '1.0.0',
      brainType: 'engineering',
      category: 'frontend',
      supportedLanguages: ['html', 'css', 'javascript', 'typescript'],
      frameworks: ['vanilla-js', 'dom', 'vite'],
      domains: ['frontend', 'ui', 'accessibility'],
      skills: ['safe-dom', 'responsive-css', 'event-handling'],
      capabilities: ['code.analyze', 'code.review', 'code.generate', 'code.refactor'],
      modelRequirements: {
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat', 'code'],
        preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
        fallbackPolicy: 'local-only',
      },
      toolRequirements: {
        required: ['ide-workspace', 'ast-or-linter'],
        optional: ['static-diagnostics'],
      },
      runtimeRequirements: {
        target: 'browser-sandbox',
        isolationLevel: 'soft-sandbox',
        runtimes: ['browser-js', 'dom'],
      },
      permissionProfile: {
        permissions: ['project.read', 'file.read', 'file.write', 'file.create', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: ['index.html', 'style.css', 'src/**', 'app.js', 'public/**'],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      },
      memoryProfile: {
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 40,
        maxBytes: 32768,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      },
      inputSchema: {
        type: 'object',
        required: ['filePath', 'content'],
        properties: {
          filePath: { type: 'string' },
          content: { type: 'string' },
          architectScope: { type: 'string' },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['findings', 'proposedEdits', 'applied'],
        properties: {
          findings: { type: 'array' },
          proposedEdits: { type: 'array' },
          applied: { type: 'boolean' },
        },
      },
      taskTypes: ['inspect-ui', 'propose-fix'],
      qualityRequirements: { avoidInnerHtml: true, requireUserConfirmationToApply: true },
      securityRequirements: { defaultDeny: true, redactSecrets: true, pathScoped: true },
      lifecycleConfiguration: { initTimeoutMs: 5000, taskTimeoutMs: 15000, maxConcurrentTasks: 1, autoRecover: false },
      metadata: { tier: 'reference', phase: 4, role: 'specialist' },
    },
    {
      brainId: 'spec.security',
      name: 'security-engineering-brain',
      displayName: 'Security Engineering Brain',
      description: 'Audits code and proposed patches for XSS, secret exposure, prototype pollution, path traversal, and permission boundary violations.',
      version: '1.0.0',
      brainType: 'domain',
      category: 'security',
      supportedLanguages: ['javascript', 'typescript', 'html', 'python', 'sql'],
      frameworks: ['browser-sandbox', 'express'],
      domains: ['security', 'appsec', 'trust-boundaries'],
      skills: ['xss-audit', 'secret-scanning', 'access-control'],
      capabilities: ['security.audit', 'code.review', 'code.analyze'],
      modelRequirements: {
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat'],
        preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
        fallbackPolicy: 'local-only',
      },
      toolRequirements: {
        required: ['ide-workspace', 'ast-or-linter'],
        optional: ['static-diagnostics'],
      },
      runtimeRequirements: {
        target: 'browser-sandbox',
        isolationLevel: 'soft-sandbox',
        runtimes: ['browser-js'],
      },
      permissionProfile: {
        // Strictly read-only project access: cannot write or delete project files or execute terminal commands
        permissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: [],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      },
      memoryProfile: {
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 40,
        maxBytes: 32768,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      },
      inputSchema: {
        type: 'object',
        required: ['proposedEdits'],
        properties: {
          proposedEdits: { type: 'array' },
          rawText: { type: 'string' },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['riskLevel', 'findings', 'approvedForUserReview'],
        properties: {
          riskLevel: { type: 'string' },
          findings: { type: 'array' },
          approvedForUserReview: { type: 'boolean' },
        },
      },
      taskTypes: ['security-audit', 'patch-review'],
      qualityRequirements: { zeroFalseClaims: true, redactAllSecrets: true },
      securityRequirements: { defaultDeny: true, redactSecrets: true, readOnlyProject: true },
      lifecycleConfiguration: { initTimeoutMs: 5000, taskTimeoutMs: 15000, maxConcurrentTasks: 1, autoRecover: false },
      metadata: { tier: 'reference', phase: 4, role: 'security' },
    },
    {
      brainId: 'spec.qa',
      name: 'testing-qa-brain',
      displayName: 'Testing & QA Brain',
      description: 'Designs deterministic test cases and regression assertions for verified code proposals without fabricating execution results.',
      version: '1.0.0',
      brainType: 'domain',
      category: 'quality-assurance',
      supportedLanguages: ['javascript', 'typescript', 'python'],
      frameworks: ['node:test', 'pytest', 'playwright'],
      domains: ['qa', 'testing', 'regression'],
      skills: ['test-design', 'edge-case-analysis', 'assertion-authoring'],
      capabilities: ['code.test', 'code.review', 'code.analyze'],
      modelRequirements: {
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat'],
        preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
        fallbackPolicy: 'local-only',
      },
      toolRequirements: {
        required: ['ide-workspace', 'ast-or-linter', 'test-runner'],
        optional: [],
      },
      runtimeRequirements: {
        target: 'browser-sandbox',
        isolationLevel: 'soft-sandbox',
        runtimes: ['browser-js'],
      },
      permissionProfile: {
        permissions: ['project.read', 'file.read', 'file.create', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: ['tests/**', 'src/**'],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      },
      memoryProfile: {
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 40,
        maxBytes: 32768,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      },
      inputSchema: {
        type: 'object',
        required: ['proposedEdits'],
        properties: {
          proposedEdits: { type: 'array' },
          securityFindings: { type: 'array' },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['testCases', 'executedInRuntime'],
        properties: {
          testCases: { type: 'array' },
          executedInRuntime: { type: 'boolean' },
        },
      },
      taskTypes: ['author-tests', 'verify-proposal'],
      qualityRequirements: { neverClaimUnexecutedTests: true },
      securityRequirements: { defaultDeny: true, redactSecrets: true },
      lifecycleConfiguration: { initTimeoutMs: 5000, taskTimeoutMs: 15000, maxConcurrentTasks: 1, autoRecover: false },
      metadata: { tier: 'reference', phase: 4, role: 'qa' },
    },
    {
      brainId: 'spec.reviewer',
      name: 'code-review-brain',
      displayName: 'Code Review Brain',
      description: 'Reviews code maintainability, error handling, naming clarity, and module coupling across project files.',
      version: '1.0.0',
      brainType: 'engineering',
      category: 'code-quality',
      supportedLanguages: ['javascript', 'typescript', 'css', 'html', 'python'],
      frameworks: ['vanilla-js', 'vite'],
      domains: ['code-quality', 'maintainability', 'refactoring'],
      skills: ['complexity-review', 'error-handling-audit', 'api-consistency'],
      capabilities: ['code.review', 'code.analyze', 'code.explain'],
      modelRequirements: {
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat'],
        preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
        fallbackPolicy: 'local-only',
      },
      toolRequirements: {
        required: ['ide-workspace', 'ast-or-linter'],
        optional: [],
      },
      runtimeRequirements: {
        target: 'browser-sandbox',
        isolationLevel: 'soft-sandbox',
        runtimes: ['browser-js'],
      },
      permissionProfile: {
        permissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: [],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      },
      memoryProfile: {
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 40,
        maxBytes: 32768,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      },
      inputSchema: {
        type: 'object',
        required: ['filePath', 'content'],
        properties: {
          filePath: { type: 'string' },
          content: { type: 'string' },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['summary', 'issues'],
        properties: {
          summary: { type: 'string' },
          issues: { type: 'array' },
        },
      },
      taskTypes: ['review-code', 'explain-risks'],
      qualityRequirements: { actionableFeedback: true },
      securityRequirements: { defaultDeny: true, redactSecrets: true, readOnlyProject: true },
      lifecycleConfiguration: { initTimeoutMs: 5000, taskTimeoutMs: 15000, maxConcurrentTasks: 1, autoRecover: false },
      metadata: { tier: 'reference', phase: 4, role: 'reviewer' },
    },
  ];

  function getDefinitions() {
    return REFERENCE_BRAINS.map(def => Forge.brain.contract.safeCloneData(def));
  }

  function listReferenceIds() {
    return REFERENCE_BRAINS.map(d => d.brainId);
  }

  function registerAll(opts = {}) {
    const reg = Forge.brain.registry;
    const registered = [];
    const skipped = [];

    for (const def of REFERENCE_BRAINS) {
      const existing = reg.get(def.brainId, def.version);
      if (existing && !opts.forceOverwrite) {
        skipped.push(def.brainId);
        continue;
      }
      const view = reg.register(def, {
        allowOverwrite: Boolean(opts.forceOverwrite),
        skipPersist: Boolean(opts.skipPersist),
      });
      registered.push(view.brainId);
    }

    return {
      registered,
      skipped,
      total: REFERENCE_BRAINS.length,
      defaultDenyPreserved: true,
    };
  }

  Forge.brain.reference = {
    getDefinitions,
    listReferenceIds,
    registerAll,
  };

  Forge.modules.register('brain/reference-brains', {
    layer: 'brain',
    responsibility: 'Phase 4 first reference brain definitions (Architect, Frontend, Security, QA, Reviewer) with strict default-deny profiles',
    exports: ['Forge.brain.reference'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
