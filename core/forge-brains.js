// core/forge-brains.js
// Forge V6 P4 slice 7 - live wiring: build one BrainPort per entry in the LIVE V5 brain registry, and keep each port's
// checksum in storage so a definition change is visible. Additive: brain/brain-registry.js is not edited, and if the
// bundle or the registry is missing this module reports "unavailable" and the app runs exactly as before.
(function (root) {
  'use strict';

  var Forge = root.Forge;
  if (!Forge || !Forge.brain) return;

  var CHECKSUM_KEY = 'forge.brains.registry.checksums';
  var MAX_AUDIT = 200;
  var ports = {};      // brainId@version -> port
  var refused = [];
  var drift = [];
  var audit = [];
  var state = { status: 'unavailable', reason: 'not synced yet', syncedAt: null };

  function store() {
    try { return root.localStorage || null; } catch (e) { return null; }
  }
  function readChecksums() {
    var ls = store();
    if (!ls) return {};
    try { return JSON.parse(ls.getItem(CHECKSUM_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeChecksums(map) {
    var ls = store();
    if (!ls) return false;
    // Through the one writer every project key goes through, so the saved copy catches up with it. Same bytes as before.
    try {
      if (Forge.storage && typeof Forge.storage.writeJson === 'function') return Forge.storage.writeJson(CHECKSUM_KEY, map) === true;
      ls.setItem(CHECKSUM_KEY, JSON.stringify(map)); return true;
    } catch (e) { return false; }
  }

  // The hash the port pins a definition to: the sha256 the app already ships (packages/planning-ui/sha256.js, re-exported by
  // the brains bundle).
  // if that is not loaded there is no honest checksum to give, so nothing is built and the reason says so.
  function hasher() {
    var b = root.ForgeV6Brains;
    return b && typeof b.sha256 === 'function' ? b.sha256 : null;
  }

  function sync() {
    ports = {}; refused = []; drift = [];
    var bundle = root.ForgeV6Brains;
    if (!bundle || typeof bundle.adaptRegistry !== 'function') {
      state = { status: 'unavailable', reason: 'core/forge-v6-brains.bundle.js is not loaded', syncedAt: null };
      return state;
    }
    var hash = hasher();
    if (!hash) {
      state = { status: 'unavailable', reason: 'no sha256 available (the planning bundle carries it); refusing to invent a checksum', syncedAt: null };
      return state;
    }
    var registry = Forge.brain.registry;
    if (!registry || typeof registry.list !== 'function') {
      state = { status: 'unavailable', reason: 'no brain registry in this runtime', syncedAt: null };
      return state;
    }
    var entries = registry.list();
    var built = bundle.adaptRegistry(entries, {
      hash: hash,
      // V5 keeps these three outside the brain definition, so the wiring states them instead of letting the adapter guess.
      roles: ['brain'],
      memoryIsolation: 'process-isolated',
      lifecycleState: 'active',
      deps: {
        invoke: function (call) {
          // P7 slice 5: the model hook is read at call time, so nothing changes when it is absent (forge.model.enforce off).
          // The port hands over { brain, envelope }, while the model port asks for { intent, role }: the envelope's intent is
          // the prompt, and the brain's role says who is asking. Without this the model port refuses an empty prompt, so the
          // accepted work could never run even with a model connected.
          var hook = Forge.modelInvoke;
          if (typeof hook !== 'function') throw new Error('no model is connected to run the accepted work');
          // The adapter hands over { brain, envelope }; a runtime with a simpler adapter hands the envelope itself.
          var env = call && call.envelope ? call.envelope : (call && typeof call === 'object' ? call : {});
          var who = call && call.brain ? call.brain : {};
          // The brain that was invoked stays on the call, so a caller can still tell which port answered.
          return hook({ intent: String(env.intent || ''), role: 'brain', brain: who, brainId: who.id, brainVersion: who.version });
        },
        audit: function (rec) { audit.push(rec); if (audit.length > MAX_AUDIT) audit.shift(); try { Forge.events && Forge.events.emit && Forge.events.emit('brains:port-invoke', rec); } catch (e) {} },
      },
    });
    refused = built.refused;
    var stored = readChecksums();
    var next = {};
    for (var i = 0; i < built.ports.length; i++) {
      var entry = built.ports[i].entry;
      var port = built.ports[i].port;
      var key = port.id + '@' + port.version;
      ports[key] = port;
      next[key] = port.checksum;
      if (stored[key] && stored[key] !== port.checksum) drift.push({ key: key, was: stored[key], now: port.checksum });
    }
    var saved = writeChecksums(next);
    state = {
      status: built.ports.length > 0 ? 'ok' : 'empty',
      reason: built.ports.length > 0 ? '' : 'the registry holds no adaptable brain',
      syncedAt: Date.now(),
      ports: built.ports.length,
      refused: refused.length,
      drift: drift.length,
      checksumsSaved: saved,
    };
    return state;
  }

  function get(brainId, version) {
    var keys = Object.keys(ports);
    for (var i = 0; i < keys.length; i++) {
      var p = ports[keys[i]];
      if (p.id === String(brainId) && (version === undefined || p.version === String(version))) return p;
    }
    return null;
  }

  Forge.brainsPorts = Object.freeze({
    checksumKey: CHECKSUM_KEY,
    sync: sync,
    get: get,
    list: function () { return Object.keys(ports).map(function (k) { return ports[k]; }); },
    checksums: readChecksums,
    drift: function () { return drift.slice(); },
    refused: function () { return refused.slice(); },
    audit: function () { return audit.slice(); },
    status: function () { return state; },
  });

  // Build once at load so the app always reflects the registry it booted with; a failure here leaves V5 untouched.
  try { sync(); } catch (e) { state = { status: 'error', reason: String((e && e.message) || e), syncedAt: null }; }
})(typeof window !== 'undefined' ? window : this);
