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
 * What a row's record should say about which model did the coding, given the order it ran and what the loop reported.
 * @param {{order: {primary: 'cloud'|'local'}, escalated: boolean, cloudName?: string|null, localModel: string,
 *   localStopped?: string|null, localSteps?: number|null}} run
 * @returns {{cloud_coding: string|null, local_model: string, local_steps: number|null, local_stopped: string|null, note: string}}
 */
export function codingRecord(run) {
  const cloud = run.cloudName || 'cloud model';
  if (run.order.primary === 'cloud' && !run.escalated) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: 0,
      local_stopped: null,
      note: 'the coding in this verdict is the cloud model\'s: it was the model the row started on, and no local model ran.',
    };
  }
  if (run.order.primary === 'cloud' && run.escalated) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: run.localSteps ?? null,
      local_stopped: run.localStopped ?? null,
      note: 'the cloud model started the row and the local model took over after it stopped (' + (run.localStopped || 'unknown') + '); the coding in this verdict is a mixture and the record does not claim otherwise.',
    };
  }
  if (run.escalated) {
    return {
      cloud_coding: cloud,
      local_model: run.localModel,
      local_steps: run.localSteps ?? null,
      local_stopped: run.localStopped ?? null,
      note: 'the coding in this verdict is the cloud model\'s: the local model stopped after ' + (run.localSteps ?? 0) + ' step(s) (' + (run.localStopped || 'unknown') + ') and wrote nothing the verdict rests on. The local model\'s own coding is unmeasured on this machine.',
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
