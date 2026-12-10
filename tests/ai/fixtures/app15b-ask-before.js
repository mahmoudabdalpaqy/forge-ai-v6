// The second app15 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app15.js, lines 96-105),
// with _ask15b renamed to base. Byte for byte otherwise.
  var base = ask;
  ask = async function (msgs, d, opt) {
    var r = await base(msgs, d, opt);
    if (on('limits') && r && r.ok && typeof r.out === 'string' && !(opt && opt.list)) {
      var c = H.capReply(r.out, files);
      if (c.dropped.length) { r.out = c.text; capNote = c.dropped; }
    }
    return r;
  };
