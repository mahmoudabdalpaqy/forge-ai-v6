// The app16 tool-loop ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app16.js),
// with the previous binding _ask16 renamed to prev. Byte for byte otherwise. (It is prev, not base, because the wrapper
// already declares its own local `base` for the rewritten message list.)
  var prev = ask;
  ask = async function (msgs, d, opt) {
    var main = msgs && msgs[0] && typeof msgs[0].content === 'string' && msgs[0].content.startsWith(SYS.slice(0, 60));
    if (!agentOn() || !main || (opt && opt.list)) return prev(msgs, d, opt);
    var last = msgs[msgs.length - 1], text = last && typeof last.content === 'string' ? last.content : '';
    var ins = A.instructions(T, text, null);
    if (!ins) return prev(msgs, d, opt);
    var base = msgs.slice(); base[0] = { role: 'system', content: msgs[0].content + '\n\n' + ins };
    var resultTexts = [];
    var convo = base, r, used = [];
    for (var round = 0; round <= A.MAX_ROUNDS; round++) {
      r = await prev(convo, d, opt);
      if (!r || !r.ok || typeof r.out !== 'string') return r;
      var calls = A.parseCalls(r.out);
      if (!calls.length || round === A.MAX_ROUNDS) break;
      // provenance: a run command that echoes earlier tool output, or runs a file the AI wrote this session, is flagged for the approver
      var hay = resultTexts.join('\n');
      calls.forEach(function (c) {
        if (!c.args || typeof c.args !== 'object') return;
        var hit = Object.keys(c.args).some(function (k) {
          var v = c.args[k];
          if (typeof v !== 'string') return false;
          if (v.length >= 8 && hay.indexOf(v) >= 0) return true;
          return changes.some(function (ch) { return ch.path && v.length >= 3 && (ch.path === v || ch.path.slice(-v.length - 1) === '/' + v || v.slice(-ch.path.length - 1) === '/' + ch.path); });
        });
        if (hit) c.args.fromContent = true;
      });
      var res = await A.runCalls(calls, T, toolMode(), {
        before: function (t, c) { add('sys', t.risk === 'run' ? S16('shell.tools.note.tool.ask', { id: t.id }, 'Tool: ' + t.id + ' (asked for your approval on the computer helper)') : S16('shell.tools.note.tool', { id: t.id }, 'Tool: ' + t.id)); },
        after: function (t, c, x) { used.push(t.id + (x.ok ? '' : ' (failed)')); if (t.id === 'fs.write' && x.ok && x.result && x.result.undoId) { changes.push({ path: x.result.path, undoId: x.result.undoId, created: x.result.created }); add('sys', S16('shell.tools.note.wrote', { path: x.result.path }, 'Wrote ' + x.result.path + '. Undo is in Tools > Files changed.')); } }
      });
      var fmt = A.formatResults(res); resultTexts.push(fmt);
      convo = convo.concat([{ role: 'assistant', content: r.out }, { role: 'user', content: fmt + '\nContinue. If you have what you need, answer the user now without a tool block.' }]);
    }
    r.out = A.stripCalls(r.out) || 'Done.';
    if (used.length) r.out += '\n\n(Tools used: ' + used.join(', ') + ')';
    return r;
  };
