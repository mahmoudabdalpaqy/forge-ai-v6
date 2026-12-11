// Which model a benchmark row starts on, and which one takes over if it stalls.
//
// ADR-P7-10 made the free cloud model the primary path and the local model optional and off. The rows were written the other
// way round: they started on the local model, died with "fetch failed" on a machine with no daemon installed, and only then
// handed over to the cloud. That order made a row look like a cloud run while it had already spent its first step failing at
// something the machine was never asked to have. This module states the order once so all three rows agree, and so the rule is
// testable without a browser, a network or a model.

/** The two models a row can use, in the order a run tries them. */
export const MODEL_ROLES = Object.freeze(['cloud', 'local']);

/**
 * @param {{cloud?: boolean, hasKey?: boolean}} options `cloud` is the row's --cloud switch; `hasKey` is whether a provider key
 *   is present on the job.
 * @returns {{primary: 'cloud'|'local', escalate: 'cloud'|'local'|null, warn: string|null}}
 */
export function modelOrder(options = {}) {
  const cloud = options.cloud === true;
  const hasKey = options.hasKey === true;
  if (cloud && hasKey) return { primary: 'cloud', escalate: 'local', warn: null };
  if (cloud && !hasKey) {
    // The switch is on but there is nothing to reach: say so in words and run the row the way it ran before, rather than
    // failing on a key that was never set.
    return { primary: 'local', escalate: null, warn: 'cloud-on-without-key' };
  }
  return { primary: 'local', escalate: null, warn: null };
}

/**
 * What a row's record should say about which model did the coding. The loop reports the SECOND run (the take-over) when it
 * escalates, so `primaryStopped`/`primarySteps` come from `escalatedFrom` and `takeoverSteps` from the report itself. Getting
 * that the wrong way round once produced a record that called a cloud-only verdict "a mixture" because a local take-over had
 * failed immediately without writing anything; this shape is what stops that.
 * @param {{order: {primary: 'cloud'|'local'}, escalated: boolean, cloudName?: string|null, localModel: string,
 *   primaryStopped?: string|null, primarySteps?: number|null, takeoverSteps?: number|null, takeoverStopped?: string|null}} run
 * @returns {{cloud_coding: string|null, local_model: string, local_steps: number|null, local_stopped: string|null, note: string}}
 */
export function codingRecord(run) {
  const cloud = run.cloudName || 'cloud model';
  const takeoverWrote = (run.takeoverSteps ?? 0) > 0;
  if (run.order.primary === 'cloud' && !run.escalated) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: 0,
      local_stopped: null,
      note: 'the coding in this verdict is the cloud model\'s: it was the model the row started on, and no local model ran.',
    };
  }
  if (run.order.primary === 'cloud' && run.escalated && !takeoverWrote) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: 0,
      local_stopped: run.takeoverStopped ?? null,
      note: 'the coding in this verdict is the cloud model\'s: it stopped after ' + (run.primarySteps ?? 0) + ' step(s) (' + (run.primaryStopped || 'unknown') + ') and the local take-over wrote nothing (' + (run.takeoverStopped || 'no step') + '), so nothing local is in it.',
    };
  }
  if (run.order.primary === 'cloud' && run.escalated) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: run.takeoverSteps ?? null,
      local_stopped: run.takeoverStopped ?? null,
      note: 'the cloud model started the row and the local model took over after it stopped (' + (run.primaryStopped || 'unknown') + '); the coding in this verdict is a mixture and the record does not claim otherwise.',
    };
  }
  if (run.escalated) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: run.primarySteps ?? null,
      local_stopped: run.primaryStopped ?? null,
      note: 'the coding in this verdict is the cloud model\'s: the local model stopped after ' + (run.primarySteps ?? 0) + ' step(s) (' + (run.primaryStopped || 'unknown') + ') and wrote nothing the verdict rests on. The local model\'s own coding is unmeasured on this machine.',
    };
  }
  return {
    cloud_coding: null,
    local_model: run.localModel,
    local_steps: null,
    local_stopped: null,
    note: 'the coding in this verdict is the local model\'s.',
  };
}

/**
 * Whether a row should hand over to the local model at all. A take-over into a daemon that is not there costs a step and, worse,
 * writes a record that mentions a local model that never ran. So the local take-over is wired only when a local daemon answers.
 * @param {{order: {escalate: 'cloud'|'local'|null}, localUp: boolean}} options
 * @returns {boolean}
 */
export function wireLocalTakeover(options = {}) {
  return options.order && options.order.escalate === 'local' && options.localUp === true;
}

/**
 * Is a local model daemon answering? One short request to the loopback endpoint, never more than `timeoutMs`. Any answer at all
 * counts as up; a refused connection or a timeout is down.
 * @param {{url?: string, fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
 * @returns {Promise<boolean>}
 */
export async function localDaemonUp(options = {}) {
  const url = options.url || 'http://127.0.0.1:11434/api/tags';
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 1200;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  try {
    // Race the request against the clock: a fetch implementation that ignores the abort signal must still not be able to hang
    // the row, so the deadline decides on its own rather than trusting the abort.
    const answered = Promise.resolve()
      .then(() => fetchImpl(url, ctrl ? { signal: ctrl.signal } : {}))
      .then((r) => !!(r && r.ok))
      .catch(() => false);
    const deadline = new Promise((resolve) => { timer = setTimeout(() => { if (ctrl) ctrl.abort(); resolve(false); }, timeoutMs); });
    return await Promise.race([answered, deadline]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
