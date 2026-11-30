// brain/brain-factory.js
// Phase 5 Dynamic Brain Factory:
// 7-stage creation pipeline, Open Taxonomy/Metadata, Dynamic Templates, Independent Security Validation,
// SemVer Versioning & Safe Rollback, Conflict Detection, Safe JSON Import/Export,
// Local-First Model Gateway integration (with full manual fallback), and Bounded Reference-Brain Review.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge || !Forge.brain || !Forge.brain.registry || !Forge.brain.contract) {
    throw new Error('Forge Phase 3 brain foundation must be loaded before brain/brain-factory.js');
  }

  const TEMPLATES_STORAGE_KEY = 'forge.brain.factory.templates';
  const VERSIONS_STORAGE_KEY = 'forge.brain.factory.versions';
  const MAX_IMPORT_BYTES = 131072; // 128 KB hard limit on untrusted imports/LLM JSON
  const MAX_MODEL_JSON_BYTES = 65536;

  const UNSAFE_KEYS = (Forge.security && Forge.security.UNSAFE_KEYS) || new Set(['__proto__', 'constructor', 'prototype']);

  // Forbidden keys representing executable payloads or security/audit bypasses
  const FORBIDDEN_FACTORY_KEYS = new Set([
    'eval',
    'script',
    'rawCode',
    'codeBody',
    'execFn',
    'handler',
    'fn',
    'functionBody',
    'allowAutoGrant',
    'autoGrant',
    'autoApprove',
    'bypassAudit',
    'disableAudit',
    'skipAudit',
    'grantAllPermissions',
    'allowSecretsAccess',
    'bypassPermissions',
  ]);

  // Host permission ceiling: factory-created brains may never exceed host policy
  const DEFAULT_HOST_ALLOWED_PERMISSIONS = new Set([
    'project.read',
    'project.write',
    'project.create',
    'file.read',
    'file.write',
    'file.create',
    'model.invoke',
    'memory.read',
    'memory.write',
    'brain.communicate',
  ]);

  const HIGH_RISK_PERMISSIONS = new Set([
    'project.delete',
    'file.delete',
    'terminal.execute',
    'package.install',
    'network.access',
  ]);

  const STARTER_TEMPLATES = [
    {
      templateId: 'template.language',
      name: 'Language Brain Template',
      description: 'Starter template for a programming-language specialist (supports arbitrary/new languages without closed lists).',
      brainType: 'language',
      category: 'language-specialist',
      defaultCapabilities: ['code.analyze', 'code.review', 'code.generate', 'code.explain'],
      defaultPermissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
      defaultTools: { required: ['ide-workspace', 'ast-or-linter'], optional: ['static-diagnostics'] },
      builtIn: true,
    },
    {
      templateId: 'template.domain',
      name: 'Domain Brain Template',
      description: 'Starter template for business, accounting, healthcare, data, legal, or any domain specialist.',
      brainType: 'domain',
      category: 'domain-specialist',
      defaultCapabilities: ['architecture.design', 'code.review', 'documentation.write'],
      defaultPermissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
      defaultTools: { required: ['ide-workspace'], optional: ['static-diagnostics'] },
      builtIn: true,
    },
    {
      templateId: 'template.engineering',
      name: 'Engineering Brain Template',
      description: 'Starter template for full-stack, frontend, backend, database, or DevOps engineering brains.',
      brainType: 'engineering',
      category: 'software-engineering',
      defaultCapabilities: ['code.analyze', 'code.review', 'code.generate', 'code.refactor'],
      defaultPermissions: ['project.read', 'file.read', 'file.write', 'file.create', 'model.invoke', 'memory.read', 'memory.write'],
      defaultPathScopes: ['src/**', 'public/**'],
      defaultTools: { required: ['ide-workspace', 'ast-or-linter'], optional: ['static-diagnostics'] },
      builtIn: true,
    },
    {
      templateId: 'template.security',
      name: 'Security Brain Template',
      description: 'Read-only AppSec & compliance auditing template (no file write/delete permissions).',
      brainType: 'domain',
      category: 'security',
      defaultCapabilities: ['security.audit', 'code.review', 'code.analyze'],
      defaultPermissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
      defaultTools: { required: ['ide-workspace', 'ast-or-linter'], optional: ['static-diagnostics'] },
      builtIn: true,
    },
    {
      templateId: 'template.testing',
      name: 'Testing Brain Template',
      description: 'QA and automated test authoring template (requires test-runner for live test execution).',
      brainType: 'domain',
      category: 'quality-assurance',
      defaultCapabilities: ['code.test', 'code.review', 'code.analyze'],
      defaultPermissions: ['project.read', 'file.read', 'file.create', 'model.invoke', 'memory.read', 'memory.write'],
      defaultPathScopes: ['tests/**', 'src/**'],
      defaultTools: { required: ['ide-workspace', 'ast-or-linter', 'test-runner'], optional: [] },
      builtIn: true,
    },
    {
      templateId: 'template.general',
      name: 'General Specialist Template',
      description: 'Open-ended multi-language / multi-domain specialist template.',
      brainType: 'custom',
      category: 'general-specialist',
      defaultCapabilities: ['code.review', 'code.explain', 'architecture.design'],
      defaultPermissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
      defaultTools: { required: ['ide-workspace'], optional: [] },
      builtIn: true,
    },
  ];

  // Runtime state stores
  const templates = new Map();
  const previews = new Map(); // previewId -> staged preview record
  const versionHistory = new Map(); // brainId -> array of history events
  let previewSeq = 0;

  function safeClone(val) {
    return Forge.brain.contract.safeCloneData(val);
  }

  function safeRedact(str) {
    try {
      return Forge.security.redactSecrets(String(str ?? ''));
    } catch {
      return String(str ?? '');
    }
  }

  function slugify(str, fallback = 'specialist') {
    const clean = String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z]+/, '')
      .replace(/[-_.]{2,}/g, '-')
      .replace(/[-_.]+$/g, '');
    return clean || fallback;
  }

  function recordFactoryAudit(action, brainId, decision, reason, target = '') {
    if (Forge.brain.audit && typeof Forge.brain.audit.record === 'function') {
      Forge.brain.audit.record({
        brainId: String(brainId || ''),
        actor: 'brain-factory',
        permission: 'factory.' + action,
        action,
        target: safeRedact(target),
        decision: decision === 'allow' ? 'allow' : 'deny',
        reason: safeRedact(reason),
      });
    }
    Forge.events.emit('brain:factory-audit', {
      at: Date.now(),
      action,
      brainId: String(brainId || ''),
      decision,
      reason: safeRedact(reason),
      target: safeRedact(target),
    });
  }

  // ---- Templates Persistence & CRUD ----
  function loadTemplates() {
    templates.clear();
    for (const t of STARTER_TEMPLATES) {
      templates.set(t.templateId, safeClone(t));
    }
    if (!Forge.storage || typeof Forge.storage.readJson !== 'function') return;
    const saved = Forge.storage.readJson(TEMPLATES_STORAGE_KEY, null);
    if (Array.isArray(saved)) {
      for (const item of saved) {
        if (!item || typeof item !== 'object' || typeof item.templateId !== 'string') continue;
        if (UNSAFE_KEYS.has(item.templateId)) continue;
        // Templates can never hold auto-grant flags
        const clean = safeClone(item);
        delete clean.autoGrant;
        delete clean.allowAutoGrant;
        templates.set(clean.templateId, clean);
      }
    }
  }

  function persistTemplates() {
    if (!Forge.storage || typeof Forge.storage.writeJson !== 'function') return;
    const custom = [...templates.values()].filter(t => !t.builtIn);
    Forge.storage.writeJson(TEMPLATES_STORAGE_KEY, custom);
  }

  loadTemplates();

  function listTemplates() {
    return [...templates.values()].map(t => safeClone(t));
  }

  function getTemplate(templateId) {
    const t = templates.get(String(templateId || '').trim());
    return t ? safeClone(t) : null;
  }

  function saveTemplate(templateSpec, opts = {}) {
    if (!templateSpec || typeof templateSpec !== 'object' || Array.isArray(templateSpec)) {
      return { ok: false, error: 'Template specification must be an object.' };
    }
    const secScan = scanForbiddenKeys(templateSpec, 'template');
    if (secScan.length) {
      return { ok: false, error: secScan[0].message };
    }
    const id = String(templateSpec.templateId || ('template.' + slugify(templateSpec.name || 'custom'))).trim();
    if (!/^[a-z][a-z0-9._-]{1,80}$/i.test(id) || UNSAFE_KEYS.has(id)) {
      return { ok: false, error: 'Invalid templateId.' };
    }
    const existing = templates.get(id);
    if (existing && existing.builtIn && !opts.allowOverrideBuiltIn) {
      return { ok: false, error: `Cannot overwrite built-in template "${id}"; save under a new templateId.` };
    }
    const entry = {
      templateId: id,
      name: String(templateSpec.name || id).trim(),
      description: safeRedact(templateSpec.description || 'User-defined Brain template'),
      brainType: String(templateSpec.brainType || 'custom').trim().toLowerCase(),
      category: String(templateSpec.category || 'custom').trim(),
      defaultCapabilities: Array.isArray(templateSpec.defaultCapabilities) && templateSpec.defaultCapabilities.length
        ? templateSpec.defaultCapabilities.map(s => String(s).trim()).filter(Boolean)
        : ['code.review'],
      defaultPermissions: Array.isArray(templateSpec.defaultPermissions)
        ? templateSpec.defaultPermissions.map(s => String(s).trim()).filter(p => DEFAULT_HOST_ALLOWED_PERMISSIONS.has(p))
        : ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
      defaultPathScopes: Array.isArray(templateSpec.defaultPathScopes) ? templateSpec.defaultPathScopes.slice() : [],
      defaultTools: {
        required: Array.isArray(templateSpec.defaultTools?.required) ? templateSpec.defaultTools.required.slice() : ['ide-workspace'],
        optional: Array.isArray(templateSpec.defaultTools?.optional) ? templateSpec.defaultTools.optional.slice() : [],
      },
      builtIn: false,
      savedAt: Date.now(),
    };
    templates.set(id, entry);
    persistTemplates();
    Forge.events.emit('brain:template-saved', { templateId: id });
    return { ok: true, template: safeClone(entry) };
  }

  function deleteTemplate(templateId, opts = {}) {
    const id = String(templateId || '').trim();
    const existing = templates.get(id);
    if (!existing) return { ok: false, error: 'Template not found: ' + id };
    if (existing.builtIn) return { ok: false, error: 'Built-in templates cannot be deleted.' };
    const askConfirm = typeof opts.confirmFn === 'function' ? opts.confirmFn : root.confirm;
    const confirmed = typeof askConfirm === 'function' ? Boolean(askConfirm(`Delete custom template "${id}"?`)) : false;
    if (!confirmed) return { ok: false, cancelled: true, error: 'Template deletion cancelled by user.' };
    templates.delete(id);
    persistTemplates();
    return { ok: true, deleted: id };
  }

  // ---- Version History Ledger ----
  function loadVersionHistory() {
    versionHistory.clear();
    if (!Forge.storage || typeof Forge.storage.readJson !== 'function') return;
    const saved = Forge.storage.readJson(VERSIONS_STORAGE_KEY, null);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [k, list] of Object.entries(saved)) {
        if (!UNSAFE_KEYS.has(k) && Array.isArray(list)) {
          versionHistory.set(k, list.slice());
        }
      }
    }
  }

  function persistVersionHistory() {
    if (!Forge.storage || typeof Forge.storage.writeJson !== 'function') return;
    const obj = {};
    for (const [k, v] of versionHistory.entries()) obj[k] = v;
    Forge.storage.writeJson(VERSIONS_STORAGE_KEY, obj);
  }

  loadVersionHistory();

  function appendVersionEvent(brainId, event) {
    if (!versionHistory.has(brainId)) versionHistory.set(brainId, []);
    versionHistory.get(brainId).push(Object.assign({ at: Date.now() }, event));
    persistVersionHistory();
  }

  function getVersionHistory(brainId) {
    const list = versionHistory.get(String(brainId || '').trim()) || [];
    return list.map(item => safeClone(item));
  }

  // ---- Security Scanning Helpers ----
  function scanForbiddenKeys(value, pathPrefix = 'root', findings = []) {
    if (typeof value === 'function') {
      findings.push({ field: pathPrefix, code: 'EXECUTABLE_CODE_FORBIDDEN', message: 'Executable functions are strictly forbidden.' });
      return findings;
    }
    if (!value || typeof value !== 'object') return findings;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) scanForbiddenKeys(value[i], `${pathPrefix}[${i}]`, findings);
      return findings;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (UNSAFE_KEYS.has(key)) {
        findings.push({ field: `${pathPrefix}.${key}`, code: 'PROTOTYPE_POLLUTION_KEY', message: `Unsafe prototype key "${key}" rejected.` });
        continue;
      }
      if (FORBIDDEN_FACTORY_KEYS.has(key)) {
        findings.push({ field: `${pathPrefix}.${key}`, code: 'FORBIDDEN_EXECUTABLE_OR_BYPASS_KEY', message: `Forbidden key "${key}" rejected by security policy.` });
        continue;
      }
      scanForbiddenKeys(value[key], `${pathPrefix}.${key}`, findings);
    }
    return findings;
  }

  function scanRawJsonForUnsafeKeys(rawText) {
    const s = String(rawText || '');
    const match = s.match(/"(__proto__|constructor|prototype)"\s*:/i);
    if (match) {
      return { ok: false, key: match[1], message: `Raw JSON contains forbidden prototype pollution key "${match[1]}".` };
    }
    return { ok: true };
  }

  // ---- Stage 1: Understand Natural Language / Manual Request ----
  const KNOWN_LANG_HINTS = [
    ['python', ['python', 'بايثون', 'django', 'fastapi', 'flask', 'pytest']],
    ['typescript', ['typescript', 'تايب سكريبت', 'next.js', 'nextjs']],
    ['javascript', ['javascript', 'جافاسكريبت', 'node.js', 'nodejs', 'react', 'vue']],
    ['sql', ['sql', 'postgres', 'postgresql', 'mysql', 'sqlite', 'قواعد البيانات', 'قاعدة بيانات']],
    ['rust', ['rust', 'cargo', 'راست']],
    ['go', ['golang', ' go ']],
    ['java', ['java', 'spring']],
    ['csharp', ['c#', '.net', 'dotnet']],
    ['php', ['php', 'laravel']],
    ['html', ['html', 'dom']],
    ['css', ['css', 'tailwind']],
  ];

  const KNOWN_FRAMEWORK_HINTS = [
    ['react', ['react']],
    ['nextjs', ['next.js', 'nextjs']],
    ['fastapi', ['fastapi']],
    ['django', ['django']],
    ['flask', ['flask']],
    ['express', ['express']],
    ['postgresql', ['postgres', 'postgresql']],
    ['playwright', ['playwright']],
  ];

  const KNOWN_DOMAIN_HINTS = [
    ['accounting', ['accounting', 'finance', 'financial', 'ledger', 'invoice', 'محاسبة', 'مالية', 'المالية', 'فواتير']],
    ['databases', ['database', 'databases', 'schema', 'sql', 'query optimization', 'قواعد البيانات', 'قاعدة بيانات']],
    ['security', ['security', 'appsec', 'xss', 'audit', 'vulnerability', 'أمن', 'الأمن', 'ثغرات']],
    ['ai-engineering', ['ai', 'machine learning', 'llm', 'ml', 'rag', 'الذكاء الاصطناعي', 'تعلم الآلة']],
    ['testing', ['qa', 'testing', 'test', 'unit test', 'اختبار', 'اختبارات']],
    ['frontend', ['frontend', 'ui', 'ux', 'واجهة', 'واجهات']],
    ['backend', ['backend', 'api', 'microservice', 'خادم', 'واجهة برمجية']],
    ['architecture', ['architect', 'architecture', 'design', 'معمارية', 'هندسة']],
  ];

  function matchesHint(lowerText, keyword) {
    // Arabic / punctuation-rich tokens match directly; ASCII alphanumeric tokens use word boundaries
    if (/^[a-z0-9.+#_-]+$/i.test(keyword)) {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(lowerText);
    }
    return lowerText.includes(keyword.toLowerCase());
  }

  function extractHintsFromPrompt(rawPrompt, templateId) {
    const prompt = safeRedact(String(rawPrompt || '').trim());
    const lower = ' ' + prompt.toLowerCase() + ' ';
    const tpl = templateId ? templates.get(templateId) : null;

    const explicitLanguages = [];
    for (const [lang, keys] of KNOWN_LANG_HINTS) {
      if (keys.some(k => matchesHint(lower, k))) explicitLanguages.push(lang);
    }

    const explicitFrameworks = [];
    for (const [fw, keys] of KNOWN_FRAMEWORK_HINTS) {
      if (keys.some(k => matchesHint(lower, k))) explicitFrameworks.push(fw);
    }

    const explicitDomains = [];
    for (const [dom, keys] of KNOWN_DOMAIN_HINTS) {
      if (keys.some(k => matchesHint(lower, k))) explicitDomains.push(dom);
    }

    // Extract arbitrary custom/unseen specialty words so unseen niches are never forced into a closed list!
    // Look for "specialized in X" / "متخصص في X" / "expert in X" / "في مجال X"
    let extractedSpecialty = '';
    const arMatch = prompt.match(/(?:متخصص[ة]?\s+في|خبير[ة]?\s+في|لتحليل|لـ|في\s+مجال)\s+([^\n.،,]+)/i);
    const enMatch = prompt.match(/(?:specializ(?:ed|ing)\s+in|expert\s+in|focused\s+on|for)\s+([^\n.,]+)/i);
    if (arMatch && arMatch[1]) extractedSpecialty = arMatch[1].trim();
    else if (enMatch && enMatch[1]) extractedSpecialty = enMatch[1].trim();

    if (extractedSpecialty) {
      const asciiSlug = slugify(extractedSpecialty.split(/\s+(?:using|with|في|باستخدام)\s+/i)[0], '');
      if (asciiSlug && !explicitDomains.some(d => asciiSlug.includes(d) || d.includes(asciiSlug))) {
        explicitDomains.push(asciiSlug);
      } else if (!explicitDomains.length) {
        explicitDomains.push('custom-domain');
      }
    }

    // Also extract "using <Lang>" unseen programming language tokens cleanly if not in KNOWN_LANG_HINTS
    const usingLangMatch = prompt.match(/\b(?:using|in)\s+([A-Za-z][A-Za-z0-9+#.-]{1,24})\b/i);
    if (usingLangMatch && usingLangMatch[1]) {
      const langSlug = slugify(usingLangMatch[1], '');
      if (langSlug && !['english', 'arabic', 'general', 'custom'].includes(langSlug) && !explicitLanguages.includes(langSlug) && !explicitDomains.includes(langSlug)) {
        explicitLanguages.push(langSlug);
      }
    }

    // Determine brainType & category flexibly
    let brainType = tpl ? tpl.brainType : 'custom';
    if (!tpl) {
      if (explicitLanguages.length && !explicitDomains.length) brainType = 'language';
      else if (explicitDomains.length) brainType = 'domain';
      else brainType = 'custom';
    }

    const primaryTopic = explicitDomains[0] || explicitLanguages[0] || (extractedSpecialty ? slugify(extractedSpecialty, 'custom') : 'specialist');
    const brainId = `custom.${slugify(primaryTopic, 'specialist')}-${Date.now().toString(36).slice(-4)}`;
    const displayTitle = extractedSpecialty
      ? `Specialist Brain: ${extractedSpecialty.slice(0, 60)}`
      : `${primaryTopic.toUpperCase()} Specialist Brain`;

    const capabilities = tpl ? tpl.defaultCapabilities.slice() : [];
    if (!capabilities.length) {
      if (explicitDomains.includes('security')) capabilities.push('security.audit', 'code.review', 'code.analyze');
      else if (explicitDomains.includes('testing')) capabilities.push('code.test', 'code.review', 'code.analyze');
      else if (explicitDomains.includes('databases')) capabilities.push('database.design', 'code.analyze', 'code.review');
      else if (explicitLanguages.length) capabilities.push('code.analyze', 'code.review', 'code.generate', 'code.explain');
      else capabilities.push('architecture.design', 'code.review', 'code.explain');
    }

    const requiredTools = tpl ? tpl.defaultTools.required.slice() : ['ide-workspace'];
    if (capabilities.includes('code.analyze') && !requiredTools.includes('ast-or-linter')) requiredTools.push('ast-or-linter');
    if (capabilities.includes('code.test') && !requiredTools.includes('test-runner')) requiredTools.push('test-runner');

    const requestedPermissions = tpl
      ? tpl.defaultPermissions.slice()
      : ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'];

    return {
      source: 'deterministic-parser',
      prompt,
      explicitlyRequested: {
        languages: explicitLanguages,
        frameworks: explicitFrameworks,
        domains: explicitDomains,
        customSpecialty: extractedSpecialty || null,
      },
      suggestedFields: {
        brainId,
        name: slugify(primaryTopic + '-brain', 'custom-brain'),
        displayName: displayTitle,
        description: prompt || (tpl ? tpl.description : 'User-requested custom specialist brain.'),
        version: '1.0.0',
        brainType,
        category: tpl ? tpl.category : (explicitDomains[0] || (explicitLanguages.length ? 'language-specialist' : 'custom-specialist')),
        supportedLanguages: explicitLanguages,
        frameworks: explicitFrameworks,
        domains: explicitDomains.length ? explicitDomains : [slugify(extractedSpecialty || primaryTopic, 'custom-domain')],
        skills: [...new Set([...explicitLanguages, ...explicitFrameworks, ...explicitDomains, 'structured-analysis'])],
        capabilities: [...new Set(capabilities)],
        taskTypes: ['analyze', 'review', 'advise'],
        modelRequirements: {
          preferLocal: true,
          allowCloud: false,
          minContextTokens: 4096,
          requiredCapabilities: ['chat'],
          preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
          fallbackPolicy: 'local-only',
        },
        toolRequirements: {
          required: requiredTools,
          optional: tpl ? tpl.defaultTools.optional.slice() : ['static-diagnostics'],
        },
        runtimeRequirements: {
          target: 'browser-sandbox',
          isolationLevel: 'soft-sandbox',
          runtimes: ['browser-js'],
        },
        permissionProfile: {
          permissions: requestedPermissions,
          pathScopes: tpl && Array.isArray(tpl.defaultPathScopes) ? tpl.defaultPathScopes.slice() : [],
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
          required: ['task'],
          properties: {
            task: { type: 'string' },
            context: { type: 'object' },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['summary', 'recommendations'],
          properties: {
            summary: { type: 'string' },
            recommendations: { type: 'array' },
          },
        },
      },
    };
  }

  const EXECUTABLE_KEYS = new Set([
    'eval', 'script', 'rawCode', 'codeBody', 'execFn', 'handler', 'fn', 'functionBody',
  ]);

  function scanExecutableAndUnsafeKeys(value, pathPrefix = 'modelOutput', findings = []) {
    if (typeof value === 'function') {
      findings.push({ field: pathPrefix, code: 'EXECUTABLE_CODE_FORBIDDEN', message: 'Executable functions are strictly forbidden.' });
      return findings;
    }
    if (!value || typeof value !== 'object') return findings;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) scanExecutableAndUnsafeKeys(value[i], `${pathPrefix}[${i}]`, findings);
      return findings;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (UNSAFE_KEYS.has(key)) {
        findings.push({ field: `${pathPrefix}.${key}`, code: 'PROTOTYPE_POLLUTION_KEY', message: `Unsafe prototype key "${key}" rejected.` });
        continue;
      }
      if (EXECUTABLE_KEYS.has(key)) {
        findings.push({ field: `${pathPrefix}.${key}`, code: 'FORBIDDEN_EXECUTABLE_KEY', message: `Forbidden executable key "${key}" rejected.` });
        continue;
      }
      scanExecutableAndUnsafeKeys(value[key], `${pathPrefix}.${key}`, findings);
    }
    return findings;
  }

  function extractJsonFromUntrustedModelText(rawText) {
    const s = String(rawText || '').trim();
    if (!s) return { ok: false, error: 'Model returned empty response.' };
    if (s.length > MAX_MODEL_JSON_BYTES) {
      return { ok: false, error: `Model output exceeds max allowed size (${MAX_MODEL_JSON_BYTES} bytes).` };
    }
    const stripped = s
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    const rawCheck = scanRawJsonForUnsafeKeys(stripped);
    if (!rawCheck.ok) return { ok: false, error: rawCheck.message };
    try {
      const parsed = JSON.parse(stripped);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Model JSON must be a plain object.' };
      }
      // Reject prototype pollution or executable properties anywhere in untrusted model output
      const execFindings = scanExecutableAndUnsafeKeys(parsed, 'modelOutput');
      if (execFindings.length) return { ok: false, error: execFindings[0].message };

      // Strip untrusted privilege/security sections before scanning allowed enrichment fields:
      // LLM output is NEVER authoritative for permissions or security policy.
      const sanitized = safeClone(parsed) || {};
      const ignoredUntrustedFields = [];
      for (const privKey of ['permissionProfile', 'securityRequirements', 'memoryProfile']) {
        if (Object.prototype.hasOwnProperty.call(sanitized, privKey)) {
          ignoredUntrustedFields.push(privKey);
          delete sanitized[privKey];
        }
      }
      const forbidden = scanForbiddenKeys(sanitized, 'modelOutput');
      if (forbidden.length) return { ok: false, error: forbidden[0].message };
      return { ok: true, data: sanitized, ignoredUntrustedFields };
    } catch (err) {
      return { ok: false, error: 'Invalid JSON returned by model: ' + (err && err.message ? err.message : err) };
    }
  }

  async function createBrainDraft(input = {}, options = {}) {
    const spec = typeof input === 'string' ? { prompt: input } : (input && typeof input === 'object' ? input : {});
    const templateId = spec.templateId || options.templateId || null;
    const baseDraft = extractHintsFromPrompt(spec.prompt || spec.description || '', templateId);

    // Apply any explicit manual overrides supplied by the user
    const merged = Object.assign({}, baseDraft.suggestedFields);
    const manualFields = [
      'brainId', 'name', 'displayName', 'description', 'version', 'brainType', 'category',
      'supportedLanguages', 'frameworks', 'domains', 'skills', 'capabilities', 'taskTypes',
      'modelRequirements', 'toolRequirements', 'runtimeRequirements', 'permissionProfile',
      'memoryProfile', 'inputSchema', 'outputSchema', 'qualityRequirements',
    ];
    for (const f of manualFields) {
      if (spec[f] !== undefined) merged[f] = safeClone(spec[f]);
    }

    let modelResult = { usedModel: false, mode: options.useModel ? 'manual-fallback' : 'manual', providerId: null, note: 'Created deterministically via manual/template parser.' };

    if (options.useModel && Forge.models && typeof Forge.models.invoke === 'function') {
      const sanitizedPrompt = Forge.brain.manager && Forge.brain.manager.sanitizeUntrustedInput
        ? Forge.brain.manager.sanitizeUntrustedInput(spec.prompt || '')
        : { framed: String(spec.prompt || '') };
      const allowCloud = Boolean(options.allowCloud) && Boolean(options.cloudConsent);
      const res = await Forge.models.invoke({
        preferLocal: true,
        allowCloud,
        allowCloudFallback: false,
        cloudConsent: allowCloud,
        messages: [
          {
            role: 'system',
            content: 'Generate ONLY a JSON object proposing fields for a Forge Brain contract (displayName, description, category, supportedLanguages, frameworks, domains, skills, capabilities, taskTypes). Never include executable code or auto-grant permissions.',
          },
          { role: 'user', content: sanitizedPrompt.framed },
        ],
      });

      if (res.ok && res.content) {
        const parsed = extractJsonFromUntrustedModelText(res.content);
        if (parsed.ok) {
          // Model NEVER decides permissions or bypasses host policy! Ignore any permissionProfile from LLM unless explicitly opted in & validated later
          const allowedFromModel = ['displayName', 'description', 'category', 'supportedLanguages', 'frameworks', 'domains', 'skills', 'capabilities', 'taskTypes'];
          for (const k of allowedFromModel) {
            if (parsed.data[k] !== undefined && spec[k] === undefined) {
              merged[k] = safeClone(parsed.data[k]);
            }
          }
          modelResult = {
            usedModel: true,
            mode: 'model-assisted',
            providerId: res.providerId,
            modelId: res.modelId,
            ignoredUntrustedFields: parsed.ignoredUntrustedFields || [],
            note: `Draft enriched from ${res.providerId} (${res.modelId}); permissions remain strictly system/user controlled.`,
          };
        } else {
          modelResult = {
            usedModel: false,
            mode: 'manual-fallback',
            providerId: res.providerId,
            note: `Untrusted model JSON rejected (${parsed.error}); fell back to safe deterministic draft.`,
          };
        }
      } else {
        modelResult = {
          usedModel: false,
          mode: 'manual-fallback',
          providerId: res.providerId || null,
          note: `No eligible local model available (${res.error ? res.error.message : 'offline'}); switched cleanly to manual/template draft mode.`,
        };
      }
    }

    return {
      ok: true,
      stage: 'draft',
      templateId,
      explicitlyRequested: baseDraft.explicitlyRequested,
      suggestions: safeClone(merged),
      modelAssistance: modelResult,
      note: 'Suggested fields outside explicitly requested specialties are clearly marked as editable suggestions.',
    };
  }

  // ---- Stage 2: Generate Phase-3 Compatible Brain Contract ----
  function generateBrainContract(draftOrSpec, options = {}) {
    const raw = draftOrSpec && draftOrSpec.suggestions ? draftOrSpec.suggestions : (draftOrSpec || {});
    const clean = safeClone(raw) || {};

    // Ensure extensible brainType or custom category can be registered cleanly if user introduced a new one
    const rawType = String(clean.brainType || 'custom').trim().toLowerCase();
    if (options.autoRegisterType && rawType && !Forge.brain.contract.listBrainTypes().some(t => t.id === rawType)) {
      Forge.brain.contract.registerBrainType(rawType, { label: rawType, description: 'Dynamically added via Brain Factory' });
    }

    // Ensure unseen capabilities can be registered dynamically in Capability System when explicitly requested
    const caps = Array.isArray(clean.capabilities) && clean.capabilities.length ? clean.capabilities : ['code.review'];
    if (options.autoRegisterCapabilities && Forge.brain.capabilities) {
      for (const c of caps) {
        if (!Forge.brain.capabilities.getCapability(c)) {
          Forge.brain.capabilities.registerCapability({
            id: c,
            label: c,
            requiredPermissions: ['file.read'],
            requiredTools: [],
          });
        }
      }
    }

    // Always force default-deny security metadata on generated contracts
    const contract = {
      brainId: String(clean.brainId || `custom.brain-${Date.now().toString(36)}`).trim(),
      name: String(clean.name || slugify(clean.brainId || 'custom-brain')).trim(),
      displayName: safeRedact(clean.displayName || clean.name || 'Custom Specialist Brain').trim(),
      description: safeRedact(clean.description || 'Dynamically generated specialist brain.').trim(),
      version: String(clean.version || '1.0.0').trim(),
      brainType: rawType,
      category: String(clean.category || 'custom').trim(),
      supportedLanguages: Array.isArray(clean.supportedLanguages) ? clean.supportedLanguages.map(s => String(s).trim()).filter(Boolean) : [],
      frameworks: Array.isArray(clean.frameworks) ? clean.frameworks.map(s => String(s).trim()).filter(Boolean) : [],
      domains: Array.isArray(clean.domains) ? clean.domains.map(s => String(s).trim()).filter(Boolean) : [],
      skills: Array.isArray(clean.skills) ? clean.skills.map(s => String(s).trim()).filter(Boolean) : [],
      capabilities: caps.map(s => String(s).trim()).filter(Boolean),
      modelRequirements: Object.assign({
        preferLocal: true,
        allowCloud: false,
        minContextTokens: 4096,
        requiredCapabilities: ['chat'],
        preferredProviders: ['ollama', 'lmstudio', 'openai-local'],
        fallbackPolicy: 'local-only',
      }, clean.modelRequirements || {}),
      toolRequirements: {
        required: Array.isArray(clean.toolRequirements?.required) ? clean.toolRequirements.required.slice() : ['ide-workspace'],
        optional: Array.isArray(clean.toolRequirements?.optional) ? clean.toolRequirements.optional.slice() : [],
        capabilityToolMap: safeClone(clean.toolRequirements?.capabilityToolMap || {}),
      },
      runtimeRequirements: Object.assign({
        target: 'browser-sandbox',
        isolationLevel: 'soft-sandbox',
        runtimes: ['browser-js'],
      }, clean.runtimeRequirements || {}),
      permissionProfile: Object.assign({
        permissions: ['project.read', 'file.read', 'model.invoke', 'memory.read', 'memory.write'],
        pathScopes: [],
        requireConfirmationFor: ['project.delete', 'file.delete', 'external.publish'],
        crossBrainShare: false,
      }, clean.permissionProfile || {}),
      memoryProfile: Object.assign({
        enabled: true,
        scopes: ['identity', 'knowledge', 'workingContext', 'taskHistory', 'preferences'],
        maxEntriesPerScope: 40,
        maxBytes: 32768,
        retentionMs: 7 * 24 * 60 * 60 * 1000,
        allowCrossBrainSharing: false,
      }, clean.memoryProfile || {}),
      inputSchema: clean.inputSchema || { type: 'object', required: ['task'], properties: { task: { type: 'string' } } },
      outputSchema: clean.outputSchema || { type: 'object', required: ['summary', 'recommendations'], properties: { summary: { type: 'string' }, recommendations: { type: 'array' } } },
      taskTypes: Array.isArray(clean.taskTypes) && clean.taskTypes.length ? clean.taskTypes.slice() : ['analyze', 'advise'],
      qualityRequirements: Object.assign({ structuredOutput: true }, clean.qualityRequirements || {}),
      securityRequirements: Object.assign({}, clean.securityRequirements || {}, {
        defaultDeny: true,
        redactSecrets: true,
      }),
      lifecycleConfiguration: Object.assign({
        initTimeoutMs: 5000,
        taskTimeoutMs: 15000,
        maxConcurrentTasks: 1,
        autoRecover: false,
      }, clean.lifecycleConfiguration || {}),
      metadata: Object.assign({}, clean.metadata || {}, {
        createdBy: 'brain-factory',
        phase: 5,
      }),
    };

    return contract;
  }

  // ---- Stage 3: Contract & Capability & Compatibility Validation ----
  function validateBrainDefinition(def, options = {}) {
    const res = Forge.brain.contract.validateBrainContract(def, options);
    const extraErrors = [];

    if (def && typeof def === 'object') {
      const forbidden = scanForbiddenKeys(def, 'definition');
      for (const f of forbidden) extraErrors.push(f);
      if (def.memoryProfile && def.memoryProfile.maxBytes > 1048576) {
        extraErrors.push({
          field: 'memoryProfile.maxBytes',
          code: 'MEMORY_BUDGET_TOO_LARGE',
          message: 'memoryProfile.maxBytes exceeds 1 MB browser sandbox limit.',
        });
      }
      if (!Array.isArray(def.taskTypes) || def.taskTypes.length === 0) {
        extraErrors.push({
          field: 'taskTypes',
          code: 'MISSING_TASK_TYPES',
          message: 'taskTypes must declare at least one supported task type.',
        });
      }
    }

    const errors = [...res.errors, ...extraErrors];
    return {
      valid: errors.length === 0,
      errors,
      warnings: res.warnings,
      normalized: errors.length === 0 ? res.normalized : null,
    };
  }

  function validateBrainCapabilities(def) {
    const caps = Array.isArray(def?.capabilities) ? def.capabilities : [];
    const declaredTools = new Set([...(def?.toolRequirements?.required || []), ...(def?.toolRequirements?.optional || [])]);
    const requestedPerms = new Set(def?.permissionProfile?.permissions || []);
    const report = [];

    for (const capId of caps) {
      const meta = Forge.brain.capabilities ? Forge.brain.capabilities.getCapability(capId) : null;
      const reqTools = meta ? meta.requiredTools : [];
      const reqPerms = meta ? meta.requiredPermissions : [];
      const missingContractTools = reqTools.filter(t => !declaredTools.has(t));
      const missingContractPerms = reqPerms.filter(p => !requestedPerms.has(p));
      const unavailableLiveTools = reqTools.filter(t => Forge.brain.capabilities && !Forge.brain.capabilities.isToolAvailable(t));
      const verified = missingContractTools.length === 0 && missingContractPerms.length === 0;
      report.push({
        capabilityId: capId,
        known: Boolean(meta),
        declared: true,
        verified,
        liveToolsReady: verified && unavailableLiveTools.length === 0,
        missingContractTools,
        missingContractPerms,
        unavailableLiveTools,
      });
    }
    return {
      valid: report.every(r => r.verified),
      allLiveReady: report.every(r => r.liveToolsReady),
      details: report,
    };
  }

  function validateBrainCompatibility(def) {
    const issues = [];
    const rr = def?.runtimeRequirements || {};
    const target = rr.target || 'browser-sandbox';
    const isBrowserRuntime = target === 'browser-sandbox' || target === 'none';
    if (!isBrowserRuntime) {
      issues.push({
        severity: 'warning',
        code: 'EXTERNAL_RUNTIME_REQUIRED',
        message: `Runtime target "${target}" is not active in browser-only sandbox; brain will not reach READY state without an external runtime probe.`,
      });
    }
    if (rr.isolationLevel && rr.isolationLevel !== 'soft-sandbox') {
      issues.push({
        severity: 'warning',
        code: 'ISOLATION_DOWNGRADE_NOTICE',
        message: `Requested isolation "${rr.isolationLevel}" is currently backed only by in-process soft-sandbox in browser runtime.`,
      });
    }
    const mr = def?.modelRequirements || {};
    if (mr.allowCloud && !mr.preferLocal) {
      issues.push({
        severity: 'warning',
        code: 'CLOUD_FIRST_DISCOURAGED',
        message: 'Forge policy strongly prefers local-first models; cloud invocation requires explicit user consent.',
      });
    }
    const capChk = validateBrainCapabilities(def);
    return {
      compatible: issues.every(i => i.severity !== 'error') && capChk.valid,
      issues,
      capabilities: capChk,
    };
  }

  function estimateBrainRequirements(def) {
    const reqTools = def?.toolRequirements?.required || [];
    const unavailableTools = reqTools.filter(t => Forge.brain.capabilities && !Forge.brain.capabilities.isToolAvailable(t));
    const minContextTokens = Number(def?.modelRequirements?.minContextTokens || 4096);
    const maxMemoryBytes = Number(def?.memoryProfile?.maxBytes || 32768);
    const providers = def?.modelRequirements?.preferredProviders || ['ollama', 'lmstudio', 'openai-local'];
    const adapters = Forge.models ? Forge.models.listAdapters() : [];
    const liveLocalModel = providers.some(pid => {
      const a = adapters.find(x => x.providerId === pid);
      return a && a.health && a.health.available;
    });

    return {
      minContextTokens,
      maxMemoryBytes,
      requiredTools: reqTools.slice(),
      unavailableTools,
      preferredProviders: providers.slice(),
      liveLocalModelAvailable: liveLocalModel,
      estimatedBootState: unavailableTools.length === 0 && liveLocalModel ? 'ready-capable' : 'degraded-until-prereqs-met',
    };
  }

  // ---- Stage 4: Independent Security Validation ----
  function validateBrainSecurity(def, options = {}) {
    const blockedReasons = [];
    const warnings = [];
    const hostAllowed = options.hostAllowedPermissions instanceof Set
      ? options.hostAllowedPermissions
      : DEFAULT_HOST_ALLOWED_PERMISSIONS;

    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      return {
        passed: false,
        riskLevel: 'critical',
        blockedReasons: ['Invalid contract object.'],
        warnings: [],
      };
    }

    // 1. No executable properties, functions, or prototype pollution keys anywhere
    const scanFindings = scanForbiddenKeys(def, 'brain');
    for (const f of scanFindings) blockedReasons.push(f.message);

    // 2. Security & Audit flags cannot disable protections
    const sr = def.securityRequirements || {};
    if (sr.defaultDeny === false) {
      blockedReasons.push('securityRequirements.defaultDeny cannot be false; Default-Deny is mandatory.');
    }
    if (sr.disableAudit === true) {
      blockedReasons.push('Disabling Audit Log is strictly forbidden.');
    }
    if (sr.allowSecretsAccess === true) {
      blockedReasons.push('Direct access to API keys or secrets vault is forbidden.');
    }

    // 3. Permission ceiling & Default-Deny check
    const pp = def.permissionProfile || {};
    const perms = Array.isArray(pp.permissions) ? pp.permissions : [];
    if (pp.autoGrant === true || pp.granted === true || (Array.isArray(pp.granted) && pp.granted.length > 0)) {
      blockedReasons.push('Brain definition cannot pre-grant or auto-grant permissions.');
    }
    for (const p of perms) {
      if (HIGH_RISK_PERMISSIONS.has(p) && !hostAllowed.has(p)) {
        blockedReasons.push(`Requested permission "${p}" exceeds host security policy ceiling.`);
      } else if (!hostAllowed.has(p)) {
        blockedReasons.push(`Permission "${p}" is outside host allowed policy.`);
      }
    }

    // 4. Path scopes validation (prevent traversal / sensitive targets)
    const scopes = Array.isArray(pp.pathScopes) ? pp.pathScopes : [];
    for (const sc of scopes) {
      const s = String(sc || '').trim();
      if (!s || /\.\.|^(?:\/|[a-zA-Z]:|\\|~\/)|\.env|secrets?|id_rsa/i.test(s)) {
        blockedReasons.push(`Unsafe pathScope "${s}" rejected by security boundary.`);
      }
    }

    // 5. Cross-brain memory sharing default safety
    if (def.memoryProfile && def.memoryProfile.allowCrossBrainSharing === true && !options.explicitAllowCrossBrainSharing) {
      blockedReasons.push('memoryProfile.allowCrossBrainSharing must default to false.');
    }

    // 6. Embedded secret scan inside strings
    const serialized = JSON.stringify(def);
    if (/(?:AIza[0-9A-Za-z\-_]{15,}|sk-[0-9A-Za-z\-_]{12,}|ghp_[0-9A-Za-z]{20,})/.test(serialized)) {
      blockedReasons.push('Embedded API key or secret token detected inside brain definition.');
    }

    // Advisory risk computation
    let riskLevel = 'low';
    if (blockedReasons.length > 0) riskLevel = 'critical';
    else if (perms.includes('file.write') || perms.includes('project.write')) {
      riskLevel = scopes.length ? 'medium' : 'high';
      if (!scopes.length) {
        warnings.push('Brain requests write access without narrowing pathScopes; user should scope paths before granting permissions.');
      }
    }
    if (def.modelRequirements && def.modelRequirements.allowCloud) {
      if (riskLevel === 'low') riskLevel = 'medium';
      warnings.push('Contract permits cloud models (requires explicit runtime cloudConsent).');
    }

    return {
      passed: blockedReasons.length === 0,
      riskLevel,
      blockedReasons,
      warnings,
      defaultDenyVerified: true,
    };
  }

  // ---- Conflict & Duplication Detection ----
  function jaccardSimilarity(arrA = [], arrB = []) {
    const a = new Set(arrA.map(x => String(x).toLowerCase()));
    const b = new Set(arrB.map(x => String(x).toLowerCase()));
    if (!a.size && !b.size) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    const union = new Set([...a, ...b]).size;
    return union ? inter / union : 0;
  }

  function detectConflicts(def, options = {}) {
    const conflicts = [];
    const advisories = [];
    const existingList = Forge.brain.registry.list({ includeDisabled: true });
    const exactId = Forge.brain.registry.get(def.brainId);

    if (exactId) {
      const vers = exactId.availableVersions || [];
      if (vers.includes(def.version) && !options.allowVersionOverwrite) {
        conflicts.push({
          type: 'DUPLICATE_BRAIN_VERSION',
          severity: 'error',
          message: `Brain "${def.brainId}" version "${def.version}" already exists in Registry.`,
          suggestedResolution: 'Increment SemVer (e.g. 1.0.1) or choose a distinct brainId.',
        });
      } else if (vers.length) {
        const latest = exactId.latestVersion;
        if (Forge.brain.contract.compareSemver(def.version, latest) < 0) {
          advisories.push({
            type: 'VERSION_LOWER_THAN_LATEST',
            severity: 'warning',
            message: `Proposed version "${def.version}" is older than latest registered "${latest}".`,
            suggestedResolution: `Bump version above "${latest}" or use Rollback explicitly.`,
          });
        }
        const prevPerms = new Set(exactId.definition.permissionProfile?.permissions || []);
        const addedPerms = (def.permissionProfile?.permissions || []).filter(p => !prevPerms.has(p));
        if (addedPerms.length) {
          advisories.push({
            type: 'PERMISSION_EXPANSION',
            severity: 'warning',
            message: `New version requests additional permissions: [${addedPerms.join(', ')}]. Independent review required.`,
            suggestedResolution: 'Review added permissions; newly requested permissions remain ungranted by default.',
          });
        }
      }
    }

    // Semantic similarity check (never blocks distinct responsibilities, only warns)
    for (const other of existingList) {
      if (other.brainId === def.brainId) continue;
      const od = other.definition;
      const simLang = jaccardSimilarity(def.supportedLanguages, od.supportedLanguages);
      const simDom = jaccardSimilarity(def.domains, od.domains);
      const simCap = jaccardSimilarity(def.capabilities, od.capabilities);
      const score = (simLang + simDom + simCap) / 3;
      if (score >= 0.65) {
        advisories.push({
          type: 'SIMILAR_EXISTING_BRAIN',
          severity: 'info',
          otherBrainId: other.brainId,
          similarity: Number(score.toFixed(2)),
          message: `Overlaps significantly (${Math.round(score * 100)}%) with existing brain "${other.brainId}" (${od.displayName}). Allowed if responsibilities differ.`,
          suggestedResolution: `Clarify distinct responsibilities in description or combine with "${other.brainId}".`,
        });
      }
    }

    // Requirements availability notice
    const est = estimateBrainRequirements(def);
    if (est.unavailableTools.length) {
      advisories.push({
        type: 'UNAVAILABLE_TOOLS',
        severity: 'warning',
        message: `Required tools currently unavailable in runtime: [${est.unavailableTools.join(', ')}].`,
        suggestedResolution: 'Brain can register safely, but dependent capabilities remain Verified-only until tools are live.',
      });
    }
    if (!est.liveLocalModelAvailable) {
      advisories.push({
        type: 'LOCAL_MODEL_OFFLINE',
        severity: 'info',
        message: 'No live local model is currently connected; brain will initialize in offline/degraded mode until Ollama/LM Studio is running.',
        suggestedResolution: 'Start Ollama or LM Studio locally and run Health Check.',
      });
    }

    return {
      hasBlockingConflicts: conflicts.length > 0,
      conflicts,
      advisories,
    };
  }

  // ---- Stage 5: Pre-Registration Verification Suite (Static vs Live Separated) ----
  async function testBrainDraft(def, options = {}) {
    const val = validateBrainDefinition(def, options);
    const sec = validateBrainSecurity(def, options);
    const compat = validateBrainCompatibility(def);
    const conf = detectConflicts(def, options);
    const est = estimateBrainRequirements(def);

    const offlineChecks = [
      { id: 'contract', label: 'Brain Contract Schema & SemVer', passed: val.valid, details: val.errors.map(e => e.message) },
      { id: 'security', label: 'Independent Security & Default-Deny Audit', passed: sec.passed, details: sec.blockedReasons },
      { id: 'capabilities', label: 'Capability & Tool Declaration Alignment', passed: compat.capabilities.valid, details: compat.capabilities.details.filter(d => !d.verified).map(d => d.capabilityId) },
      { id: 'memory', label: '5-Scope Memory Budget & Isolation Check', passed: Boolean(def?.memoryProfile?.enabled !== false && (def?.memoryProfile?.maxBytes || 32768) <= 1048576), details: [] },
      { id: 'conflicts', label: 'Registry Conflict & Duplicate ID Check', passed: !conf.hasBlockingConflicts, details: conf.conflicts.map(c => c.message) },
    ];

    let modelProbe = { available: false, reason: 'Live model probe skipped (offline mode).' };
    if (!options.skipModelProbe && Forge.models && def?.modelRequirements) {
      modelProbe = await Forge.models.checkRequirementsAvailability(def.modelRequirements, {
        cloudConsent: false,
      });
    }

    const liveChecks = [
      { id: 'tools-live', label: 'Live Required Tools Availability', passed: est.unavailableTools.length === 0, missing: est.unavailableTools },
      { id: 'model-live', label: 'Live Local Model Connectivity', passed: Boolean(modelProbe.available), details: modelProbe.reason || modelProbe.activeProviderId || '' },
      { id: 'runtime-live', label: 'Target Runtime Availability', passed: (def?.runtimeRequirements?.target || 'browser-sandbox') === 'browser-sandbox' || def?.runtimeRequirements?.target === 'none', target: def?.runtimeRequirements?.target },
    ];

    const offlinePassed = offlineChecks.every(c => c.passed);
    const livePassed = liveChecks.every(c => c.passed);

    return {
      offlinePassed,
      livePassed,
      readyForRegistration: offlinePassed,
      readyForExecution: offlinePassed && livePassed,
      offlineChecks,
      liveChecks,
      missingRequirements: [
        ...est.unavailableTools.map(t => `tool:${t}`),
        ...(modelProbe.available ? [] : [`model:${modelProbe.reason || 'local-model-offline'}`]),
      ],
    };
  }

  // ---- Optional Bounded Collaboration with Reference Brains ----
  async function consultReferenceBrains(def, options = {}) {
    if (!options.consultReferenceBrains) return { consulted: false, reports: {} };
    const reports = {};
    // Ensure reference brains exist if requested, WITHOUT sharing raw memory or escalating permissions
    if (Forge.brain.reference) Forge.brain.reference.registerAll();

    const architectView = Forge.brain.registry.get('core.architect');
    if (architectView) {
      reports.architect = {
        brainId: 'core.architect',
        scopeAssessment: `Reviewed "${def.brainId}" (${def.brainType}/${def.category}) with ${def.capabilities.length} capability(s).`,
        recommendedBoundaries: def.permissionProfile?.pathScopes?.length ? def.permissionProfile.pathScopes : ['read-only-or-explicit-scopes'],
      };
    }

    const securityView = Forge.brain.registry.get('spec.security');
    if (securityView) {
      const secRes = validateBrainSecurity(def, options);
      reports.security = {
        brainId: 'spec.security',
        riskLevel: secRes.riskLevel,
        passed: secRes.passed,
        findings: [...secRes.blockedReasons, ...secRes.warnings],
      };
    }

    const qaView = Forge.brain.registry.get('spec.qa');
    if (qaView) {
      reports.qa = {
        brainId: 'spec.qa',
        executedInRuntime: false,
        authoredAssertions: [
          `Verify "${def.brainId}" rejects unauthorized file writes before explicit permission grant.`,
          `Verify "${def.brainId}" validates inputSchema required fields [${(def.inputSchema?.required || []).join(', ')}].`,
        ],
      };
    }

    const reviewerView = Forge.brain.registry.get('spec.reviewer');
    if (reviewerView) {
      const issues = [];
      if (!def.description || def.description.length < 12) issues.push('Description is brief; expand responsibilities for clarity.');
      if (!def.supportedLanguages?.length && !def.domains?.length) issues.push('Add at least one domain or supported language tag.');
      reports.reviewer = {
        brainId: 'spec.reviewer',
        maintainabilityOk: issues.length === 0,
        issues,
      };
    }

    return { consulted: true, reports };
  }

  // ---- Stage 6: Preview Preparation & Editing ----
  async function prepareBrainRegistration(draftOrSpec, options = {}) {
    const contract = (draftOrSpec && draftOrSpec.brainId && draftOrSpec.permissionProfile && !draftOrSpec.suggestions)
      ? safeClone(draftOrSpec)
      : generateBrainContract(draftOrSpec, options);

    const validation = validateBrainDefinition(contract, options);
    const security = validateBrainSecurity(contract, options);
    const compatibility = validateBrainCompatibility(contract);
    const estimation = estimateBrainRequirements(contract);
    const conflicts = detectConflicts(contract, options);
    const testReport = await testBrainDraft(contract, options);
    const referenceAdvice = await consultReferenceBrains(contract, options);

    const existing = Forge.brain.registry.get(contract.brainId);
    const versionDiff = existing ? diffDefinitions(existing.definition, contract) : null;

    const previewId = 'prev_' + (++previewSeq);
    const record = {
      previewId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      requiresUserApproval: true,
      approved: false,
      cancelled: false,
      definition: validation.normalized || contract,
      validation,
      security,
      compatibility,
      estimation,
      conflicts,
      testReport,
      referenceAdvice,
      versionDiff,
      readyToApprove: validation.valid && security.passed && !conflicts.hasBlockingConflicts,
    };

    previews.set(previewId, record);
    Forge.events.emit('brain:factory-preview', {
      previewId,
      brainId: record.definition.brainId,
      readyToApprove: record.readyToApprove,
    });
    return safeClone(record);
  }

  async function updatePreviewDefinition(previewId, patch = {}, options = {}) {
    const prev = previews.get(String(previewId || ''));
    if (!prev || prev.cancelled) {
      return { ok: false, error: 'Preview session not found or cancelled.' };
    }
    const secScan = scanForbiddenKeys(patch, 'patch');
    if (secScan.length) {
      return { ok: false, error: secScan[0].message };
    }
    const merged = Object.assign({}, safeClone(prev.definition), safeClone(patch));
    const refreshed = await prepareBrainRegistration(merged, options);
    // Preserve previewId cleanly so caller keeps same handle
    previews.delete(refreshed.previewId);
    refreshed.previewId = prev.previewId;
    previews.set(prev.previewId, refreshed);
    return { ok: true, preview: safeClone(refreshed) };
  }

  function cancelPreview(previewId) {
    const prev = previews.get(String(previewId || ''));
    if (!prev) return { ok: false, error: 'Preview session not found.' };
    prev.cancelled = true;
    previews.delete(prev.previewId);
    recordFactoryAudit('cancel-preview', prev.definition.brainId, 'deny', 'User cancelled brain registration preview.');
    return { ok: true, cancelled: true, previewId: prev.previewId };
  }

  // ---- Stage 7: Approved Registration (NEVER auto-grants permissions, NEVER silent) ----
  async function registerGeneratedBrain(previewIdOrDef, options = {}) {
    let preview = null;
    let candidateDef = null;

    if (typeof previewIdOrDef === 'string') {
      preview = previews.get(previewIdOrDef);
      if (!preview || preview.cancelled) {
        return { ok: false, error: 'Preview session not found or already cancelled.' };
      }
      candidateDef = preview.definition;
    } else if (previewIdOrDef && typeof previewIdOrDef === 'object') {
      candidateDef = previewIdOrDef.definition || previewIdOrDef;
    } else {
      return { ok: false, error: 'Preview ID or definition is required.' };
    }

    // Mandatory explicit user confirmation (no silent registration!)
    const askConfirm = typeof options.confirmFn === 'function' ? options.confirmFn : root.confirm;
    let approved = false;
    if (typeof options.confirmFn === 'function') {
      approved = Boolean(options.confirmFn(`Register brain "${candidateDef.displayName}" (${candidateDef.brainId} v${candidateDef.version}) with Default-Deny permissions?`));
    } else if (options.userApproved === true) {
      approved = true;
    } else if (typeof askConfirm === 'function') {
      approved = Boolean(askConfirm(`Register brain "${candidateDef.displayName}" (${candidateDef.brainId} v${candidateDef.version}) with Default-Deny permissions?`));
    }

    if (!approved) {
      recordFactoryAudit('register-brain', candidateDef.brainId, 'deny', 'User declined registration.');
      return { ok: false, cancelled: true, error: 'Registration cancelled: explicit user approval required.' };
    }

    // Final validation & independent security verification right before registering
    const val = validateBrainDefinition(candidateDef, options);
    if (!val.valid) {
      return { ok: false, error: 'Contract validation failed: ' + val.errors.map(e => e.message).join('; '), validation: val };
    }
    const sec = validateBrainSecurity(val.normalized, options);
    if (!sec.passed) {
      recordFactoryAudit('register-brain', val.normalized.brainId, 'deny', sec.blockedReasons.join('; '));
      return { ok: false, error: 'Security validation blocked registration: ' + sec.blockedReasons.join('; '), security: sec };
    }

    const norm = val.normalized;

    // Register open-ended metadata tags cleanly (never grants permissions)
    if (Forge.brain.capabilities && typeof Forge.brain.capabilities.registerMetadata === 'function') {
      for (const l of norm.supportedLanguages) Forge.brain.capabilities.registerMetadata('languages', l);
      for (const fw of norm.frameworks) Forge.brain.capabilities.registerMetadata('frameworks', fw);
      for (const dom of norm.domains) Forge.brain.capabilities.registerMetadata('domains', dom);
      for (const sk of norm.skills) Forge.brain.capabilities.registerMetadata('skills', sk);
    }

    // Register via original Brain Registry (which sets Default-Deny permission profile & isolated memory)
    const view = Forge.brain.registry.register(norm, {
      allowOverwrite: Boolean(options.allowVersionOverwrite),
      skipPersist: Boolean(options.skipPersist),
    });

    // Guarantee zero implicit permission grants
    Forge.brain.permissions.revokeAll(norm.brainId, { actor: 'brain-factory-default-deny' });

    // Initialize lifecycle & run health check (never runs arbitrary brain code!)
    const initStatus = await Forge.brain.manager.initialize(norm.brainId, {
      skipModelProbe: options.skipModelProbe !== false,
    });
    const health = await Forge.brain.manager.healthCheck(norm.brainId, {
      skipModelProbe: options.skipModelProbe !== false,
    });

    appendVersionEvent(norm.brainId, {
      action: 'register',
      version: norm.version,
      riskLevel: sec.riskLevel,
      requestedPermissions: norm.permissionProfile.permissions.slice(),
      note: options.versionNote || 'Registered via Brain Factory with Default-Deny.',
    });

    if (preview) {
      preview.approved = true;
      previews.delete(preview.previewId);
    }

    recordFactoryAudit('register-brain', norm.brainId, 'allow', `Registered v${norm.version} safely under Default-Deny.`);
    Forge.events.emit('brain:factory-registered', { brainId: norm.brainId, version: norm.version });

    return {
      ok: true,
      registered: view,
      lifecycle: initStatus,
      health,
      defaultDeny: Forge.brain.permissions.getGrantedPermissions(norm.brainId).length === 0,
    };
  }

  // ---- Brain Versioning, Comparison & Rollback ----
  const TRACKED_DIFF_FIELDS = [
    'displayName', 'description', 'brainType', 'category',
    'supportedLanguages', 'frameworks', 'domains', 'skills',
    'capabilities', 'taskTypes', 'modelRequirements', 'toolRequirements',
    'runtimeRequirements', 'permissionProfile', 'memoryProfile',
    'inputSchema', 'outputSchema',
  ];
  const SENSITIVE_DIFF_FIELDS = new Set([
    'permissionProfile', 'capabilities', 'skills', 'modelRequirements', 'runtimeRequirements', 'toolRequirements',
  ]);

  function diffDefinitions(defA, defB) {
    const changes = [];
    const sensitiveChanges = [];
    for (const field of TRACKED_DIFF_FIELDS) {
      const aJson = JSON.stringify(defA?.[field] ?? null);
      const bJson = JSON.stringify(defB?.[field] ?? null);
      if (aJson !== bJson) {
        const entry = {
          field,
          before: safeClone(defA?.[field] ?? null),
          after: safeClone(defB?.[field] ?? null),
          sensitive: SENSITIVE_DIFF_FIELDS.has(field),
        };
        changes.push(entry);
        if (entry.sensitive) sensitiveChanges.push(field);
      }
    }
    return {
      identical: changes.length === 0,
      changes,
      sensitiveChanges,
      requiresSecurityReview: sensitiveChanges.includes('permissionProfile') || sensitiveChanges.includes('capabilities'),
    };
  }

  function compareBrainVersions(brainId, versionA, versionB) {
    const id = String(brainId || '').trim();
    const viewA = Forge.brain.registry.get(id, versionA);
    const viewB = Forge.brain.registry.get(id, versionB);
    if (!viewA || !viewB) {
      return { ok: false, error: `Both versions (${versionA}, ${versionB}) must exist for "${id}".` };
    }
    const diff = diffDefinitions(viewA.definition, viewB.definition);
    return {
      ok: true,
      brainId: id,
      fromVersion: viewA.version,
      toVersion: viewB.version,
      ...diff,
    };
  }

  async function createBrainVersion(brainId, updates = {}, options = {}) {
    const id = String(brainId || '').trim();
    const currentView = Forge.brain.registry.get(id);
    if (!currentView) {
      return { ok: false, error: `Brain "${id}" is not registered.` };
    }

    // Refuse live modification if tasks are actively executing
    try {
      const st = Forge.brain.manager.getStatus(id);
      if (st && st.activeTasks > 0) {
        return { ok: false, error: `Cannot update "${id}" while ${st.activeTasks} task(s) are currently running.` };
      }
    } catch {}

    const secScan = scanForbiddenKeys(updates, 'versionUpdates');
    if (secScan.length) return { ok: false, error: secScan[0].message };

    const nextDef = Object.assign({}, safeClone(currentView.definition), safeClone(updates), { brainId: id });
    if (!updates.version || updates.version === currentView.version) {
      // Auto-bump patch SemVer if caller didn't provide an explicit higher SemVer
      const parts = currentView.version.split('-')[0].split('.').map(Number);
      nextDef.version = `${parts[0] || 1}.${parts[1] || 0}.${(parts[2] || 0) + 1}`;
    }

    if (Forge.brain.registry.getVersions(id).includes(nextDef.version)) {
      return { ok: false, error: `Version "${nextDef.version}" already exists for "${id}".` };
    }

    const diff = diffDefinitions(currentView.definition, nextDef);
    const val = validateBrainDefinition(nextDef, options);
    if (!val.valid) {
      return { ok: false, error: val.errors.map(e => e.message).join('; '), validation: val };
    }
    const sec = validateBrainSecurity(val.normalized, options);
    if (!sec.passed) {
      return { ok: false, error: sec.blockedReasons.join('; '), security: sec };
    }

    // Explicit approval required (especially for permission/capability/skill changes)
    const askConfirm = typeof options.confirmFn === 'function' ? options.confirmFn : root.confirm;
    let approved = false;
    if (typeof options.confirmFn === 'function') {
      approved = Boolean(options.confirmFn(`Create version "${nextDef.version}" of "${id}"? Sensitive fields changed: [${diff.sensitiveChanges.join(', ') || 'none'}]`));
    } else if (options.userApproved === true) {
      approved = true;
    } else if (typeof askConfirm === 'function') {
      approved = Boolean(askConfirm(`Create version "${nextDef.version}" of "${id}"?`));
    }
    if (!approved) {
      return { ok: false, cancelled: true, error: 'Version creation declined by user.' };
    }

    const regView = Forge.brain.registry.register(val.normalized);
    // Any permissionProfile change resets granted permissions to Default-Deny pending fresh user review
    if (diff.sensitiveChanges.includes('permissionProfile')) {
      Forge.brain.permissions.revokeAll(id, { actor: 'version-security-review' });
    }
    // Unpin if previously pinned so new version becomes active unless user chooses to pin older
    if (currentView.pinnedVersion) {
      Forge.brain.registry.pinVersion(id, null);
    }

    await Forge.brain.manager.initialize(id, { skipModelProbe: options.skipModelProbe !== false });
    appendVersionEvent(id, {
      action: 'create-version',
      fromVersion: currentView.version,
      version: val.normalized.version,
      sensitiveChanges: diff.sensitiveChanges.slice(),
      changesCount: diff.changes.length,
    });
    recordFactoryAudit('create-version', id, 'allow', `Created version ${val.normalized.version} (previous versions preserved).`);
    return {
      ok: true,
      brainId: id,
      previousVersion: currentView.version,
      newVersion: val.normalized.version,
      diff,
      view: regView,
    };
  }

  async function rollbackBrainVersion(brainId, targetVersion, options = {}) {
    const id = String(brainId || '').trim();
    const targetVer = String(targetVersion || '').trim();
    const versions = Forge.brain.registry.getVersions(id);
    if (!versions.length) return { ok: false, error: `Brain "${id}" not found.` };
    if (!versions.includes(targetVer)) return { ok: false, error: `Target version "${targetVer}" not found for "${id}".` };

    try {
      const st = Forge.brain.manager.getStatus(id);
      if (st && st.activeTasks > 0) {
        return { ok: false, error: `Cannot rollback "${id}" while ${st.activeTasks} task(s) are running.` };
      }
    } catch {}

    const activeView = Forge.brain.registry.get(id);
    const targetView = Forge.brain.registry.get(id, targetVer);
    const diff = diffDefinitions(activeView.definition, targetView.definition);

    const askConfirm = typeof options.confirmFn === 'function' ? options.confirmFn : root.confirm;
    let approved = false;
    if (typeof options.confirmFn === 'function') {
      approved = Boolean(options.confirmFn(`Rollback "${id}" from v${activeView.version} to v${targetVer}? Previous versions will be preserved.`));
    } else if (options.userApproved === true) {
      approved = true;
    } else if (typeof askConfirm === 'function') {
      approved = Boolean(askConfirm(`Rollback "${id}" from v${activeView.version} to v${targetVer}?`));
    }
    if (!approved) {
      return { ok: false, cancelled: true, error: 'Rollback declined by user.' };
    }

    const pinRes = Forge.brain.registry.pinVersion(id, targetVer);
    if (!pinRes.ok) return pinRes;

    // Re-register requested permission profile for rolled-back version under Default-Deny
    Forge.brain.permissions.registerRequestedProfile(id, targetView.definition.permissionProfile);
    if (diff.sensitiveChanges.includes('permissionProfile')) {
      Forge.brain.permissions.revokeAll(id, { actor: 'rollback-security-review' });
    }

    await Forge.brain.manager.reset(id, { skipModelProbe: options.skipModelProbe !== false });
    appendVersionEvent(id, {
      action: 'rollback',
      fromVersion: activeView.version,
      version: targetVer,
      sensitiveChanges: diff.sensitiveChanges.slice(),
    });
    recordFactoryAudit('rollback-version', id, 'allow', `Rolled back from v${activeView.version} to v${targetVer}.`);
    Forge.events.emit('brain:version-rolled-back', { brainId: id, fromVersion: activeView.version, toVersion: targetVer });

    return {
      ok: true,
      brainId: id,
      fromVersion: activeView.version,
      activeVersion: targetVer,
      preservedVersions: Forge.brain.registry.getVersions(id),
      diff,
    };
  }

  // ---- Safe JSON Export & Untrusted Import ----
  function exportBrainDefinition(brainId, version) {
    const view = Forge.brain.registry.get(String(brainId || '').trim(), version);
    if (!view) return { ok: false, error: `Brain "${brainId}"${version ? ' v' + version : ''} not found.` };

    const cleanDef = safeClone(view.definition);
    const json = safeRedact(JSON.stringify({
      schema: 'forge.brain.definition/v1',
      exportedAt: new Date().toISOString(),
      definition: cleanDef,
    }, null, 2));

    return {
      ok: true,
      brainId: view.brainId,
      version: view.version,
      fileName: `${slugify(view.brainId)}-v${view.version}.brain.json`,
      json,
      payload: JSON.parse(json),
    };
  }

  async function importBrainDefinition(rawInput, options = {}) {
    let rawStr = '';
    if (typeof rawInput === 'string') {
      rawStr = rawInput;
    } else if (rawInput && typeof rawInput === 'object') {
      rawStr = JSON.stringify(rawInput);
    } else {
      return { ok: false, error: 'Import payload must be a JSON string or object.' };
    }

    if (rawStr.length > MAX_IMPORT_BYTES) {
      recordFactoryAudit('import-brain', '', 'deny', `Rejected oversized JSON (${rawStr.length} bytes > ${MAX_IMPORT_BYTES}).`);
      return { ok: false, error: `Import file too large (${rawStr.length} bytes; max allowed ${MAX_IMPORT_BYTES}).` };
    }

    const unsafeRaw = scanRawJsonForUnsafeKeys(rawStr);
    if (!unsafeRaw.ok) {
      recordFactoryAudit('import-brain', '', 'deny', unsafeRaw.message);
      return { ok: false, error: unsafeRaw.message };
    }

    let parsed;
    try {
      parsed = JSON.parse(rawStr);
    } catch (err) {
      return { ok: false, error: 'Invalid JSON format: ' + (err && err.message ? err.message : err) };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Imported JSON must represent an object.' };
    }

    const scanTop = scanForbiddenKeys(parsed, 'import');
    if (scanTop.length) {
      recordFactoryAudit('import-brain', '', 'deny', scanTop[0].message);
      return { ok: false, error: scanTop[0].message };
    }

    // Reject explicit embedded secret fields
    const candidate = parsed.definition && typeof parsed.definition === 'object' ? parsed.definition : parsed;
    if (candidate.apiKey || candidate.secret || candidate.token || parsed.apiKey) {
      recordFactoryAudit('import-brain', candidate.brainId || '', 'deny', 'Rejected import containing credential/secret keys.');
      return { ok: false, error: 'Imported brain definitions cannot contain apiKey, secret, or token fields.' };
    }

    // Strip any attempt to smuggle pre-granted permissions
    const cleanCandidate = safeClone(candidate);
    if (cleanCandidate.permissionProfile) {
      delete cleanCandidate.permissionProfile.granted;
      delete cleanCandidate.permissionProfile.autoGrant;
    }

    // Never auto-register! Always prepare a staged preview requiring explicit user confirmation.
    const preview = await prepareBrainRegistration(cleanCandidate, Object.assign({}, options, { skipModelProbe: true }));
    recordFactoryAudit('import-brain', preview.definition.brainId, preview.readyToApprove ? 'allow' : 'deny', 'Imported into staged preview (not auto-registered).');

    return {
      ok: preview.validation.valid && preview.security.passed,
      imported: false,
      stagedForApproval: true,
      preview,
      error: !preview.validation.valid
        ? preview.validation.errors.map(e => e.message).join('; ')
        : !preview.security.passed
          ? preview.security.blockedReasons.join('; ')
          : null,
    };
  }

  function getFactoryStatus() {
    const allBrains = Forge.brain.registry.list({ includeDisabled: true });
    const factoryCreated = allBrains.filter(b => b.definition.metadata && b.definition.metadata.createdBy === 'brain-factory');
    const adapters = Forge.models ? Forge.models.listAdapters() : [];
    const localConnected = adapters.filter(a => a.adapterType === 'local' && a.health && a.health.available).map(a => a.providerId);
    const meta = Forge.brain.capabilities && typeof Forge.brain.capabilities.listMetadata === 'function'
      ? Forge.brain.capabilities.listMetadata()
      : { languages: [], frameworks: [], domains: [], skills: [] };

    return {
      totalRegisteredBrains: allBrains.length,
      factoryCreatedBrains: factoryCreated.length,
      templatesCount: templates.size,
      pendingPreviewsCount: previews.size,
      trackedVersionHistories: versionHistory.size,
      metadataCounts: {
        languages: meta.languages.length,
        frameworks: meta.frameworks.length,
        domains: meta.domains.length,
        skills: meta.skills.length,
      },
      localModelsConnected: localConnected,
    };
  }

  Forge.brain.factory = {
    createBrainDraft,
    generateBrainContract,
    validateBrainDefinition,
    validateBrainSecurity,
    validateBrainCapabilities,
    validateBrainCompatibility,
    estimateBrainRequirements,
    detectConflicts,
    testBrainDraft,
    consultReferenceBrains,
    prepareBrainRegistration,
    updatePreviewDefinition,
    getPreview: id => (previews.has(id) ? safeClone(previews.get(id)) : null),
    cancelPreview,
    registerGeneratedBrain,
    createBrainVersion,
    compareBrainVersions,
    rollbackBrainVersion,
    getVersionHistory,
    exportBrainDefinition,
    importBrainDefinition,
    listTemplates,
    getTemplate,
    saveTemplate,
    deleteTemplate,
    getFactoryStatus,
  };

  Forge.modules.register('brain/brain-factory', {
    layer: 'brain',
    responsibility: 'Dynamic Brain Factory: NL/manual/template brain creation, security audit, SemVer versioning/rollback, conflict checks, and safe JSON import/export',
    exports: ['Forge.brain.factory'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
