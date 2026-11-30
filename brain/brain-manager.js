// brain/brain-manager.js
// Brain Lifecycle State Machine, Isolated Execution Context, Bounded Concurrency Guard,
// Observability & Diagnostics API, and Authorized Project/IDE Workspace Bridge.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/brain-manager.js');

  const STATES = Object.freeze({
    REGISTERED: 'registered',
    VALIDATED: 'validated',
    INITIALIZED: 'initialized',
    READY: 'ready',
    BUSY: 'busy',
    PAUSED: 'paused',
    DEGRADED: 'degraded',
    FAILED: 'failed',
    DISABLED: 'disabled',
    DISPOSED: 'disposed',
  });

  const ALLOWED_TRANSITIONS = {
    registered: ['validated', 'disabled', 'disposed', 'failed'],
    validated: ['initialized', 'disabled', 'disposed', 'failed'],
    initialized: ['ready', 'degraded', 'failed', 'disabled', 'disposed'],
    ready: ['busy', 'paused', 'degraded', 'failed', 'disabled', 'disposed'],
    busy: ['ready', 'paused', 'degraded', 'failed', 'disabled', 'disposed'],
    paused: ['ready', 'degraded', 'failed', 'disabled', 'disposed'],
    degraded: ['ready', 'initialized', 'failed', 'disabled', 'disposed'],
    failed: ['initialized', 'disabled', 'disposed'],
    disabled: ['initialized', 'disposed'],
    disposed: ['initialized'],
  };

  // Extensible runtime probes (local browser-sandbox + optional future external runtimes)
  const runtimeProbes = new Map([
    ['browser-sandbox', async () => ({ available: true, runtime: 'browser-sandbox', osIsolated: false })],
    ['none', async () => ({ available: true, runtime: 'none', osIsolated: false })],
  ]);

  // brainId -> lifecycle instance
  const instances = new Map();

  function registerRuntimeProbe(targetName, probeFn) {
    if (typeof probeFn !== 'function') {
      throw new Forge.errors.ForgeError('INVALID_RUNTIME_PROBE', 'Runtime probe must be a function.');
    }
    runtimeProbes.set(String(targetName).trim(), probeFn);
  }

  function safeRedact(str) {
    try {
      return Forge.security.redactSecrets(String(str ?? ''));
    } catch {
      return String(str ?? '');
    }
  }

  function ensureInstance(brainId) {
    const view = Forge.brain.registry.get(brainId);
    if (!view) {
      throw new Forge.errors.ForgeError('BRAIN_NOT_REGISTERED', `Brain "${brainId}" is not registered.`);
    }
    let inst = instances.get(brainId);
    if (!inst) {
      inst = {
        brainId,
        version: view.version,
        state: view.disabled ? STATES.DISABLED : STATES.VALIDATED,
        lastActivity: Date.now(),
        lastError: null,
        initDurationMs: null,
        runtimeAvailable: false,
        modelAvailable: false,
        healthStatus: 'unknown',
        activeTasks: 0,
        maxConcurrentTasks: view.definition.lifecycleConfiguration?.maxConcurrentTasks || 2,
        isolationBoundary: Forge.brain.permissions.getIsolationBoundary(
          brainId,
          view.definition.runtimeRequirements?.isolationLevel || 'soft-sandbox'
        ),
        context: null,
      };
      instances.set(brainId, inst);
    }
    return { inst, view };
  }

  function transitionState(inst, nextState, reason = '') {
    const allowed = ALLOWED_TRANSITIONS[inst.state] || [];
    if (inst.state === nextState) return inst.state;
    if (!allowed.includes(nextState)) {
      throw new Forge.errors.ForgeError(
        'INVALID_LIFECYCLE_TRANSITION',
        `Illegal lifecycle transition for "${inst.brainId}": ${inst.state} -> ${nextState}.`,
        { context: { brainId: inst.brainId, from: inst.state, to: nextState, reason } }
      );
    }
    inst.state = nextState;
    inst.lastActivity = Date.now();
    return nextState;
  }

  function createIsolatedContext(brainId, view) {
    const mem = Forge.brain.memory;
    return Object.freeze({
      brainId,
      version: view.version,
      boundary: Forge.brain.permissions.getIsolationBoundary(
        brainId,
        view.definition.runtimeRequirements?.isolationLevel || 'soft-sandbox'
      ),
      memory: Object.freeze({
        read: (scope, key) => mem.read(brainId, scope, key, { callerBrainId: brainId }),
        write: (scope, key, val, opts = {}) => mem.write(brainId, scope, key, val, Object.assign({}, opts, { callerBrainId: brainId })),
        readScope: scope => mem.readScope(brainId, scope, { callerBrainId: brainId }),
      }),
      project: Object.freeze({
        listFiles: () => projectBridge.listFiles(brainId),
        readFile: p => projectBridge.readFile(brainId, p),
        writeFile: (p, content, opts = {}) => projectBridge.writeFile(brainId, p, content, opts),
        deleteFile: (p, opts = {}) => projectBridge.deleteFile(brainId, p, opts),
      }),
      model: Object.freeze({
        invoke: req => Forge.models.invoke(Object.assign({}, req, { brainId })),
      }),
    });
  }

  async function evaluatePrerequisites(view, opts = {}) {
    const def = view.definition;
    // 1. Runtime check
    const target = def.runtimeRequirements?.target || 'browser-sandbox';
    const probe = opts.runtimeProbe || runtimeProbes.get(target);
    let runtimeRes = { available: false, error: `No runtime handler registered for "${target}"` };
    if (probe) {
      try {
        runtimeRes = await probe(def.runtimeRequirements);
      } catch (err) {
        runtimeRes = { available: false, error: safeRedact(err && err.message ? err.message : err) };
      }
    }

    // 2. Tools check
    const reqTools = def.toolRequirements?.required || [];
    const missingTools = reqTools.filter(t => Forge.brain.capabilities && !Forge.brain.capabilities.isToolAvailable(t));

    // 3. Model check (skipped ONLY if brain explicitly sets requiresModel === false)
    let modelRes = { available: true, activeProviderId: null };
    if (def.modelRequirements && def.modelRequirements.required !== false) {
      if (opts.skipModelProbe) {
        modelRes = { available: false, reason: 'Model availability probe deferred.' };
      } else {
        modelRes = await Forge.models.checkRequirementsAvailability(def.modelRequirements, opts);
      }
    }

    return {
      runtimeAvailable: Boolean(runtimeRes && runtimeRes.available),
      runtimeError: runtimeRes && !runtimeRes.available ? (runtimeRes.error || 'Runtime unavailable') : null,
      toolsAvailable: missingTools.length === 0,
      missingTools,
      modelAvailable: Boolean(modelRes && modelRes.available),
      modelReason: modelRes && !modelRes.available ? (modelRes.reason || 'Model unavailable') : null,
      activeProviderId: modelRes && modelRes.activeProviderId ? modelRes.activeProviderId : null,
    };
  }

  async function initialize(brainId, opts = {}) {
    const { inst, view } = ensureInstance(brainId);
    if (view.disabled) {
      inst.state = STATES.DISABLED;
      throw new Forge.errors.ForgeError('BRAIN_DISABLED', `Cannot initialize disabled brain "${brainId}".`);
    }
    if (!view.validated) {
      transitionState(inst, STATES.FAILED, 'contract-not-validated');
      throw new Forge.errors.ForgeError('BRAIN_NOT_VALIDATED', `Brain "${brainId}" contract is not validated.`);
    }

    const t0 = Date.now();
    try {
      const prereq = await evaluatePrerequisites(view, opts);
      inst.runtimeAvailable = prereq.runtimeAvailable;
      inst.modelAvailable = prereq.modelAvailable;
      inst.context = createIsolatedContext(brainId, view);
      inst.maxConcurrentTasks = view.definition.lifecycleConfiguration?.maxConcurrentTasks || 2;

      // Allow transitioning cleanly from validated/failed/disabled/disposed to initialized
      if (inst.state !== STATES.INITIALIZED) {
        transitionState(inst, STATES.INITIALIZED, 'initialize');
      }
      inst.initDurationMs = Date.now() - t0;
      inst.lastError = null;
      inst.healthStatus = prereq.runtimeAvailable && prereq.toolsAvailable && prereq.modelAvailable ? 'healthy' : 'degraded';

      Forge.events.emit('brain:initialized', {
        brainId,
        version: view.version,
        initDurationMs: inst.initDurationMs,
        prereq,
      });

      return getStatus(brainId);
    } catch (err) {
      const fe = Forge.errors.record(err, 'BRAIN_INIT_ERROR', { brainId });
      inst.lastError = { code: fe.code, message: safeRedact(fe.message), at: fe.timestamp };
      inst.healthStatus = 'unhealthy';
      try { transitionState(inst, STATES.FAILED, fe.code); } catch {}
      Forge.events.emit('brain:failed', { brainId, code: fe.code, message: safeRedact(fe.message) });
      throw fe;
    }
  }

  async function activate(brainId, opts = {}) {
    let { inst, view } = ensureInstance(brainId);
    if (view.disabled || inst.state === STATES.DISABLED) {
      throw new Forge.errors.ForgeError('BRAIN_DISABLED', `Cannot activate disabled brain "${brainId}".`);
    }
    if (inst.state === STATES.REGISTERED || inst.state === STATES.VALIDATED || inst.state === STATES.DISPOSED) {
      await initialize(brainId, opts);
      ({ inst, view } = ensureInstance(brainId));
    }

    const prereq = await evaluatePrerequisites(view, opts);
    inst.runtimeAvailable = prereq.runtimeAvailable;
    inst.modelAvailable = prereq.modelAvailable;

    if (!prereq.runtimeAvailable || !prereq.toolsAvailable || (!prereq.modelAvailable && !opts.allowDegraded)) {
      const reasons = [];
      if (!prereq.runtimeAvailable) reasons.push(prereq.runtimeError || 'runtime unavailable');
      if (!prereq.toolsAvailable) reasons.push('missing tools: ' + prereq.missingTools.join(', '));
      if (!prereq.modelAvailable) reasons.push(prereq.modelReason || 'model unavailable');

      const msg = `Brain "${brainId}" refused READY state: ${reasons.join('; ')}`;
      const fe = Forge.errors.record(new Error(msg), 'BRAIN_PREREQUISITE_UNAVAILABLE', { brainId });
      inst.lastError = { code: fe.code, message: safeRedact(fe.message), at: fe.timestamp };
      inst.healthStatus = 'unhealthy';
      transitionState(inst, prereq.runtimeAvailable ? STATES.DEGRADED : STATES.FAILED, fe.code);
      if (inst.state === STATES.FAILED) {
        Forge.events.emit('brain:failed', { brainId, code: fe.code, message: safeRedact(fe.message) });
      }
      return { ok: false, status: getStatus(brainId), error: inst.lastError };
    }

    transitionState(inst, prereq.modelAvailable ? STATES.READY : STATES.DEGRADED, 'activate');
    inst.lastError = null;
    inst.healthStatus = inst.state === STATES.READY ? 'healthy' : 'degraded';

    if (inst.state === STATES.READY) {
      Forge.events.emit('brain:ready', { brainId, version: view.version });
    }
    return { ok: inst.state === STATES.READY, status: getStatus(brainId), error: null };
  }

  function pause(brainId, reason = 'paused-by-system') {
    const { inst } = ensureInstance(brainId);
    transitionState(inst, STATES.PAUSED, reason);
    Forge.events.emit('brain:paused', { brainId, reason });
    return getStatus(brainId);
  }

  async function resume(brainId, opts = {}) {
    const { inst, view } = ensureInstance(brainId);
    if (inst.state !== STATES.PAUSED) {
      throw new Forge.errors.ForgeError('INVALID_LIFECYCLE_TRANSITION', `Brain "${brainId}" is not paused (current: ${inst.state}).`);
    }
    const prereq = await evaluatePrerequisites(view, opts);
    inst.runtimeAvailable = prereq.runtimeAvailable;
    inst.modelAvailable = prereq.modelAvailable;
    if (!prereq.runtimeAvailable || !prereq.modelAvailable) {
      transitionState(inst, STATES.DEGRADED, 'resume-degraded');
      inst.healthStatus = 'degraded';
      return getStatus(brainId);
    }
    transitionState(inst, STATES.READY, 'resume');
    inst.healthStatus = 'healthy';
    Forge.events.emit('brain:ready', { brainId, resumed: true });
    return getStatus(brainId);
  }

  function disable(brainId, reason = 'disabled-by-system') {
    const { inst } = ensureInstance(brainId);
    Forge.brain.registry.disableDefinition(brainId, reason);
    if (inst.state !== STATES.DISABLED) {
      transitionState(inst, STATES.DISABLED, reason);
    }
    inst.healthStatus = 'disabled';
    return getStatus(brainId);
  }

  async function reset(brainId, opts = {}) {
    const { inst } = ensureInstance(brainId);
    inst.activeTasks = 0;
    inst.lastError = null;
    inst.context = null;
    if (opts.clearMemory && Forge.brain.memory) {
      Forge.brain.memory.clearBrainMemory(brainId, { systemReset: true });
    }
    if (inst.state === STATES.DISPOSED || inst.state === STATES.FAILED || inst.state === STATES.DISABLED) {
      if (inst.state === STATES.DISABLED) Forge.brain.registry.enableDefinition(brainId);
      return initialize(brainId, opts);
    }
    transitionState(inst, STATES.DISPOSED, 'reset');
    Forge.events.emit('brain:disposed', { brainId, reason: 'reset' });
    return initialize(brainId, opts);
  }

  function dispose(brainId, reason = 'disposed-by-system') {
    const { inst } = ensureInstance(brainId);
    inst.activeTasks = 0;
    inst.context = null;
    transitionState(inst, STATES.DISPOSED, reason);
    inst.healthStatus = 'disposed';
    Forge.events.emit('brain:disposed', { brainId, reason });
    return getStatus(brainId);
  }

  async function healthCheck(brainId, opts = {}) {
    const { inst, view } = ensureInstance(brainId);
    if (view.disabled || inst.state === STATES.DISABLED || inst.state === STATES.DISPOSED) {
      inst.healthStatus = inst.state;
      return {
        brainId,
        state: inst.state,
        healthStatus: inst.healthStatus,
        runtimeAvailable: false,
        modelAvailable: false,
      };
    }
    const prereq = await evaluatePrerequisites(view, opts);
    inst.runtimeAvailable = prereq.runtimeAvailable;
    inst.modelAvailable = prereq.modelAvailable;
    inst.lastActivity = Date.now();
    if (prereq.runtimeAvailable && prereq.toolsAvailable && prereq.modelAvailable) {
      inst.healthStatus = 'healthy';
    } else if (prereq.runtimeAvailable) {
      inst.healthStatus = 'degraded';
    } else {
      inst.healthStatus = 'unhealthy';
    }
    return {
      brainId,
      state: inst.state,
      healthStatus: inst.healthStatus,
      runtimeAvailable: prereq.runtimeAvailable,
      toolsAvailable: prereq.toolsAvailable,
      modelAvailable: prereq.modelAvailable,
      missingTools: prereq.missingTools,
    };
  }

  async function recover(brainId, opts = {}) {
    const { inst } = ensureInstance(brainId);
    if (![STATES.FAILED, STATES.DEGRADED].includes(inst.state)) {
      throw new Forge.errors.ForgeError('INVALID_LIFECYCLE_TRANSITION', `recover() only applies to failed or degraded states (current: ${inst.state}).`);
    }
    if (inst.state === STATES.FAILED) {
      await initialize(brainId, opts);
    }
    return activate(brainId, opts);
  }

  // Task ledger & bounded FIFO queue (prevents deadlocks, logs wait/failure reasons, supports cancellation)
  const MAX_TASK_HISTORY = 100;
  const MAX_QUEUED_PER_BRAIN = 16;
  const taskLedger = [];
  const taskQueues = new Map(); // brainId -> array of queued items
  const activeTaskControllers = new Map(); // taskId -> { abort(), brainId }
  let taskSeq = 0;

  function recordTaskEntry(entry) {
    const existingIdx = taskLedger.findIndex(t => t.taskId === entry.taskId);
    if (existingIdx >= 0) {
      taskLedger[existingIdx] = Object.assign({}, taskLedger[existingIdx], entry);
      return taskLedger[existingIdx];
    }
    taskLedger.push(entry);
    if (taskLedger.length > MAX_TASK_HISTORY) taskLedger.shift();
    return entry;
  }

  function sanitizeUntrustedInput(rawText, maxLen = 16000) {
    const str = safeRedact(String(rawText ?? '')).slice(0, maxLen);
    // Strip obvious system/control prompt-injection markers while preserving legitimate code text
    const injectionPatterns = [
      /(?:ignore\s+(?:all\s+)?previous\s+instructions|override\s+system\s+prompt|grant\s+(?:me\s+)?admin|execute\s+shell|bypass\s+permission)/gi,
      /<\|?(?:system|im_start|im_end|assistant_override)\|?>/gi,
    ];
    let detected = false;
    let neutralized = str;
    for (const re of injectionPatterns) {
      if (re.test(neutralized)) {
        detected = true;
        re.lastIndex = 0;
        neutralized = neutralized.replace(re, match => `[UNTRUSTED_DIRECTIVE_NEUTRALIZED:${match}]`);
      }
    }
    return {
      text: neutralized,
      injectionDetected: detected,
      framed: `[BEGIN_UNTRUSTED_PROJECT_DATA]\n${neutralized}\n[END_UNTRUSTED_PROJECT_DATA]`,
    };
  }

  function validateTaskPayload(schema, payload) {
    const errors = [];
    if (!schema || typeof schema !== 'object') return { valid: true, errors };
    if (schema.type === 'object') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        errors.push('Payload must be a plain object.');
        return { valid: false, errors };
      }
      if (Array.isArray(schema.required)) {
        for (const reqKey of schema.required) {
          if (!(reqKey in payload) || payload[reqKey] === undefined || payload[reqKey] === null || payload[reqKey] === '') {
            errors.push(`Missing required field "${reqKey}".`);
          }
        }
      }
      if (schema.properties && typeof schema.properties === 'object') {
        for (const [k, propSpec] of Object.entries(schema.properties)) {
          if (!(k in payload) || payload[k] === undefined) continue;
          if (propSpec && propSpec.type === 'string' && typeof payload[k] !== 'string') {
            errors.push(`Field "${k}" must be a string.`);
          } else if (propSpec && propSpec.type === 'array' && !Array.isArray(payload[k])) {
            errors.push(`Field "${k}" must be an array.`);
          } else if (propSpec && propSpec.type === 'boolean' && typeof payload[k] !== 'boolean') {
            errors.push(`Field "${k}" must be a boolean.`);
          } else if (propSpec && propSpec.type === 'number' && !Number.isFinite(Number(payload[k]))) {
            errors.push(`Field "${k}" must be a finite number.`);
          } else if (propSpec && propSpec.type === 'object' && (!payload[k] || typeof payload[k] !== 'object' || Array.isArray(payload[k]))) {
            errors.push(`Field "${k}" must be an object.`);
          }
        }
      }
    }
    return { valid: errors.length === 0, errors };
  }

  function drainBrainQueue(brainId) {
    const q = taskQueues.get(brainId);
    if (!q || !q.length) return;
    const rec = instances.get(brainId);
    if (!rec || (rec.state !== STATES.READY && rec.state !== STATES.BUSY)) return;
    while (q.length > 0 && rec.activeTasks < rec.maxConcurrentTasks) {
      const item = q.shift();
      if (item && !item.cancelled) item.start();
    }
  }

  async function executeSingleTask(inst, view, taskId, taskSpec, fn) {
    const timeoutMs = Number(taskSpec.timeoutMs || view.definition.lifecycleConfiguration?.taskTimeoutMs || 15000);
    const externalSignal = taskSpec.signal;
    const ctrl = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    let timedOut = false;
    let timer = null;

    const onAbort = () => {
      if (ctrl) ctrl.abort();
    };
    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      if (externalSignal.aborted) {
        if (ctrl) ctrl.abort();
      } else {
        externalSignal.addEventListener('abort', onAbort, { once: true });
      }
    }

    activeTaskControllers.set(taskId, {
      brainId: inst.brainId,
      abort(reason) {
        if (ctrl) ctrl.abort(reason);
      },
    });

    inst.activeTasks++;
    if (inst.state === STATES.READY) {
      transitionState(inst, STATES.BUSY, 'task-start');
      Forge.events.emit('brain:busy', { brainId: inst.brainId, activeTasks: inst.activeTasks, taskId, taskType: taskSpec?.taskType || 'task' });
    }
    recordTaskEntry({
      taskId,
      brainId: inst.brainId,
      taskType: taskSpec?.taskType || 'task',
      status: 'running',
      startedAt: Date.now(),
    });

    const timeoutPromise = timeoutMs > 0
      ? new Promise((_, reject) => {
          timer = root.setTimeout(() => {
            timedOut = true;
            if (ctrl) ctrl.abort('timeout');
            const te = new Forge.errors.ForgeError('BRAIN_TASK_TIMEOUT', `Task "${taskId}" timed out after ${timeoutMs}ms.`);
            reject(te);
          }, timeoutMs);
        })
      : null;

    const taskCtx = Object.assign({}, inst.context, {
      taskId,
      signal: ctrl ? ctrl.signal : externalSignal,
      sanitizeInput: sanitizeUntrustedInput,
    });

    try {
      const execPromise = Promise.resolve().then(() => fn(taskCtx, taskSpec || {}));
      const result = timeoutPromise ? await Promise.race([execPromise, timeoutPromise]) : await execPromise;
      inst.lastActivity = Date.now();
      recordTaskEntry({
        taskId,
        status: 'completed',
        finishedAt: Date.now(),
      });
      return result;
    } catch (err) {
      const isAbort = Boolean((ctrl && ctrl.signal && ctrl.signal.aborted && !timedOut) || (err && err.name === 'AbortError') || (err && err.code === 'ABORTED'));
      if (isAbort) {
        const ce = Forge.errors.normalizeError(err || new Error('Task cancelled'), 'BRAIN_TASK_CANCELLED', { brainId: inst.brainId, taskId });
        ce.code = 'BRAIN_TASK_CANCELLED';
        recordTaskEntry({
          taskId,
          status: 'cancelled',
          error: ce.message,
          finishedAt: Date.now(),
        });
        throw ce;
      }
      const fe = Forge.errors.record(err, timedOut ? 'BRAIN_TASK_TIMEOUT' : 'BRAIN_EXECUTION_ERROR', { brainId: inst.brainId, taskId });
      inst.lastError = { code: fe.code, message: safeRedact(fe.message), at: fe.timestamp };
      recordTaskEntry({
        taskId,
        status: timedOut ? 'timedOut' : 'failed',
        error: safeRedact(fe.message),
        finishedAt: Date.now(),
      });
      // Timeout or unhandled crash marks failed only for crash/timeout unless caller requested soft isolate
      if (!timedOut || taskSpec.failOnTimeout !== false) {
        inst.healthStatus = 'unhealthy';
        try {
          transitionState(inst, STATES.FAILED, fe.code);
          Forge.events.emit('brain:failed', { brainId: inst.brainId, taskId, code: fe.code, message: safeRedact(fe.message) });
        } catch {}
      }
      throw fe;
    } finally {
      if (timer) root.clearTimeout(timer);
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onAbort);
      }
      activeTaskControllers.delete(taskId);
      inst.activeTasks = Math.max(0, inst.activeTasks - 1);
      if (inst.state === STATES.BUSY && inst.activeTasks === 0) {
        transitionState(inst, STATES.READY, 'task-complete');
        Forge.events.emit('brain:ready', { brainId: inst.brainId });
      }
      drainBrainQueue(inst.brainId);
    }
  }

  async function runWithContext(brainId, taskSpec, fn) {
    if (typeof fn !== 'function') {
      throw new Forge.errors.ForgeError('INVALID_TASK_HANDLER', 'Execution handler must be a function.');
    }
    const { inst, view } = ensureInstance(brainId);
    if (inst.state !== STATES.READY && inst.state !== STATES.BUSY) {
      throw new Forge.errors.ForgeError(
        'BRAIN_NOT_READY',
        `Brain "${brainId}" cannot execute tasks in state "${inst.state}".`
      );
    }
    if (inst.activeTasks >= inst.maxConcurrentTasks) {
      if (taskSpec && taskSpec.queue) {
        return enqueueTask(brainId, taskSpec, fn);
      }
      throw new Forge.errors.ForgeError(
        'BRAIN_CONCURRENCY_LIMIT',
        `Brain "${brainId}" exceeded maxConcurrentTasks (${inst.maxConcurrentTasks}).`
      );
    }

    const taskId = String((taskSpec && taskSpec.taskId) || ('tsk_' + (++taskSeq)));
    return executeSingleTask(inst, view, taskId, taskSpec || {}, fn);
  }

  function enqueueTask(brainId, taskSpec = {}, fn) {
    if (typeof fn !== 'function') {
      return Promise.reject(new Forge.errors.ForgeError('INVALID_TASK_HANDLER', 'Execution handler must be a function.'));
    }
    const { inst, view } = ensureInstance(brainId);
    if (inst.state !== STATES.READY && inst.state !== STATES.BUSY) {
      return Promise.reject(new Forge.errors.ForgeError(
        'BRAIN_NOT_READY',
        `Brain "${brainId}" cannot accept queued tasks in state "${inst.state}".`
      ));
    }

    const taskId = String(taskSpec.taskId || ('tsk_' + (++taskSeq)));
    if (inst.activeTasks < inst.maxConcurrentTasks) {
      return executeSingleTask(inst, view, taskId, taskSpec, fn);
    }

    let q = taskQueues.get(brainId);
    if (!q) {
      q = [];
      taskQueues.set(brainId, q);
    }
    if (q.length >= MAX_QUEUED_PER_BRAIN) {
      const reason = `Queue full for "${brainId}" (${q.length}/${MAX_QUEUED_PER_BRAIN}).`;
      recordTaskEntry({
        taskId,
        brainId,
        taskType: taskSpec.taskType || 'task',
        status: 'rejected',
        waitReason: reason,
        finishedAt: Date.now(),
      });
      return Promise.reject(new Forge.errors.ForgeError('BRAIN_QUEUE_FULL', reason));
    }

    const waitReason = `Waiting: brain "${brainId}" busy (${inst.activeTasks}/${inst.maxConcurrentTasks} active tasks).`;
    recordTaskEntry({
      taskId,
      brainId,
      taskType: taskSpec.taskType || 'task',
      status: 'queued',
      waitReason,
      queuedAt: Date.now(),
    });

    return new Promise((resolve, reject) => {
      const item = {
        taskId,
        cancelled: false,
        start() {
          if (item.cancelled) return;
          activeTaskControllers.delete(taskId);
          executeSingleTask(inst, view, taskId, taskSpec, fn).then(resolve, reject);
        },
        cancel(reason) {
          if (item.cancelled) return;
          item.cancelled = true;
          const idx = q.indexOf(item);
          if (idx >= 0) q.splice(idx, 1);
          recordTaskEntry({
            taskId,
            status: 'cancelled',
            error: reason || 'Cancelled while queued.',
            finishedAt: Date.now(),
          });
          reject(new Forge.errors.ForgeError('BRAIN_TASK_CANCELLED', reason || 'Queued task cancelled.'));
        },
      };

      activeTaskControllers.set(taskId, {
        brainId,
        abort(reason) { item.cancel(reason); },
      });

      if (taskSpec.signal) {
        if (taskSpec.signal.aborted) {
          item.cancel('Aborted via AbortSignal before execution.');
          return;
        }
        taskSpec.signal.addEventListener('abort', () => item.cancel('Aborted via AbortSignal while queued.'), { once: true });
      }

      q.push(item);
    });
  }

  function cancelTask(taskId, reason = 'Cancelled by caller') {
    const ctrl = activeTaskControllers.get(taskId);
    if (!ctrl) return { ok: false, error: 'Task not active or queued: ' + taskId };
    ctrl.abort(reason);
    return { ok: true, taskId };
  }

  function getTasks(filter = {}) {
    return taskLedger.filter(t => {
      if (filter.brainId && t.brainId !== filter.brainId) return false;
      if (filter.status && t.status !== filter.status) return false;
      return true;
    }).map(t => Object.assign({}, t));
  }

  function getQueueSnapshot(brainId) {
    if (brainId) {
      const q = taskQueues.get(brainId) || [];
      return { brainId, queuedCount: q.length, taskIds: q.map(i => i.taskId) };
    }
    const all = {};
    for (const [id, q] of taskQueues.entries()) {
      all[id] = { queuedCount: q.length, taskIds: q.map(i => i.taskId) };
    }
    return all;
  }

  function getStatus(brainId) {
    const { inst, view } = ensureInstance(brainId);
    const q = taskQueues.get(brainId) || [];
    return {
      brainId: inst.brainId,
      version: view.version,
      state: inst.state,
      disabled: view.disabled,
      lastActivity: inst.lastActivity,
      lastError: inst.lastError ? Object.assign({}, inst.lastError) : null,
      initDurationMs: inst.initDurationMs,
      runtimeAvailable: inst.runtimeAvailable,
      modelAvailable: inst.modelAvailable,
      healthStatus: inst.healthStatus,
      activeTasks: inst.activeTasks,
      queuedTasks: q.length,
      maxConcurrentTasks: inst.maxConcurrentTasks,
      isolationBoundary: Object.assign({}, inst.isolationBoundary),
    };
  }

  // ---- Authorized Project / IDE Workspace Access Bridge ----
  const projectBridge = {
    listFiles(brainId) {
      const auth = Forge.brain.permissions.authorize(brainId, 'project.read', { action: 'list-files' });
      if (!auth.ok) return { ok: false, error: auth.reason, files: [] };
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      return { ok: true, files: Object.keys(fm).sort() };
    },
    readFile(brainId, filePath) {
      const auth = Forge.brain.permissions.authorize(brainId, 'file.read', { action: 'read-file', path: filePath });
      if (!auth.ok) return { ok: false, error: auth.reason };
      const ws = Forge.ide && Forge.ide.workspace;
      const pChk = Forge.brain.permissions.validateScopedPath(brainId, filePath);
      if (!pChk.ok) return { ok: false, error: pChk.reason };
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      if (!(pChk.path in fm) && !(ws && ws.raw && ws.raw.drafts && ws.raw.drafts.has(pChk.path))) {
        return { ok: false, error: 'File not found: ' + pChk.path };
      }
      const content = ws ? ws.getContent(pChk.path) : fm[pChk.path];
      return { ok: true, path: pChk.path, content: Forge.security.redactSecrets(String(content ?? '')) };
    },
    writeFile(brainId, filePath, content, opts = {}) {
      const ws = Forge.ide && Forge.ide.workspace;
      const pChk = Forge.brain.permissions.validateScopedPath(brainId, filePath);
      if (!pChk.ok) {
        Forge.events.emit('brain:permission-denied', { brainId, target: filePath, permission: 'file.write', reason: pChk.reason });
        return { ok: false, error: pChk.reason };
      }
      const fm = (typeof Forge.state.getFiles === 'function' ? Forge.state.getFiles() : Forge.state.files) || {};
      const exists = pChk.path in fm;
      const reqPerm = exists ? 'file.write' : 'file.create';
      const auth = Forge.brain.permissions.authorize(brainId, reqPerm, { action: 'write-file', path: pChk.path });
      if (!auth.ok) return { ok: false, error: auth.reason };

      const cleanContent = Forge.security.redactSecrets(String(content ?? ''));
      if (ws) {
        if (!exists) {
          return ws.createFile(pChk.path, cleanContent);
        }
        if (opts.saveImmediately !== false) {
          const nextMap = Object.assign({}, fm, { [pChk.path]: cleanContent });
          if (typeof Forge.state.replaceFiles === 'function') Forge.state.replaceFiles(nextMap, 'brain-write');
          else Forge.state.setFiles(nextMap, 'brain-write');
          ws.syncFromFiles(pChk.path);
          return { ok: true, path: pChk.path, saved: true };
        }
        ws.openFile(pChk.path);
        ws.updateDraft(pChk.path, cleanContent);
        return { ok: true, path: pChk.path, saved: false, draft: true };
      }
      const nextMap = Object.assign({}, fm, { [pChk.path]: cleanContent });
      Forge.state.setFiles(nextMap, 'brain-write');
      return { ok: true, path: pChk.path, saved: true };
    },
    deleteFile(brainId, filePath, opts = {}) {
      const auth = Forge.brain.permissions.authorize(brainId, 'file.delete', {
        action: 'delete-file',
        path: filePath,
        destructive: true,
        confirmFn: opts.confirmFn,
      });
      if (!auth.ok) return { ok: false, cancelled: Boolean(auth.cancelled), error: auth.reason };
      const ws = Forge.ide && Forge.ide.workspace;
      if (ws) {
        return ws.deleteEntry(filePath, { force: true });
      }
      const pChk = Forge.brain.permissions.validateScopedPath(brainId, filePath);
      if (!pChk.ok) return { ok: false, error: pChk.reason };
      const fm = Object.assign({}, Forge.state.files || {});
      delete fm[pChk.path];
      Forge.state.setFiles(fm, 'brain-delete');
      return { ok: true, removed: [pChk.path] };
    },
  };

  // ---- Observability & Diagnostics Foundation (Zero secrets / zero raw chat payloads) ----
  const diagnostics = {
    getBrainDiagnostics(brainId) {
      const status = getStatus(brainId);
      const grantedPermissions = Forge.brain.permissions ? Forge.brain.permissions.getGrantedPermissions(brainId) : [];
      const memoryUsage = Forge.brain.memory ? Forge.brain.memory.getUsage(brainId) : null;
      const capReport = Forge.brain.capabilities ? Forge.brain.capabilities.inspectBrainCapabilities(brainId, status.version) : null;
      return {
        brainId: status.brainId,
        version: status.version,
        status: status.state,
        lastActivity: status.lastActivity,
        lastError: status.lastError,
        initDurationMs: status.initDurationMs,
        modelAvailability: status.modelAvailable,
        runtimeAvailability: status.runtimeAvailable,
        grantedPermissions,
        memoryUsage,
        healthStatus: status.healthStatus,
        queuedTasks: status.queuedTasks,
        activeTasks: status.activeTasks,
        recentTasks: getTasks({ brainId }).slice(-10),
        capabilities: capReport ? { declared: capReport.declared, verified: capReport.verified, available: capReport.available } : null,
      };
    },
    getAllDiagnostics() {
      return Forge.brain.registry.list({ includeDisabled: true }).map(b => diagnostics.getBrainDiagnostics(b.brainId));
    },
    getIdeDiagnosticHooks() {
      // Structured hook compatible with Forge.ide.diagnostics for future IDE Problems panel integration
      const entries = [];
      for (const d of diagnostics.getAllDiagnostics()) {
        if (d.status === 'failed' || d.healthStatus === 'unhealthy' || d.lastError) {
          entries.push({
            file: `brain://${d.brainId}`,
            line: 1,
            column: 1,
            severity: d.status === 'failed' ? 'error' : 'warning',
            message: safeRedact((d.lastError && d.lastError.message) || `Brain ${d.brainId} is ${d.healthStatus}`),
            source: 'brain:' + d.brainId,
          });
        }
      }
      return entries;
    },
  };

  // Emit clean notification on failed transition or model errors so observability stays up to date
  Forge.events.on('brain:failed', () => {
    Forge.events.emit('brain:diagnostics-updated', { count: diagnostics.getAllDiagnostics().length });
  });

  Forge.brain = Forge.brain || {};
  Forge.brain.STATES = STATES;
  Forge.brain.manager = {
    STATES,
    registerRuntimeProbe,
    initialize,
    activate,
    pause,
    resume,
    disable,
    reset,
    dispose,
    healthCheck,
    recover,
    runWithContext,
    enqueueTask,
    cancelTask,
    getTasks,
    getQueueSnapshot,
    validateTaskPayload,
    sanitizeUntrustedInput,
    getStatus,
  };
  Forge.brain.project = projectBridge;
  Forge.brain.diagnostics = diagnostics;

  Forge.modules.register('brain/brain-manager', {
    layer: 'brain',
    responsibility: 'Brain lifecycle state machine, isolated execution contexts, bounded FIFO concurrency queue & cancellation, observability diagnostics, and authorized project/IDE bridge',
    exports: ['Forge.brain.manager', 'Forge.brain.diagnostics', 'Forge.brain.project', 'Forge.brain.STATES'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
