// core/forge-tools.js: the tool registry. Plain code. A tool is a small record with a kill switch.
// Switches (localStorage): forge.tools=off (all), forge.tools.<group>=off, forge.tool.<id>=off.
(function (root) {
  'use strict';
  var reg = {}, order = [], ctx = { store: null, fetch: null, helper: null };
  function hp() { return ctx.helper || (root.Forge && root.Forge.helper) || null; }
  function store() { return ctx.store || (root.localStorage || { getItem: function () { return null; }, setItem: function () {} }); }
  function sw(k) { try { return store().getItem(k); } catch (e) { return null; } }
  var RISKS = { read: 1, write: 1, run: 1 }, TIERS = { browser: 1, pc: 1 };

  function register(def) {
    if (!def || typeof def.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,48}$/.test(def.id)) throw new Error('bad tool id');
    if (reg[def.id]) throw new Error('duplicate tool ' + def.id);
    if (!TIERS[def.tier]) throw new Error('bad tier for ' + def.id);
    if (!RISKS[def.risk]) throw new Error('bad risk for ' + def.id);
    if (typeof def.run !== 'function') throw new Error('no run for ' + def.id);
    if (typeof def.group !== 'string' || !def.group) throw new Error('no group for ' + def.id);
    reg[def.id] = Object.freeze({ id: def.id, group: def.group, tier: def.tier, risk: def.risk, title: def.title || def.id, desc: def.desc || '', args: def.args || {}, keywords: def.keywords || [], defaultOn: def.defaultOn !== false, needsHelper: def.tier === 'pc', check: def.check || null, run: def.run });
    order.push(def.id);
    return def.id;
  }
  function enabled(id) {
    var t = reg[id]; if (!t) return false;
    if (sw('forge.tools') === 'off') return false;
    if (sw('forge.tools.' + t.group) === 'off') return false;
    var own = sw('forge.tool.' + id);
    if (own === 'off') return false;
    if (own === 'on') return true;
    return t.defaultOn;
  }
  function all() { return order.map(function (i) { return reg[i]; }); }
  function list(o) {
    o = o || {};
    return all().filter(function (t) { return (!o.tier || t.tier === o.tier) && (!o.group || t.group === o.group) && (o.includeOff || enabled(t.id)); });
  }
  function groups() { var g = {}; all().forEach(function (t) { (g[t.group] = g[t.group] || []).push(t.id); }); return g; }
  function setSwitch(key, on) { store().setItem(key, on ? 'on' : 'off'); }
  function checkArgs(t, a) {
    a = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
    var out = {};
    Object.keys(t.args).forEach(function (k) {
      var spec = t.args[k], typ = typeof spec === 'string' ? spec : spec.type, req = typeof spec === 'object' && spec.required, v = a[k];
      if (v == null) { if (req) throw new Error('missing argument: ' + k); return; }
      if (typ === 'string' && typeof v !== 'string') v = String(v);
      if (typ === 'number') { v = Number(v); if (!isFinite(v)) throw new Error('bad number: ' + k); }
      if (typ === 'string[]') { if (!Array.isArray(v) || v.some(function (x) { return typeof x !== 'string'; })) throw new Error('bad list: ' + k); }
      if (typ === 'string' && v.length > 20000) throw new Error('argument too long: ' + k);
      out[k] = v;
    });
    return out;
  }
  async function run(id, args) {
    var t = reg[id]; if (!t) return { ok: false, error: 'unknown tool: ' + id };
    if (!enabled(id)) return { ok: false, error: 'tool is switched off: ' + id };
    if (t.needsHelper && !(hp() && hp().connected && hp().connected())) return { ok: false, error: 'this tool needs the Desktop helper on your computer (not connected)' };
    var a; try { a = checkArgs(t, args); } catch (e) { return { ok: false, error: e.message }; }
    var t0 = Date.now();
    try { var r = await t.run(a, Object.assign({}, ctx, { helper: hp() })); return { ok: true, tool: id, ms: Date.now() - t0, result: r }; }
    catch (e) { return { ok: false, tool: id, error: String(e && e.message || e).slice(0, 500) }; }
  }
  // Health: run each tool's own small check; tools without one are "untested".
  async function health(o) {
    var res = {};
    var ts = list(o);
    for (var i = 0; i < ts.length; i++) {
      var t = ts[i];
      if (!t.check) { res[t.id] = 'untested'; continue; }
      if (t.needsHelper && !(hp() && hp().connected && hp().connected())) { res[t.id] = 'needs-helper'; continue; }
      try { await t.check(Object.assign({}, ctx, { helper: hp() })); res[t.id] = 'ok'; } catch (e) { res[t.id] = 'fail: ' + String(e && e.message || e).slice(0, 80); }
    }
    return res;
  }
  // Plain-code relevance: which tools to describe to the model. No AI.
  function select(text, o) {
    o = o || {}; var q = String(text || '').toLowerCase(); var max = o.max || 12;
    var avail = list({ tier: o.tier }); var scored = [];
    avail.forEach(function (t) {
      var s = 0; if (t.needsHelper && !(hp() && hp().connected && hp().connected())) return;
      t.keywords.concat([t.group, t.id.split('.')[0]]).forEach(function (k) { if (k && q.indexOf(String(k).toLowerCase()) >= 0) s += 2; });
      if (t.group === 'files' || t.group === 'project') s += 1;
      if (s > 0) scored.push([s, t]);
    });
    scored.sort(function (a, b) { return b[0] - a[0]; });
    return scored.slice(0, max).map(function (x) { return x[1]; });
  }
  function describe(ts) {
    return ts.map(function (t) { return '- ' + t.id + '(' + Object.keys(t.args).join(', ') + '): ' + t.desc + (t.risk !== 'read' ? ' [' + t.risk + ']' : ''); }).join('\n');
  }
  function configure(c) { Object.keys(c || {}).forEach(function (k) { ctx[k] = c[k]; }); return ctx; }
  var api = { register: register, enabled: enabled, list: list, all: all, groups: groups, run: run, health: health, select: select, describe: describe, configure: configure, setSwitch: setSwitch, get: function (id) { return reg[id] || null; }, count: function () { return order.length; } };
  if (root.Forge) { root.Forge.tools = api; if (root.Forge.modules && root.Forge.modules.register) root.Forge.modules.register('core/forge-tools', { layer: 'core', responsibility: 'Tool registry with kill switches, health checks and rule-based tool selection', exports: ['Forge.tools'] }); }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
