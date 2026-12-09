// core/forge-handoff.js
// Forge V6 P4 slice 8 - the app PRODUCES and CONSUMES handoff envelopes. Additive: no V5 file is edited, and with the
// bundle missing this module reports 'unavailable' and the app behaves exactly as before.
// Produce: build an envelope from live facts (the sender's port checksum, the file hashes the app can read, the target's
// declared capabilities) and refuse to hand one over if any of those facts is missing.
// Accept: validate the envelope, then put the delegation decision to the Policy Broker; a refusal is a refusal.
(function (root) {
  'use strict';

  var Forge = root.Forge;
  if (!Forge) return;

  var DECIDER = 'forge.brains';       // the identity the guard decides for on behalf of an inter-brain handoff
  var PERMISSION = 'brain.communicate';

  function collab() { return root.ForgeV6Collab || null; }
  function hasher() { var b = root.ForgeV6Brains; return b && typeof b.sha256 === 'function' ? b.sha256 : null; }

  function files() {
    // The live file map: V5 exposes both a getter and the raw map, and in the shipped app they can differ (the getter
    // returns the editor's view, which is empty until the editor mounts), so both are read.
    try {
      var st = Forge.state || {};
      var got = typeof st.getFiles === 'function' ? st.getFiles() : {};
      return Object.assign({}, got || {}, st.files || {});
    } catch (e) { return {}; }
  }
  function readInputHash(ref) {
    var h = hasher();
    var map = files();
    if (!h || !Object.prototype.hasOwnProperty.call(map, ref)) return null; // unreadable here: the validator refuses it
    return h(String(map[ref]));
  }
  function resolveBrain(id, version) {
    var p = Forge.brainsPorts && Forge.brainsPorts.get(id, version);
    if (!p) return null;
    return { checksum: p.checksum, roles: p.roles, capabilities: p.capabilities };
  }
  function capabilitiesOf(role) {
    var list = (Forge.brainsPorts && Forge.brainsPorts.list()) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].roles.indexOf(role) >= 0) return list[i].capabilities;
    }
    return null; // nobody can say what this role may do: the validator refuses the action
  }

  function unavailable(reason) { return { ok: false, code: 'E_HANDOFF_UNAVAILABLE', reason: reason }; }

  /**
   * Build one envelope from live facts.
   * @param {{ from: {brainId: string, version?: string, role: string }, to: {role: string, brainId?: string, version?: string}, intent: string, refs?: string[], requestedAction: string, scopes?: string[], budget?: any, runId?: string, taskId?: string, parent?: any }} spec
   */
  function produce(spec) {
    var c = collab();
    if (!c) return unavailable('core/forge-v6-collab.bundle.js is not loaded');
    if (!spec || !spec.from || !spec.to) return { ok: false, code: 'E_HANDOFF_SPEC', reason: 'from and to are required' };
    var sender = resolveBrain(spec.from.brainId, spec.from.version);
    if (!sender) return { ok: false, code: 'E_HANDOFF_NO_PORT', reason: 'no port for ' + String(spec.from.brainId) + ': a handoff must come from a brain the app has built' };
    var refs = Array.isArray(spec.refs) ? spec.refs : [];
    var hashes = {};
    for (var i = 0; i < refs.length; i++) {
      var h = readInputHash(refs[i]);
      if (h === null) return { ok: false, code: 'E_HANDOFF_INPUT_UNREADABLE', reason: 'cannot read ' + refs[i] + ' here, so its hash cannot be declared' };
      hashes[refs[i]] = h;
    }
    var envelope = c.createHandoff({
      runId: spec.runId || 'run',
      taskId: spec.taskId || 'task',
      from: { role: spec.from.role, brainId: spec.from.brainId, version: spec.from.version, checksum: sender.checksum },
      to: { role: spec.to.role, brainId: spec.to.brainId, version: spec.to.version },
      intent: spec.intent,
      requestedAction: spec.requestedAction,
    });
    // createHandoff fills the schema defaults; the facts we gathered are then written into the frozen object's copy.
    var withFacts = Object.assign({}, envelope, {
      inputs: { refs: refs.slice(), hashes: hashes },
      constraints: { scopes: Array.isArray(spec.scopes) ? spec.scopes.slice() : [], budget: spec.budget || {} },
    });
    var check = c.validateEnvelope(withFacts, { resolveBrain: resolveBrain, readInputHash: readInputHash, parent: spec.parent, capabilitiesOf: capabilitiesOf });
    if (!check.valid) return { ok: false, code: 'E_HANDOFF_INVALID', errors: check.errors };
    return { ok: true, envelope: withFacts };
  }

  /** Ask the guard whether this handoff may be delegated at all. */
  function broker(request) {
    var g = Forge.brain && Forge.brain.permissions;
    if (!g || typeof g.authorize !== 'function') return { allowed: false, reason: 'no policy guard in this runtime' };
    var res;
    try { res = g.authorize(DECIDER, PERMISSION, { action: 'handoff', target: (request && request.action) || '' }); }
    catch (e) { return { allowed: false, reason: 'policy guard threw: ' + String((e && e.message) || e) }; }
    return { allowed: !!(res && res.ok === true), reason: (res && res.reason) || '' };
  }

  /** Validate a received envelope, then let the Policy Broker decide. Nothing runs on an invalid envelope. */
  function accept(envelope, opts) {
    var c = collab();
    if (!c) return unavailable('core/forge-v6-collab.bundle.js is not loaded');
    var check = c.validateEnvelope(envelope, {
      resolveBrain: resolveBrain, readInputHash: readInputHash, parent: opts && opts.parent,
      capabilitiesOf: capabilitiesOf,
    });
    if (!check.valid) return { ok: false, code: 'E_HANDOFF_INVALID', errors: check.errors };
    // The delegation rules only mean something against a parent: comparing an envelope with itself is vacuous, so with no
    // parent the decision is the broker's alone, and the result says which checks were actually made.
    var decision;
    if (opts && opts.parent) {
      decision = c.canDelegate({ parent: opts.parent, child: envelope, action: envelope.requestedAction, broker: broker });
    } else {
      var d = broker({ action: envelope.requestedAction, from: envelope.from, to: envelope.to });
      decision = { allowed: d.allowed === true, reason: d.reason, checks: { broker: d.allowed ? 'allowed' : 'refused' } };
    }
    if (!decision.allowed) return { ok: false, code: 'E_HANDOFF_REFUSED', reason: decision.reason, checks: decision.checks };
    return { ok: true, decision: decision };
  }

  /**
   * Accept an envelope and then start the work it asks for. `accept` stays the decision alone, so a caller that wants to look
   * before it starts can still do that; this is the path that runs. The target brain's port is invoked once, and its answer comes
   * back as it came - a served model answer when the model port is installed (`Forge.modelInvoke`, `core/forge-model-port.js`), and
   * the port's own refusal when it is not. A start that cannot happen names the missing piece instead of reporting success.
   * @param {any} envelope
   * @param {{parent?: any}} [opts]
   * @returns {Promise<{ok: boolean, code?: string, reason?: string, decision?: any, started?: boolean, result?: any}>}
   */
  async function start(envelope, opts) {
    var accepted = accept(envelope, opts);
    if (!accepted.ok) return accepted;
    var to = envelope && envelope.to ? envelope.to : {};
    var port = Forge.brainsPorts && typeof Forge.brainsPorts.get === 'function' ? Forge.brainsPorts.get(to.brainId, to.version) : null;
    if (!port) return { ok: false, code: 'E_HANDOFF_NO_PORT', reason: 'no port for ' + String(to.brainId) + ': the accepted work has nothing to run it', decision: accepted.decision };
    try {
      var result = await port.invoke(envelope);
      // A model call that came back refused is not a run. The gateway answers with state 'refused' and a reason, and
      // reporting that as started would be a green over work that never happened.
      var ran = result && typeof result === 'object' && typeof result.state === 'string' ? result.state === 'served' : true;
      if (!ran) {
        return { ok: false, code: 'E_HANDOFF_INVOKE_FAILED', reason: String(result.reason || result.code || 'the model refused the call'), decision: accepted.decision, result: result };
      }
      return { ok: true, decision: accepted.decision, started: true, result: result };
    } catch (e) {
      return { ok: false, code: 'E_HANDOFF_INVOKE_FAILED', reason: String((e && e.message) || e), decision: accepted.decision };
    }
  }

  /**
   * One sentence for what produce/accept/start returned. Pure: it reads the result and nothing else, so the wording is tested
   * without a page. When an answer carries the model that produced it, the sentence names it, because a person needs to know
   * whether a real model or the scripted one answered - and when it carries none, the sentence says that instead of guessing.
   * @param {any} result
   * @param {string} [lang]
   * @returns {string}
   */
  function outcomeLine(result, lang) {
    var r = result && typeof result === 'object' ? result : {};
    var en = lang !== 'ar';
    if (r.ok === true) {
      var inner = r.result && typeof r.result === 'object' ? r.result : {};
      // The gateway answers with the route it took: { state: 'served', via: { where, provider, model } }. The name is read
      // from there as well as from the flat fields, so a served answer always says which model produced it.
      var viaInfo = inner.via && typeof inner.via === 'object' ? inner.via : {};
      // The gateway's served result names the model it actually used in servedModelId (and the one asked for in
      // requestedModelId), so those are read too: a served answer must be able to say which model produced it.
      var model = inner.model || inner.provider || inner.modelName || viaInfo.model || viaInfo.provider
        || inner.servedModelId || inner.requestedModelId || '';
      if (model) return en ? 'The brain ran through ' + model + '.' : 'عمل العقل عبر ' + model + '.';
      return en
        ? 'The brain ran, but the answer names no model, so which model produced it is unknown.'
        : 'عمل العقل، لكن الإجابة لا تذكر أي نموذج، فلا نعرف أي نموذج أنتجها.';
    }
    var reason = String(r.reason || r.code || 'no reason given');
    if (r.code === 'E_HANDOFF_INVOKE_FAILED') {
      // The port's own message carries phase and slice references for the log; a person reading the card needs what is
      // missing and what to do. The known not-wired case is said in a person's words, and any other cause keeps its
      // detail with the planning parentheticals removed.
      var plain = String(reason).replace(/\s*\([^)]*\bP\d+\b[^)]*\)/g, '').replace(/\s*\([^)]*slice[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
      if (plain.indexOf('is not wired to a model gateway yet') >= 0) {
        return en
          ? 'No model is connected, so the handoff stopped before the brain ran. Connect a model in Settings, or start the scripted one, then accept again.'
          : 'لا يوجد نموذج موصول، فتوقف التسليم قبل أن يعمل العقل. وصّل نموذجًا من الإعدادات أو شغّل النموذج التجريبي ثم اقبل مرة أخرى.';
      }
      return en
        ? 'No model answered, so the handoff stopped before the brain ran: ' + plain + '. Connect a model in Settings, or start the scripted one, then accept again.'
        : 'لم يجب أي نموذج، فتوقف التسليم قبل أن يعمل العقل: ' + plain + '. وصّل نموذجًا من الإعدادات أو شغّل النموذج التجريبي ثم اقبل مرة أخرى.';
    }
    if (r.code === 'E_HANDOFF_INVALID') {
      var first = Array.isArray(r.errors) && r.errors.length ? r.errors[0] : null;
      var why = first ? String(first.message || first.code || first) : 'no reason was given';
      return en
        ? 'The envelope was refused before it started: ' + why + '.'
        : 'رُفض التسليم قبل أن يبدأ: ' + why + '.';
    }
    if (r.code === 'E_HANDOFF_NO_PORT') {
      return en ? 'Nothing built here can run the accepted work: ' + reason + '.' : 'لا يوجد ما يشغّل العمل المقبول هنا: ' + reason + '.';
    }
    return en ? 'The handoff did not start: ' + reason + '.' : 'لم يبدأ التسليم: ' + reason + '.';
  }

  function grant() {
    var g = Forge.brain && Forge.brain.permissions;
    if (!g || typeof g.grantPermission !== 'function') return { ok: false, error: 'no policy guard in this runtime' };
    return g.grantPermission(DECIDER, PERMISSION, { actor: 'system' });
  }

  Forge.handoff = Object.freeze({
    deciderBrainId: DECIDER,
    permission: PERMISSION,
    produce: produce,
    accept: accept,
    start: start,
    outcomeLine: outcomeLine,
    grant: grant,
    broker: broker,
    readInputHash: readInputHash,
    resolveBrain: resolveBrain,
    capabilitiesOf: capabilitiesOf,
  });
})(typeof window !== 'undefined' ? window : this);
