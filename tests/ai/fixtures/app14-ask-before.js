// The app14 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app14.js, lines 50-60),
// with _ask14 renamed to base. Byte for byte otherwise.
  var base = ask, lastNorm = null;
  ask = async function (msgs, d, opt) {
    var r = await base(msgs, d, opt);
    var main = msgs && msgs[0] && typeof msgs[0].content === 'string' && msgs[0].content.startsWith(SYS.slice(0, 60));
    lastNorm = null;
    if (main && !(opt && opt.list) && r && r.ok && typeof r.out === 'string') {
      var n = E.normalizeReply(r.out); lastNorm = n; r.out = n.text;
    }
    return r;
  };
