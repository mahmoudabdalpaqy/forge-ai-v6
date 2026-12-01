// Ambient declarations for the V5 script-loader runtime globals.
// Forge is created at runtime by core/forge-bus.js (root.Forge = {}).
// JSZip / loadPyodide are CDN-injected vendor globals (app.js, app2.js) — ADR-008 offline debt, P7/P9.
declare var Forge: any; // var, not const: the runtime assigns root.Forge, so globalThis.Forge must type-check
type ErrorCode = string; // bundles lose the contracts typedef when esbuild strips comments; the runtime check is isErrorCode
declare const JSZip: any;
declare const loadPyodide: any;
