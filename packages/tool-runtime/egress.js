// P7 slice 10(b): tool egress, decided where the fetch happens.
// What this proves: a tool never receives the page's fetch. It receives one that knows the tool's record, refuses any host
// the record does not name, refuses EVERY host in local-only mode, and records the host it actually contacted. What this
// does NOT prove: that the record's host list is complete (a tool can only reach what the record names, but the record is
// written by whoever wrote the tool), or anything about a tool that does its own socket work outside this fetch.

/** @param {string} code @param {string} reason @param {Record<string, unknown>} [extra] */
function denial(code, reason, extra) {
  const err = /** @type {any} */ (new Error(reason));
  err.code = code;
  Object.assign(err, extra || {});
  return err;
}

/** @param {unknown} raw @returns {string} */
export function hostOf(raw) {
  try {
    // URL already lowercases the hostname; a test pins that, so there is no second lowercase here to go stale.
    return new globalThis.URL(String(raw)).hostname;
  } catch {
    return '';
  }
}

/**
 * The fetch a tool is allowed to see. `mode` is the app's model mode: local-only means NO network from tools either, because
 * a tool shipping code to a third party makes the app's local-only proof false.
 * @param {{record?: any, mode?: string, fetchImpl: Function, log?: any[]}} input
 */
export function createToolFetch(input) {
  const i = /** @type {any} */ (input || {});
  if (typeof i.fetchImpl !== 'function') throw new Error('tool egress: a fetch implementation is required');
  const record = i.record || null;
  const toolId = record && typeof record.id === 'string' ? record.id : '(unknown)';
  // Normalised HERE, not by the caller: anything that is not exactly one of the two network modes is local-only, so a typo,
  // a different case or a value from an older build cannot open the network. toolMode stays the reader of the stored setting.
  const requested = typeof i.mode === 'string' ? i.mode : '';
  const mode = requested === 'fallback-online' || requested === 'online-only' ? requested : 'local-only';
  const log = Array.isArray(i.log) ? i.log : [];
  const hosts = record && record.egress && Array.isArray(record.egress.hosts) ? record.egress.hosts : [];
  const needs = !!(record && record.egress && record.egress.needs === true);

  return async function toolFetch(url, init) {
    const host = hostOf(url);
    const attempt = { toolId, host, mode, at: new Date().toISOString() };
    if (mode === 'local-only') {
      log.push({ ...attempt, decision: 'denied', reason: 'local-only' });
      throw denial('E_TOOL_EGRESS_DENIED', `tool ${toolId} tried to reach ${host || '(no host)'}, but the app is in local-only mode, where no tool reaches the network`);
    }
    if (!needs) {
      log.push({ ...attempt, decision: 'denied', reason: 'no-egress-record' });
      throw denial('E_TOOL_EGRESS_DENIED', `tool ${toolId} declares no network access, so ${host || '(no host)'} is refused`);
    }
    if (!host || !hosts.includes(host)) {
      log.push({ ...attempt, decision: 'denied', reason: 'host-not-in-record' });
      throw denial('E_TOOL_EGRESS_DENIED', `tool ${toolId} may reach ${hosts.join(', ') || 'nothing'}, not ${host || '(no host)'}`);
    }
    log.push({ ...attempt, decision: 'allowed' });
    const response = await i.fetchImpl(url, init);
    // A record pins a host, not a port, and it does not stop a redirect: the request left, and the bytes may come from a host
    // the record never named. The answer is refused rather than handed to the tool.
    const landed = response && typeof response.url === 'string' && response.url ? hostOf(response.url) : '';
    if (landed && landed !== host && !hosts.includes(landed)) {
      log.push({ ...attempt, decision: 'denied', reason: 'redirect-off-record', landedAt: landed });
      throw denial('E_TOOL_EGRESS_DENIED', `tool ${toolId} asked ${host}, which redirected to ${landed}; that host is not in the record, so the answer is refused`);
    }
    return response;
  };
}

/** The mode a tool run is judged under: the same mode the model path reads, never a separate switch. */
export function toolMode(store) {
  try {
    const raw = store && typeof store.getItem === 'function' ? store.getItem('forge.model.mode') : null;
    const value = typeof raw === 'string' ? raw.trim() : '';
    return ['local-only', 'fallback-online', 'online-only'].includes(value) ? value : 'local-only';
  } catch {
    return 'local-only';
  }
}
