// core/forge-helper-client.js: talks to the Desktop helper (127.0.0.1 or your own Tailscale address).
// The helper token is stored on this device only. It is not a model key.
(function (root) {
  'use strict';
  var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0.1:8765';
  var S = null, F = null, listeners = [], resolvedListeners = [];
  function st() { return S || root.localStorage; }
  function fetcher() { return F || root.fetch.bind(root); }
  function url() { return (st().getItem(KU) || DEF).replace(/\/$/, ''); }
  function token() { return st().getItem(KT) || ''; }
  function okUrl(u) { try { var x = new URL(u); return (x.protocol === 'http:' && (x.hostname === '127.0.0.1' || x.hostname === 'localhost')) || (x.protocol === 'https:' && /\.ts\.net$/.test(x.hostname)); } catch (e) { return false; } }
  async function raw(method, p, body, tok) {
    var h = { 'content-type': 'application/json' }; if (tok) h.authorization = 'Bearer ' + tok;
    var r = await fetcher()(url() + p, { method: method, headers: h, body: body && method !== 'GET' ? JSON.stringify(body) : undefined });
    var j = null; try { j = await r.json(); } catch (e) { /* not json */ }
    if (!r.ok) { var e = new Error((j && j.error) || ('helper error ' + r.status)); e.status = r.status; throw e; }
    return j;
  }
  var api = {
    configure: function (c) { if (c.store) S = c.store; if (c.fetch) F = c.fetch; },
    url: url, okUrl: okUrl,
    setUrl: function (u) { if (!okUrl(u)) throw new Error('Only http://127.0.0.1:PORT, http://localhost:PORT or your https://NAME.ts.net address is allowed'); st().setItem(KU, u.replace(/\/$/, '')); },
    connected: function () { return !!token(); },
    ping: async function () { try { var j = await raw('GET', '/health'); return !!(j && j.ok); } catch (e) { return false; } },
    pair: async function (code) { var j = await raw('POST', '/pair', { code: String(code).trim() }); st().setItem(KT, j.token); return true; },
    disconnect: async function () { try { await raw('POST', '/revoke', {}, token()); } catch (e) { /* already gone */ } st().removeItem(KT); },
    call: async function (p, body) { try { return await raw(p === '/info' || p === '/toolchains' || p === '/approvals' || p === '/log' ? 'GET' : 'POST', p, body || {}, token()); } catch (e) { if (e.status === 401 || e.status === 423) st().removeItem(KT); throw e; } },
    onApproval: function (fn) { listeners.push(fn); },
    onApprovalResolved: function (fn) { resolvedListeners.push(fn); },
    approve: function (id, yes) { return raw('POST', '/approve', { id: id, approve: !!yes }, token()); },
    kill: function (id) { return raw('POST', '/run/kill', { id: id }, token()); },
    // run a command: the helper asks for approval; we poll until it finishes, is denied, or times out
    run: async function (program, args, cwd, timeout, meta) {
      var r = await api.call('/run', { program: program, args: args || [], cwd: cwd, timeout: timeout, fromContent: meta && meta.fromContent ? meta.fromContent : undefined });
      var mode = r.approveMode || null;
      var resolved = function (status) { resolvedListeners.forEach(function (fn) { try { fn({ id: r.id, status: status, approveMode: mode }); } catch (e) { /* ui error */ } }); };
      listeners.forEach(function (fn) { try { fn({ id: r.id, command: r.command, cwd: r.cwd, flags: r.flags, approveMode: mode }); } catch (e) { /* ui error */ } });
      var until = Date.now() + ((timeout || 60) + 300) * 1000;
      while (Date.now() < until) {
        await new Promise(function (res) { setTimeout(res, 700); });
        var s = await api.call('/run/status', { id: r.id });
        if (s.status === 'done') { resolved('done'); return s.result; }
        if (s.status === 'denied') { resolved('denied'); throw new Error('you denied this command'); }
        if (s.status === 'skipped') { resolved('skipped'); throw new Error((s.result && s.result.output) || 'not started: another command is still running'); }
      }
      try { await api.kill(r.id); } catch (e) { /* ignore */ }
      resolved('timeout');
      throw new Error('no answer in time; command cancelled');
    }
  };
  if (root.Forge) { root.Forge.helper = api; if (root.Forge.modules && root.Forge.modules.register) root.Forge.modules.register('core/forge-helper-client', { layer: 'core', responsibility: 'Client for the local Desktop helper: pairing, file calls, approved commands', exports: ['Forge.helper'] }); }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
