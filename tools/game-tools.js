// tools/game-tools.js: game-making tools. Plain code. Templates, deterministic SVG sprites and palettes, and a build check.
(function (root) {
  'use strict';
  var T = root.Forge && root.Forge.tools; if (!T) return;
  var TPL = root.Forge.gameTemplates || {};
  function H() { return root.Forge.helper; }
  var nameRe = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, colorRe = /^#[0-9a-fA-F]{6}$/;
  function hex(n) { return ('0' + Math.max(0, Math.min(255, Math.round(n))).toString(16)).slice(-2); }
  function shade(c, k) { var r = parseInt(c.slice(1, 3), 16), g = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16); return '#' + hex(r * k) + hex(g * k) + hex(b * k); }
  function rng(seed) { var s = 2166136261; String(seed).split('').forEach(function (ch) { s = Math.imul(s ^ ch.charCodeAt(0), 16777619) >>> 0; }); return function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
  var SPRITES = {
    ship: function (c) { return '<polygon points="32,6 54,54 32,44 10,54" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="3" stroke-linejoin="round"/><circle cx="32" cy="30" r="5" fill="' + shade(c, 1.5) + '"/>'; },
    coin: function (c) { return '<circle cx="32" cy="32" r="24" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="4"/><circle cx="32" cy="32" r="14" fill="none" stroke="' + shade(c, 0.75) + '" stroke-width="3"/>'; },
    heart: function (c) { return '<path d="M32 56 C8 38 8 14 24 14 C29 14 32 18 32 20 C32 18 35 14 40 14 C56 14 56 38 32 56Z" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="3" stroke-linejoin="round"/>'; },
    star: function (c) { return '<polygon points="32,6 39,25 59,25 43,37 49,57 32,45 15,57 21,37 5,25 25,25" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="3" stroke-linejoin="round"/>'; },
    tile: function (c) { return '<rect x="2" y="2" width="60" height="60" rx="6" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="3"/><rect x="10" y="10" width="44" height="44" rx="4" fill="' + shade(c, 1.15) + '"/>'; },
    slime: function (c) { return '<path d="M8 54 C6 30 18 14 32 14 C46 14 58 30 56 54Z" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="3" stroke-linejoin="round"/><circle cx="23" cy="36" r="5" fill="#fff"/><circle cx="41" cy="36" r="5" fill="#fff"/><circle cx="24" cy="37" r="2.5" fill="#111"/><circle cx="42" cy="37" r="2.5" fill="#111"/>'; },
    gem: function (c) { return '<polygon points="32,6 54,24 32,58 10,24" fill="' + c + '" stroke="' + shade(c, 0.6) + '" stroke-width="3" stroke-linejoin="round"/><polygon points="32,6 44,24 32,58 20,24" fill="' + shade(c, 1.25) + '" opacity=".6"/>'; }
  };
  function reg(def) { T.register(def); }
  reg({ id: 'game.templates', group: 'gamedev', tier: 'browser', risk: 'read', title: 'Game templates', desc: 'List the starter games Forge can create: web-canvas, godot-2d, pygame, cpp-cmake.', args: {}, keywords: ['game', 'template', 'starter', 'new game', 'لعبة'], check: async function () { if (!Object.keys(TPL).length) throw new Error('no templates'); },
    run: async function () { return Object.keys(TPL).map(function (k) { return { id: k, title: TPL[k].title, run: TPL[k].run, files: Object.keys(TPL[k].files) }; }); } });
  reg({ id: 'game.sprite', group: 'gamedev', tier: 'browser', risk: 'read', title: 'Make a sprite (SVG)', desc: 'Draw a 64x64 SVG sprite in code. kind: ship, coin, heart, star, tile, slime, gem. color: #rrggbb. No stock images.', args: { kind: { type: 'string', required: true }, color: 'string' }, keywords: ['sprite', 'icon', 'image', 'art', 'character', 'coin', 'ship', 'heart', 'gem', 'tile'], check: async function () { SPRITES.ship('#44aaff'); },
    run: async function (a) { var f = SPRITES[String(a.kind).toLowerCase()]; if (!f) throw new Error('kind must be one of: ' + Object.keys(SPRITES).join(', ')); var c = a.color || '#4aa8ff'; if (!colorRe.test(c)) throw new Error('color must look like #4aa8ff'); return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">' + f(c) + '</svg>'; } });
  reg({ id: 'game.palette', group: 'gamedev', tier: 'browser', risk: 'read', title: 'Color palette', desc: 'Make a 6-color palette from a word (same word, same palette).', args: { seed: { type: 'string', required: true } }, keywords: ['palette', 'colors', 'colour', 'theme'], check: async function () { },
    run: async function (a) { var r = rng(a.seed), h0 = r() * 360, out = []; function hsl(h, s, l) { s /= 100; l /= 100; var k = function (n) { return (n + h / 30) % 12; }, aa = s * Math.min(l, 1 - l), f = function (n) { return l - aa * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))); }; return '#' + hex(255 * f(0)) + hex(255 * f(8)) + hex(255 * f(4)); } [[0, 45, 14], [0, 35, 26], [0, 70, 55], [30, 70, 60], [180, 60, 55], [200, 20, 92]].forEach(function (x) { out.push(hsl((h0 + x[0]) % 360, x[1], x[2])); }); return { background: out[0], surface: out[1], accent: out[2], accent2: out[3], accent3: out[4], text: out[5] }; } });
  reg({ id: 'game.scaffold', group: 'gamedev', tier: 'pc', risk: 'write', title: 'Create a starter game', desc: 'Write a complete starter game into a new folder in the project. template: web-canvas, godot-2d, pygame, cpp-cmake. name: folder name.', args: { template: { type: 'string', required: true }, name: { type: 'string', required: true } }, keywords: ['game', 'new', 'create', 'start', 'scaffold', 'project', 'لعبة'],
    check: async function () { await H().call('/info'); },
    run: async function (a) {
      var t = TPL[a.template]; if (!t) throw new Error('template must be one of: ' + Object.keys(TPL).join(', '));
      if (!nameRe.test(a.name)) throw new Error('name: letters, numbers, - and _ only');
      var written = [], files = Object.keys(t.files);
      for (var i = 0; i < files.length; i++) { var r = await H().call('/fs/write', { path: a.name + '/' + files[i], content: t.files[files[i]] }); written.push({ path: r.path, undoId: r.undoId, created: r.created }); }
      return { template: a.template, folder: a.name, files: written.map(function (w) { return w.path; }), undo: written.map(function (w) { return w.undoId; }), how_to_run: t.run };
    } });
  // build check: picks the right real checks for what is in the folder
  reg({ id: 'game.verify', group: 'gamedev', tier: 'pc', risk: 'run', title: 'Check a game project', desc: 'Look at the project folder and run the matching real checks (Godot script check, Python compile, CMake build and tests, JavaScript syntax). Each command asks for approval. Returns the real output.', args: { project: { type: 'string', required: true } }, keywords: ['check', 'verify', 'test', 'build', 'game', 'compile'],
    check: async function () { await H().call('/toolchains'); },
    run: async function (a) {
      if (!nameRe.test(a.project)) throw new Error('project: a folder name inside the allowed folder');
      var ls = await H().call('/fs/list', { path: a.project }), names = ls.entries.map(function (e) { return e.name; }), tc = (await H().call('/toolchains')).tools, steps = [], out = [];
      var has = function (n) { return names.indexOf(n) >= 0; }, ext = function (e) { return names.filter(function (n) { return n.slice(-e.length) === e && /^[A-Za-z0-9_.-]+$/.test(n) && n[0] !== '-'; }); };
      if (has('project.godot') && tc.godot) ext('.gd').slice(0, 3).forEach(function (f) { steps.push(['godot', ['--headless', '--check-only', '--script', f]]); });
      if (has('project.godot') && !tc.godot) out.push('Godot is not installed (or not named "godot" on PATH): .gd scripts were not checked.');
      ext('.py').slice(0, 4).forEach(function (f) { if (tc.python) steps.push(['python', ['-m', 'py_compile', f]]); });
      if (has('CMakeLists.txt') && tc.cmake) { steps.push(['cmake', ['-S', '.', '-B', 'build']]); steps.push(['cmake', ['--build', 'build', '--config', 'Debug']]); steps.push(['ctest', ['--test-dir', 'build', '-C', 'Debug', '--output-on-failure']]); }
      ext('.js').slice(0, 3).forEach(function (f) { if (tc.node) steps.push(['node', ['--check', f]]); });
      if (!steps.length) return 'Nothing to check: no known game files or the needed program is not installed. ' + out.join(' ');
      steps = steps.slice(0, 8);
      for (var i = 0; i < steps.length; i++) { var r = await H().run(steps[i][0], steps[i][1], a.project); out.push(steps[i][0] + ' ' + steps[i][1].join(' ') + ' -> exit ' + r.exit + (r.output ? '\n' + r.output.slice(0, 800) : '')); }
      return out.join('\n');
    } });
})(typeof globalThis !== 'undefined' ? globalThis : this);
