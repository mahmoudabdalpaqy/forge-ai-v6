// Ambient declarations for the V5 script-loader runtime globals.
// Forge is created at runtime by core/forge-bus.js (root.Forge = {}).
// JSZip / loadPyodide are CDN-injected vendor globals (app.js, app2.js) — ADR-008 offline debt, P7/P9.
declare const Forge: any;
declare const JSZip: any;
declare const loadPyodide: any;
