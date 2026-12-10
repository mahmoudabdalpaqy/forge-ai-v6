// The first app15 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app15.js, lines 10-19),
// with _ask15 renamed to base. Byte for byte otherwise.
  var base = ask;
  ask = async function (msgs, d, opt) {
    var r = await base(msgs, d, opt);
    if (on('paths') && r && r.ok && typeof r.out === 'string' && !(opt && opt.list)) {
      var s = H.sanitizeReplyPaths(r.out);
      if (s.dropped.length) { r.out = s.text; try { Forge.errors.record(new Error('blocked unsafe path'), 'UNSAFE_PATH_BLOCKED', { count: s.dropped.length }); } catch (e) {} }
    }
    return r;
  };
