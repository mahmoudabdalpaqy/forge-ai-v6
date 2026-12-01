// core/forge-helper-paths.js
// Forge V6 P5 review round 1 (finding P5-1): the helper-path classification, defined ONCE and shared by the broker,
// helper trust and the policy layer. Before this file each layer kept its own list and they diverged: estop and the
// policy guarded run() but not call('/run'). One map now decides for every layer:
//   kind 'read'  - no outside effect; stays open even during an emergency stop (read/plan-only).
//   kind 'write' - mutates through the helper; refused on estop and when no boundary exists.
//   kind 'run'   - starts a process; refused on estop and when no boundary exists, concurrency- and timeout-capped.
//   kind 'auth'  - the human's channel (approve/kill/pair/revoke); NEVER refused by broker/trust/policy: the stop
//                  button always works. Carries no permission mapping on purpose.
//   kind 'unknown' - anything not listed: every layer refuses it when its flag is on (fail closed).
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before core/forge-helper-paths.js');

  var PATHS = {
    '/fs/read': { kind: 'read', permission: 'file.read' },
    '/fs/list': { kind: 'read', permission: 'file.read' },
    '/fs/search': { kind: 'read', permission: 'file.read' },
    '/info': { kind: 'read', permission: 'file.read' },
    '/toolchains': { kind: 'read', permission: 'file.read' },
    '/approvals': { kind: 'read', permission: 'file.read' },
    '/log': { kind: 'read', permission: 'file.read' },
    '/health': { kind: 'read', permission: 'file.read' },
    '/run/status': { kind: 'read', permission: 'file.read' },
    '/fs/write': { kind: 'write', permission: 'file.write' },
    '/fs/undo': { kind: 'write', permission: 'file.write' },
    '/run': { kind: 'run', permission: 'terminal.execute' },
    // The human's channel: never brokered, never estop-refused, never policy-gated.
    '/run/kill': { kind: 'auth', permission: null },
    '/approve': { kind: 'auth', permission: null },
    '/pair': { kind: 'auth', permission: null },
    '/revoke': { kind: 'auth', permission: null },
  };

  function classify(p) {
    var row = Object.prototype.hasOwnProperty.call(PATHS, p) ? PATHS[p] : null;
    if (!row) return { kind: 'unknown', permission: null };
    return { kind: row.kind, permission: row.permission };
  }

  var api = Object.freeze({
    classify: classify,
    paths: function () { return Object.keys(PATHS); },
    isEffect: function (p) { var k = classify(p).kind; return k === 'write' || k === 'run' || k === 'unknown'; },
  });
  Forge.helperPaths = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-helper-paths', { layer: 'core', responsibility: 'The single helper-path classification shared by broker, helper trust and policy (P5-1)', exports: ['Forge.helperPaths'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
