// Ambient declarations for the V5 script-loader runtime globals.
// Forge is created at runtime by core/forge-bus.js (root.Forge = {}).
// JSZip / loadPyodide are CDN-injected vendor globals (app.js, app2.js) — ADR-008 offline debt, P7/P9.
declare var Forge: any; // var, not const: the runtime assigns root.Forge, so globalThis.Forge must type-check
// Created by packages/tool-runtime/browser-entry.js through core/forge-v6-tools.bundle.js: the tool runtime, its label table and
// the shell's string table. app16 draws the tool list's names from it, so one tool cannot read Arabic in one panel and English in another.
declare var ForgeToolRuntime: any;
type ErrorCode = string; // bundles lose the contracts typedef when esbuild strips comments; the runtime check is isErrorCode
declare const JSZip: any;
declare const loadPyodide: any;
