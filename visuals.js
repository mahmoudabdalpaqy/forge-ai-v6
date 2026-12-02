// Forge visuals: a deep-tech "code" background and a "brain at work" indicator.
// Pure SVG + CSS, no images, no network, no external assets. Original artwork.
// Respects prefers-reduced-motion (static picture, no animation). Light on phones.
(function (root) {
  'use strict';
  var doc = root.document;
  if (!doc || typeof doc.createElement !== 'function' || !doc.body || typeof doc.body.insertBefore !== 'function') return;
  if (typeof doc.querySelector !== 'function') return;

  var NS = 'http://www.w3.org/2000/svg';

  var css = [
    '#forge-bg{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden;background:radial-gradient(120% 90% at 70% 10%,#14233f 0%,#0c1424 45%,#080b12 100%)}',
    '#forge-bg canvas{position:absolute;inset:0;width:100%;height:100%;display:block}',
    '#forge-bg .vig{position:absolute;inset:0;background:radial-gradient(ellipse 80% 80% at 50% 50%,rgba(0,0,0,0) 40%,rgba(0,0,0,.6) 100%)}',
    '#forge-bg .scrim{position:absolute;inset:0;background:linear-gradient(180deg,rgba(6,10,20,.50),rgba(6,10,20,.28) 40%,rgba(6,10,20,.55))}',
    '#forge-bg .flow{stroke-dasharray:6 14;animation:fb-flow 7s linear infinite}',
    '#forge-bg .flow.s{animation-duration:11s}',
    '#forge-bg .blink{animation:fb-blink 4.5s ease-in-out infinite}',
    '#forge-bg .blink.b{animation-delay:1.7s}',
    '@keyframes fb-flow{to{stroke-dashoffset:-200}}',
    '@keyframes fb-blink{0%,100%{opacity:.25}50%{opacity:1}}',
    '#how #howx{position:sticky;bottom:6px;width:100%;margin-top:12px;box-shadow:0 0 0 6px var(--p)}',
    '#app{position:relative;z-index:1;background:transparent}',
    'main{background:transparent}',
    '#log .sys{text-shadow:0 1px 3px #000,0 0 8px #000;color:#b8c3d9}',
    '#log .a,#log .u{box-shadow:0 2px 10px rgba(0,0,0,.35)}',
    '#log .a{background:rgba(31,36,48,.93)}',
    '#log .u{background:rgba(36,48,73,.95)}',
    '#brain-work{display:none;align-items:center;gap:12px;margin:0 10px 8px;padding:8px 12px;border:1px solid #2f4a78;border-radius:14px;background:rgba(10,18,34,.92);box-shadow:0 0 18px rgba(80,150,255,.18)}',
    '#brain-work.on{display:flex}',
    '#brain-work svg{width:132px;height:84px;flex:none}',
    '#brain-work .bw-t{font-size:13px;color:#cfe0ff;line-height:1.35}',
    '#brain-work .bw-t b{display:block;color:#8fc0ff;font-size:14px}',
    '#brain-work .bw-in{stroke-dasharray:5 9;animation:bw-in 1.1s linear infinite}',
    '#brain-work .bw-in.d{animation-duration:1.6s}',
    '#brain-work .bw-n{animation:bw-pulse 1.4s ease-in-out infinite;transform-box:fill-box;transform-origin:center}',
    '#brain-work .bw-n.b{animation-delay:.45s}#brain-work .bw-n.c{animation-delay:.9s}',
    '#brain-work .bw-g{animation:bw-glow 2.2s ease-in-out infinite}',
    '#brain-work .bw-steps{display:flex;gap:5px;margin:4px 0;flex-wrap:wrap}',
    '#brain-work .bw-steps i{font-style:normal;font-size:11px;padding:1px 7px;border-radius:9px;border:1px solid #2f4a78;color:#6f86ad;background:rgba(20,36,66,.6)}',
    '#brain-work .bw-steps i.on{color:#07121f;background:#7cf0ff;border-color:#7cf0ff;box-shadow:0 0 8px rgba(124,240,255,.6)}',
    '#brain-work .bw-steps i.done{color:#9bf3b8;border-color:#2f7a52}',
    '#brain-work .bw-s{font-size:11px;color:#8fa6cc;font-variant-numeric:tabular-nums}',
    '#brain-work.st-write .bw-in{animation-duration:.55s}#brain-work.st-write .bw-n{animation-duration:.7s}',
    '#brain-work.st-files .bw-in{animation-duration:.4s}#brain-work.st-files .bw-n{animation-duration:.5s}',
    '#brain-work.st-done .bw-in,#brain-work.st-done .bw-n,#brain-work.st-done .bw-g{animation:none}',
    '@keyframes bw-in{to{stroke-dashoffset:-28}}',
    '@keyframes bw-pulse{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1.25)}}',
    '@keyframes bw-glow{0%,100%{opacity:.35}50%{opacity:.8}}',
    '@media (prefers-reduced-motion:reduce){#forge-bg .flow,#forge-bg .blink,#brain-work .bw-in,#brain-work .bw-n,#brain-work .bw-g{animation:none!important}#forge-bg .blink{opacity:.7}#brain-work .bw-n{opacity:.9}}',
    '@media (max-width:600px){#forge-bg .desk{display:none}#brain-work svg{width:104px;height:66px}}'
  ].join('\n');

  function el(tag, attrs, parent) {
    var n = doc.createElementNS ? doc.createElementNS(NS, tag) : doc.createElement(tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  // Original procedural background on a canvas, cinematic and layered: light shafts, a rotating dotted globe
  // with arcs, holographic chart panels, a perspective grid floor, a drifting network mesh, falling data streams,
  // floating binary, soft bokeh discs, an anamorphic streak and a vignette. All drawn by code, no assets.
  // Sized to devicePixelRatio so it stays sharp on retina and 4K; 30 fps; paused when hidden;
  // lighter on phones; one still frame with reduced motion.
  function buildBackground() {
    var wrap = doc.createElement('div');
    wrap.id = 'forge-bg';
    wrap.setAttribute('aria-hidden', 'true');
    var cvS = doc.createElement('canvas');
    wrap.appendChild(cvS);
    var cv = doc.createElement('canvas');
    wrap.appendChild(cv);
    var vigEl = doc.createElement('div');
    vigEl.className = 'vig';
    wrap.appendChild(vigEl);
    var scrim = doc.createElement('div');
    scrim.className = 'scrim';
    wrap.appendChild(scrim);
    var ctx = cv.getContext && cv.getContext('2d');
    var sctx = cvS.getContext && cvS.getContext('2d');
    if (!ctx || !sctx) return wrap;
    var seed = 20260101;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    var W = 0, H = 0, dpr = 1, small = false, nodes = [], streams = [], bits = [], bokeh = [], land = [], arcs = [], base = null, vig = null;
    var sprites = {};
    // Quality tiers. Start from device hints (or ?fx= / localStorage forge.fx), then step down by itself if frames run slow.
    var TIERS = [{ dpr: 2, fps: 30 }, { dpr: 1.25, fps: 24 }, { dpr: 1, fps: 20 }], tier = 0, off = false;
    (function pick() {
      var want = '', m;
      try { m = /[?&]fx=(off|min|lite|full)/.exec(root.location.search); want = m ? m[1] : (root.localStorage && root.localStorage.getItem('forge.fx')) || ''; } catch (e) { }
      if (want === 'off') { off = true; return; }
      if (want === 'min') { tier = 2; return; }
      if (want === 'lite') { tier = 1; return; }
      if (want === 'full') { tier = 0; return; }
      tier = 0; // full look by default; the slow-frame watchdog lowers resolution/fps only if this device cannot keep up
    })();
    var reduce = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var CODE = ['const forge = await brain.think(prompt);', 'for (const f of plan.files) write(f.path, f.code);',
      'assert.equal(test(2, 3), 5); // ok', 'git commit -m "feat: ship it"', 'npm run build && npm test', 'def run(model): return model.generate()'];
    function mk(w, h) { var c = doc.createElement('canvas'); c.width = w; c.height = h; return c; }
    function sprite(col, ring) {
      var c = mk(128, 128), x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0, 'rgba(' + col + ',' + (ring ? .25 : .9) + ')');
      g.addColorStop(ring ? .78 : .5, 'rgba(' + col + ',' + (ring ? .45 : .35) + ')');
      g.addColorStop(ring ? .92 : 1, 'rgba(' + col + ',' + (ring ? .55 : 0) + ')');
      g.addColorStop(1, 'rgba(' + col + ',0)');
      x.fillStyle = g; x.fillRect(0, 0, 128, 128);
      return c;
    }
    function isLand(la, lo) {
      var v = Math.sin(lo * 2.1 + 1) * Math.cos(la * 3) + Math.sin(lo * 3.7 + la * 2.2) * .6 + Math.sin(la * 5 + lo) * .3;
      return v > .05 && Math.abs(la) < 1.3;
    }
    function setup() {
      var w = root.innerWidth || 1200, h = root.innerHeight || 800;
      small = w < 700;
      dpr = Math.min(root.devicePixelRatio || 1, TIERS[tier].dpr);
      W = w; H = h;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed = 20260101;
      sprites = { c: sprite('90,220,255', 0), cr: sprite('90,220,255', 1), m: sprite('255,70,140', 0), mr: sprite('255,70,140', 1), t: sprite('60,170,255', 1) };
      // cached backdrop
      base = mk(Math.round(w * dpr), Math.round(h * dpr)); var bx = base.getContext('2d'); bx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var g = bx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#040a18'); g.addColorStop(.55, '#061224'); g.addColorStop(1, '#09061a');
      bx.fillStyle = g; bx.fillRect(0, 0, w, h);
      var r1 = bx.createRadialGradient(w * .8, h * .12, 0, w * .8, h * .12, Math.max(w, h) * .7);
      r1.addColorStop(0, 'rgba(50,190,255,.34)'); r1.addColorStop(.4, 'rgba(30,110,220,.14)'); r1.addColorStop(1, 'rgba(30,110,220,0)');
      bx.fillStyle = r1; bx.fillRect(0, 0, w, h);
      var r2 = bx.createRadialGradient(w * .05, h * .98, 0, w * .05, h * .98, Math.max(w, h) * .6);
      r2.addColorStop(0, 'rgba(255,40,120,.26)'); r2.addColorStop(1, 'rgba(255,40,120,0)');
      bx.fillStyle = r2; bx.fillRect(0, 0, w, h);
      // globe land points
      land = []; var st = small ? .11 : .075, la, lo, n;
      for (la = -1.35; la < 1.35; la += st) {
        n = Math.max(1, Math.round(6.2832 * Math.cos(la) / st));
        for (var i = 0; i < n; i++) {
          lo = -3.1416 + 6.2832 * i / n;
          if (isLand(la, lo)) land.push([Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo)]);
        }
      }
      arcs = [];
      for (i = 0; i < (small ? 2 : 4); i++) arcs.push({ a: land[Math.floor(rnd() * land.length)], b: land[Math.floor(rnd() * land.length)], ph: rnd() });
      nodes = [];
      n = small ? 24 : Math.min(54, Math.round(w * h / 26000));
      for (i = 0; i < n; i++) { var z = .45 + rnd() * .55; nodes.push({ x: rnd() * w, y: rnd() * h * .72, z: z, vx: (rnd() - .5) * 10 * z, vy: (rnd() - .5) * 10 * z, hot: rnd() < .16, r: (1 + rnd() * 1.6) * z }); }
      streams = [];
      for (i = 0; i < (small ? 6 : 14); i++) streams.push({ x: rnd() * w, y: rnd() * h, len: 80 + rnd() * 160, sp: 40 + rnd() * 80, hot: rnd() < .2 });
      bits = [];
      for (i = 0; i < (small ? 20 : 44); i++) bits.push({ x: rnd() * w, y: rnd() * h, sp: 8 + rnd() * 16, c: rnd() < .5 ? '0' : '1', a: .10 + rnd() * .22, sz: 11 + Math.floor(rnd() * 8), hot: rnd() < .12 });
      bokeh = [];
      for (i = 0; i < (small ? 9 : 20); i++) {
        var big = i < (small ? 3 : 7);
        bokeh.push({ x: rnd() * w, y: rnd() * h, r: big ? 40 + rnd() * 70 : 9 + rnd() * 22, a: big ? .05 + rnd() * .07 : .08 + rnd() * .14, vx: (rnd() - .5) * (big ? 6 : 12), vy: -2 - rnd() * (big ? 4 : 9), k: rnd() < .72 ? (rnd() < .5 ? 'c' : 'cr') : (rnd() < .5 ? 'm' : 'mr'), ph: rnd() * 6 });
      }
      buildLayers();
    }
    function rot(p, A, T) {
      var x = p[0] * Math.cos(A) + p[2] * Math.sin(A), z = -p[0] * Math.sin(A) + p[2] * Math.cos(A), y = p[1];
      var y2 = y * Math.cos(T) - z * Math.sin(T), z2 = y * Math.sin(T) + z * Math.cos(T);
      return [x, y2, z2];
    }
    // Globe: the parts that never change between frames (glow, body, rims, latitude rings, the </> mark) are drawn once into a sprite.
    var gs = null;
    function globeGeom() {
      var R = small ? W * .36 : Math.min(W, H) * .27;
      return { R: R, cx: small ? W * .5 : W * .76, cy: small ? H * .27 : H * .4 };
    }
    function buildGlobeSprite() {
      var g = globeGeom(), R = g.R, cx = g.cx, cy = g.cy, S = R * 3.2, x0 = cx - R * 1.6, y0 = cy - R * 1.6;
      var c = mk(Math.max(2, Math.round(S * dpr)), Math.max(2, Math.round(S * dpr))), keep = ctx;
      ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, -x0 * dpr, -y0 * dpr);
      var gl = ctx.createRadialGradient(cx, cy, R * .85, cx, cy, R * 1.5);
      gl.addColorStop(0, 'rgba(70,200,255,.26)'); gl.addColorStop(1, 'rgba(70,200,255,0)');
      ctx.fillStyle = gl; ctx.fillRect(cx - R * 1.6, cy - R * 1.6, R * 3.2, R * 3.2);
      var body = ctx.createRadialGradient(cx - R * .3, cy - R * .35, R * .1, cx, cy, R);
      body.addColorStop(0, 'rgba(40,110,190,.30)'); body.addColorStop(1, 'rgba(6,20,50,.55)');
      ctx.fillStyle = body; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.2832); ctx.fill();
      ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(120,225,255,.55)'; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.2832); ctx.stroke();
      ctx.strokeStyle = 'rgba(120,225,255,.18)'; ctx.beginPath(); ctx.arc(cx, cy, R * 1.12, 0, 6.2832); ctx.stroke();
      ctx.strokeStyle = 'rgba(110,210,255,.10)'; ctx.lineWidth = 1;
      for (var lat = -60; lat <= 60; lat += 30) {
        ctx.beginPath(); var first = true;
        for (var lo = 0; lo <= 360; lo += 12) {
          var la = lat * .01745, lr = lo * .01745, q = rot([Math.cos(la) * Math.cos(lr), Math.sin(la), Math.cos(la) * Math.sin(lr)], 0, .38);
          if (q[2] > 0) { if (first) { ctx.moveTo(cx + q[0] * R, cy - q[1] * R); first = false; } else ctx.lineTo(cx + q[0] * R, cy - q[1] * R); } else first = true;
        }
        ctx.stroke();
      }
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(3, R * .035); ctx.strokeStyle = 'rgba(140,235,255,.16)';
      var e = R * .42; ctx.beginPath();
      ctx.moveTo(cx - e * .35, cy - e * .55); ctx.lineTo(cx - e * .85, cy); ctx.lineTo(cx - e * .35, cy + e * .55);
      ctx.moveTo(cx + e * .35, cy - e * .55); ctx.lineTo(cx + e * .85, cy); ctx.lineTo(cx + e * .35, cy + e * .55);
      ctx.moveTo(cx + e * .1, cy - e * .7); ctx.lineTo(cx - e * .1, cy + e * .7); ctx.stroke();
      ctx = keep;
      gs = { c: c, x: x0, y: y0, s: S };
    }
    var gpx = [], gpy = [], gpz = [];
    function globe(t) {
      var g = globeGeom(), R = g.R, cx = g.cx, cy = g.cy, A = t * .16, T = .38, i;
      if (gs) ctx.drawImage(gs.c, gs.x, gs.y, gs.s, gs.s);
      // land dots: rotate once, then one batched fill per brightness pass (was one fillRect call per dot)
      var cA = Math.cos(A), sA = Math.sin(A), cT = Math.cos(T), sT = Math.sin(T), ds = small ? 1.5 : 1.9, n = land.length;
      for (i = 0; i < n; i++) {
        var P = land[i], x = P[0] * cA + P[2] * sA, z = -P[0] * sA + P[2] * cA, y = P[1];
        gpx[i] = x; gpy[i] = y * cT - z * sT; gpz[i] = y * sT + z * cT;
      }
      for (var pass = 0; pass < 3; pass++) {
        ctx.fillStyle = pass === 0 ? 'rgba(90,200,255,.30)' : pass === 1 ? 'rgba(120,225,255,.6)' : 'rgba(190,245,255,.95)';
        ctx.beginPath();
        for (i = 0; i < n; i++) {
          var zz = gpz[i];
          if (zz <= 0) continue;
          if ((pass === 0 && zz < .35) || (pass === 1 && zz >= .35 && zz < .7) || (pass === 2 && zz >= .7)) ctx.rect(cx + gpx[i] * R - ds / 2, cy - gpy[i] * R - ds / 2, ds, ds);
        }
        ctx.fill();
      }
      // arcs with moving heads
      for (i = 0; i < arcs.length; i++) {
        var ar = arcs[i], u, prev = null, ph = (t * .12 + ar.ph) % 1;
        ctx.lineWidth = 1.4;
        for (u = 0; u <= 1.001; u += .04) {
          var ax = ar.a[0] + (ar.b[0] - ar.a[0]) * u, ay = ar.a[1] + (ar.b[1] - ar.a[1]) * u, az = ar.a[2] + (ar.b[2] - ar.a[2]) * u;
          var ln = Math.sqrt(ax * ax + ay * ay + az * az) || 1, lift = 1 + Math.sin(u * 3.1416) * .22;
          var pr = rot([ax / ln * lift, ay / ln * lift, az / ln * lift], A, T);
          if (prev && pr[2] > 0 && prev[2] > 0) {
            ctx.strokeStyle = 'rgba(255,90,150,' + (.15 + .6 * Math.max(0, 1 - Math.abs(u - ph) * 5)).toFixed(2) + ')';
            ctx.beginPath(); ctx.moveTo(cx + prev[0] * R, cy - prev[1] * R); ctx.lineTo(cx + pr[0] * R, cy - pr[1] * R); ctx.stroke();
          }
          if (pr[2] > 0 && Math.abs(u - ph) < .021) { ctx.fillStyle = 'rgba(255,140,190,.95)'; ctx.beginPath(); ctx.arc(cx + pr[0] * R, cy - pr[1] * R, 2.6, 0, 6.2832); ctx.fill(); }
          prev = pr;
        }
      }
    }
    function panel(x, y, w, h) {
      ctx.fillStyle = 'rgba(8,22,44,.45)'; ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = 'rgba(100,215,255,.30)'; ctx.lineWidth = 1; ctx.strokeRect(x + .5, y + .5, w, h);
      ctx.strokeStyle = 'rgba(120,235,255,.8)'; ctx.beginPath();
      ctx.moveTo(x, y + 10); ctx.lineTo(x, y); ctx.lineTo(x + 10, y); ctx.moveTo(x + w - 10, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - 10); ctx.stroke();
    }
    function charts(t) {
      var pw = Math.min(300, W * .24), ph = Math.min(120, H * .16), x = 30, y = H * .56, i;
      panel(x, y, pw, ph);
      ctx.strokeStyle = 'rgba(100,215,255,.10)'; ctx.beginPath();
      for (i = 1; i < 4; i++) { ctx.moveTo(x, y + ph * i / 4); ctx.lineTo(x + pw, y + ph * i / 4); } ctx.stroke();
      var N = 48, pts = [];
      for (i = 0; i < N; i++) { var u = i / (N - 1); pts.push([x + pw * u, y + ph * (.62 - .22 * Math.sin(u * 6 + t * .6) - .12 * Math.sin(u * 13 - t * .9) - .16 * u)]); }
      ctx.beginPath(); ctx.moveTo(pts[0][0], y + ph);
      for (i = 0; i < N; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.lineTo(x + pw, y + ph); ctx.closePath();
      var ag = ctx.createLinearGradient(0, y, 0, y + ph); ag.addColorStop(0, 'rgba(80,210,255,.30)'); ag.addColorStop(1, 'rgba(80,210,255,0)');
      ctx.fillStyle = ag; ctx.fill();
      ctx.strokeStyle = 'rgba(130,235,255,.9)'; ctx.lineWidth = 1.6; ctx.beginPath();
      for (i = 0; i < N; i++) { if (i) ctx.lineTo(pts[i][0], pts[i][1]); else ctx.moveTo(pts[i][0], pts[i][1]); } ctx.stroke();
      // bars
      var bx = x + pw + 24, bw = Math.min(180, W * .15), bn = 14;
      panel(bx, y, bw, ph);
      for (i = 0; i < bn; i++) {
        var hh = ph * (.18 + .5 * Math.abs(Math.sin(i * .7 + t * .8)) * (.6 + .4 * Math.sin(i * 1.9 + t * .3)));
        var hot = i % 5 === 3;
        ctx.fillStyle = hot ? 'rgba(255,90,150,.75)' : 'rgba(90,210,255,.65)';
        ctx.fillRect(bx + 8 + i * ((bw - 16) / bn), y + ph - 6 - hh, (bw - 16) / bn - 3, hh);
      }
      // donut
      var dx = bx + bw + 24 + 36, dy = y + ph / 2, dr = Math.min(36, ph * .36), a0 = -1.5708;
      var segs = [[.46, 'rgba(110,225,255,.85)'], [.27, 'rgba(255,90,150,.8)'], [.17, 'rgba(70,150,255,.8)']], sp = t * .25;
      ctx.lineWidth = 9;
      for (i = 0; i < segs.length; i++) { ctx.strokeStyle = segs[i][1]; ctx.beginPath(); ctx.arc(dx, dy, dr, a0 + sp, a0 + sp + 6.2832 * segs[i][0] - .12); ctx.stroke(); a0 += 6.2832 * segs[i][0]; }
    }
    // ---- layers ----
    // Static layer (drawn once per resize into its own canvas): backdrop, light shafts, grid verticals, horizon glow, code text, flare.
    // Vignette is a CSS gradient. Only the moving parts are redrawn each frame.
    var hzY = 0;
    function bitSprite(ch, sz, hot) {
      var key = ch + sz + (hot ? 'h' : 'c');
      if (bitSprites[key]) return bitSprites[key];
      var S = sz + 4, c = mk(Math.ceil(S * dpr), Math.ceil(S * dpr)), x = c.getContext('2d');
      x.setTransform(dpr, 0, 0, dpr, 0, 0); x.textBaseline = 'top'; x.font = sz + 'px ui-monospace,Menlo,Consolas,monospace';
      x.fillStyle = hot ? 'rgb(255,90,140)' : 'rgb(120,225,255)'; x.fillText(ch, 1, 1);
      return (bitSprites[key] = { c: c, s: S });
    }
    var bitSprites = {}, streamSpr = null;
    function lineSprite(col) {
      var c = mk(4, 128), x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 0, 128);
      g.addColorStop(0, 'rgba(' + col + ',0)'); g.addColorStop(1, 'rgba(' + col + ',.55)'); x.fillStyle = g; x.fillRect(0, 0, 4, 128); return c;
    }
    function drawStatic() {
      var keep = ctx, i; ctx = sctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cvS.width, cvS.height); ctx.drawImage(base, 0, 0); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      for (i = 0; i < 4; i++) {
        var ox = W * (.78 + i * .06), sw = Math.sin(i * 1.7) * W * .03, ang = -.5 - i * .17;
        var lg = ctx.createLinearGradient(ox, -20, ox + ang * H * .9, H * .9);
        lg.addColorStop(0, 'rgba(110,210,255,.13)'); lg.addColorStop(1, 'rgba(110,210,255,0)');
        ctx.fillStyle = lg; ctx.beginPath(); ctx.moveTo(ox - 10, -20); ctx.lineTo(ox + 40, -20);
        ctx.lineTo(ox + ang * H * .9 + sw + 170, H * .9); ctx.lineTo(ox + ang * H * .9 + sw - 90, H * .9); ctx.closePath(); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      var hz = H * .62, vx = W * .5, cols = small ? 12 : 24;
      hzY = hz;
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(90,210,255,.20)'; ctx.beginPath();
      for (i = -cols; i <= cols; i++) { ctx.moveTo(vx, hz); ctx.lineTo(vx + i * (W / cols) * 1.15, H); }
      ctx.stroke();
      var hg = ctx.createLinearGradient(0, hz - 30, 0, hz + 30); hg.addColorStop(0, 'rgba(90,210,255,0)'); hg.addColorStop(.5, 'rgba(120,230,255,.30)'); hg.addColorStop(1, 'rgba(90,210,255,0)');
      ctx.fillStyle = hg; ctx.fillRect(0, hz - 30, W, 60);
      if (!small) {
        ctx.textBaseline = 'top'; ctx.font = '15px ui-monospace,Menlo,Consolas,monospace'; ctx.fillStyle = 'rgba(140,200,255,.13)';
        for (i = 0; i < CODE.length; i++) ctx.fillText(CODE[i], i % 2 ? W * .36 : 36, H * .13 + i * (H * .085));
      }
      ctx.globalCompositeOperation = 'lighter';
      var fx = W * .82, fy = H * .1, fg = ctx.createLinearGradient(fx - W * .35, fy, fx + W * .35, fy);
      fg.addColorStop(0, 'rgba(90,200,255,0)'); fg.addColorStop(.5, 'rgba(170,240,255,.20)'); fg.addColorStop(1, 'rgba(90,200,255,0)');
      ctx.fillStyle = fg; ctx.fillRect(fx - W * .35, fy - 1.5, W * .7, 3);
      ctx.globalCompositeOperation = 'source-over';
      ctx = keep;
    }
    function buildLayers() {
      cvS.width = cv.width; cvS.height = cv.height; cvS.style.width = cv.style.width; cvS.style.height = cv.style.height;
      bitSprites = {}; streamSpr = { c: lineSprite('70,210,255'), h: lineSprite('255,60,120') };
      drawStatic(); buildGlobeSprite();
    }
    var segs = [[], [], [], [], [], [], [], []];
    function draw(t, dt) {
      var i, k, b;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // moving grid lines (verticals are in the static layer)
      var hz = hzY || H * .62;
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(90,210,255,.20)'; ctx.beginPath();
      var off = (t * .06) % 1;
      for (k = 0; k < 16; k++) { var z = (k + off) / 16, y = hz + (H - hz) * z * z; ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();
      globe(t);
      if (!small && W > 900) charts(t);
      // data streams: gradient sprites instead of a new gradient per stream per frame
      for (i = 0; i < streams.length; i++) {
        var s = streams[i];
        s.y += s.sp * dt; if (s.y - s.len > H) { s.y = -10; s.x = rnd() * W; }
        ctx.drawImage(s.hot ? streamSpr.h : streamSpr.c, s.x - .75, s.y - s.len, 1.5, s.len);
      }
      // network mesh: lines batched into a few strokes by brightness
      var lim = small ? 110 : 150, nn = nodes.length;
      for (b = 0; b < 8; b++) segs[b].length = 0;
      for (i = 0; i < nn; i++) {
        var a = nodes[i]; a.x += a.vx * dt; a.y += a.vy * dt;
        if (a.x < 0 || a.x > W) a.vx = -a.vx; if (a.y < 0 || a.y > H * .75) a.vy = -a.vy;
        for (k = i + 1; k < nn; k++) {
          var nb = nodes[k], dx = a.x - nb.x, dy = a.y - nb.y, d2 = dx * dx + dy * dy;
          if (d2 < lim * lim) {
            var bi = Math.min(3, Math.floor(Math.sqrt(d2) / lim * 4)) + (a.hot || nb.hot ? 4 : 0), sg = segs[bi];
            sg.push(a.x, a.y, nb.x, nb.y);
          }
        }
      }
      ctx.lineWidth = 1;
      for (b = 0; b < 8; b++) {
        var sgs = segs[b]; if (!sgs.length) continue;
        var al = (1 - ((b % 4) + .5) / 4) * .36 * .75;
        ctx.strokeStyle = (b > 3 ? 'rgba(255,80,130,' : 'rgba(90,210,255,') + al.toFixed(3) + ')';
        ctx.beginPath();
        for (k = 0; k < sgs.length; k += 4) { ctx.moveTo(sgs[k], sgs[k + 1]); ctx.lineTo(sgs[k + 2], sgs[k + 3]); }
        ctx.stroke();
      }
      for (i = 0; i < nn; i++) {
        var nd = nodes[i], gsz = nd.r * 9;
        ctx.globalAlpha = .5 * nd.z; ctx.drawImage(nd.hot ? sprites.m : sprites.c, nd.x - gsz / 2, nd.y - gsz / 2, gsz, gsz);
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(110,225,255,.7)'; ctx.beginPath();
      for (i = 0; i < nn; i++) { if (!nodes[i].hot) { ctx.moveTo(nodes[i].x + nodes[i].r, nodes[i].y); ctx.arc(nodes[i].x, nodes[i].y, nodes[i].r, 0, 6.2832); } }
      ctx.fill();
      ctx.fillStyle = 'rgba(255,80,130,.7)'; ctx.beginPath();
      for (i = 0; i < nn; i++) { if (nodes[i].hot) { ctx.moveTo(nodes[i].x + nodes[i].r, nodes[i].y); ctx.arc(nodes[i].x, nodes[i].y, nodes[i].r, 0, 6.2832); } }
      ctx.fill();
      // floating binary from pre-rendered glyph sprites
      for (i = 0; i < bits.length; i++) {
        var q = bits[i]; q.y -= q.sp * dt; if (q.y < -20) { q.y = H + 10; q.x = rnd() * W; q.c = rnd() < .5 ? '0' : '1'; }
        var bs = bitSprite(q.c, Math.round(q.sz), q.hot);
        ctx.globalAlpha = q.a; ctx.drawImage(bs.c, q.x - 1, q.y - 1, bs.s, bs.s);
      }
      ctx.globalAlpha = 1;
      // bokeh (additive, soft = depth of field)
      ctx.globalCompositeOperation = 'lighter';
      for (i = 0; i < bokeh.length; i++) {
        var o = bokeh[i]; o.x += o.vx * dt; o.y += o.vy * dt;
        if (o.y < -o.r * 2) { o.y = H + o.r; o.x = rnd() * W; } if (o.x < -o.r * 2) o.x = W + o.r; if (o.x > W + o.r * 2) o.x = -o.r;
        ctx.globalAlpha = o.a * (.75 + .25 * Math.sin(t * .6 + o.ph));
        ctx.drawImage(sprites[o.k], o.x - o.r, o.y - o.r, o.r * 2, o.r * 2);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    var pauseUntil = 0, last = 0, slowSum = 0, slowN = 0, running = false, raf = root.requestAnimationFrame ? root.requestAnimationFrame.bind(root) : function (f) { return setTimeout(function () { f(Date.now()); }, 33); };
    function loop(ts) {
      if (!running) return;
      raf(loop);
      if (doc.hidden) { last = ts; return; }
      if (Date.now() < pauseUntil) { last = ts; return; }
      var iv = 1000 / TIERS[tier].fps;
      if (ts - last < iv - 2) return;
      var gap = ts - (last || ts), dt = Math.min(.1, gap / 1000); last = ts;
      draw(ts / 1000, dt);
      // slow-frame watchdog: if frames arrive well late over ~25 frames, drop one quality tier; after the lowest, freeze to a still
      if (gap > 0) { slowSum += gap; slowN++; }
      if (slowN >= 25) {
        var avg = slowSum / slowN; slowSum = 0; slowN = 0;
        if (avg > iv * 1.7) {
          if (tier < TIERS.length - 1) { tier++; setup(); } else { running = false; off = true; draw(3, 0); }
        }
      }
    }
    function start() {
      setup();
      if (reduce || off) { draw(3, 0); return; }
      if (!running) { running = true; raf(loop); }
    }
    var rt = 0;
    root.addEventListener && root.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { setup(); if (reduce || off) draw(3, 0); }, 150); });
    // Keep the main thread free right when the user taps: no background frames for 0.8 s after a touch/click.
    ['pointerdown', 'keydown'].forEach(function (ev) { doc.addEventListener(ev, function () { pauseUntil = Date.now() + 800; }, true); });
    wrap._setFx = function (v) {
      off = false; slowSum = 0; slowN = 0;
      if (v === 'off') { off = true; running = false; setup(); draw(3, 0); return; }
      tier = v === 'min' ? 2 : v === 'lite' ? 1 : 0;
      setup();
      if (reduce) { draw(3, 0); return; }
      if (!running) { running = true; raf(loop); }
    };
    wrap._start = start;
    return wrap;
  }

  // Brain at work: two hemispheres, folds, neurons; data streams flow in from three sides.
  function buildBrain() {
    var box = doc.createElement('div');
    box.id = 'brain-work';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    var svg = el('svg', { viewBox: '0 0 220 140', focusable: 'false', 'aria-hidden': 'true' }, box);
    var defs = el('defs', {}, svg);
    var gr = el('radialGradient', { id: 'bw-grad', cx: '50%', cy: '50%', r: '60%' }, defs);
    el('stop', { offset: '0', 'stop-color': '#7cf0ff', 'stop-opacity': '.55' }, gr);
    el('stop', { offset: '1', 'stop-color': '#3b82f6', 'stop-opacity': '.05' }, gr);
    el('ellipse', { cx: '110', cy: '70', rx: '62', ry: '50', fill: 'url(#bw-grad)', 'class': 'bw-g' }, svg);

    // data streams in
    var ins = [
      'M4 24C36 24 50 44 76 54',
      'M4 70H66',
      'M4 118C36 118 50 98 76 88',
      'M216 30C186 30 170 46 150 56',
      'M216 112C186 112 170 96 150 86',
      'M110 2V28'
    ];
    ins.forEach(function (d, i) {
      el('path', { d: d, fill: 'none', stroke: '#4aa3ff', 'stroke-opacity': '.3', 'stroke-width': '1.6' }, svg);
      el('path', { d: d, 'class': 'bw-in' + (i % 2 ? ' d' : ''), fill: 'none', stroke: '#9bf3ff', 'stroke-width': '2', 'stroke-linecap': 'round' }, svg);
    });
    [[4, 24], [4, 70], [4, 118], [216, 30], [216, 112], [110, 2]].forEach(function (p) {
      el('circle', { cx: p[0], cy: p[1], r: '3', fill: '#9bf3ff' }, svg);
    });

    // hemispheres
    var brain = el('g', { fill: '#16294a', stroke: '#6ea8ff', 'stroke-width': '2', 'stroke-linejoin': 'round' }, svg);
    el('path', { d: 'M108 30C98 20 76 22 70 38C56 38 48 52 54 64C44 72 48 90 62 94C64 108 82 114 94 106C100 112 108 110 108 104Z' }, brain);
    el('path', { d: 'M112 30C122 20 144 22 150 38C164 38 172 52 166 64C176 72 172 90 158 94C156 108 138 114 126 106C120 112 112 110 112 104Z' }, brain);
    // folds
    var folds = el('g', { fill: 'none', stroke: '#8fc0ff', 'stroke-opacity': '.65', 'stroke-width': '1.5', 'stroke-linecap': 'round' }, svg);
    ['M72 50C82 46 90 54 100 48', 'M62 72C74 66 82 76 96 70', 'M70 90C80 84 90 92 102 86', 'M80 36C86 40 94 38 100 34',
      'M148 50C138 46 130 54 120 48', 'M158 72C146 66 138 76 124 70', 'M150 90C140 84 130 92 118 86', 'M140 36C134 40 126 38 120 34'
    ].forEach(function (d) { el('path', { d: d }, folds); });
    // neurons
    [[84, 60, ''], [98, 80, 'b'], [126, 62, 'c'], [138, 84, ''], [110, 50, 'b'], [76, 82, 'c'], [146, 66, 'b']].forEach(function (p) {
      el('circle', { cx: p[0], cy: p[1], r: '3.2', fill: '#7cf0ff', 'class': 'bw-n ' + p[2] }, svg);
    });
    var txt = doc.createElement('div');
    txt.className = 'bw-t';
    var b = doc.createElement('b');
    b.id = 'bw-title';
    b.textContent = 'Brain at work';
    var steps = doc.createElement('div');
    steps.className = 'bw-steps';
    ['Thinking', 'Writing', 'Files', 'Done'].forEach(function (n) {
      var i = doc.createElement('i');
      i.setAttribute('data-step', n.toLowerCase());
      i.textContent = n;
      steps.appendChild(i);
    });
    var stats = doc.createElement('span');
    stats.className = 'bw-s';
    stats.id = 'bw-stats';
    txt.appendChild(b);
    txt.appendChild(steps);
    txt.appendChild(stats);
    box.appendChild(txt);
    return box;
  }

  function init() {
    var st = doc.createElement('style');
    st.id = 'forge-visuals-css';
    st.textContent = css;
    doc.head.appendChild(st);

    var bgEl = buildBackground(); doc.body.insertBefore(bgEl, doc.body.firstChild); if (bgEl._start) bgEl._start();
    // Settings toggle: animated background quality (stored on this device only).
    function addFxSetting() { var T = function (k, f) { try { return (root.Forge && typeof root.Forge.shellStr === 'function') ? root.Forge.shellStr(k, null, f) : f; } catch (e) { return f; } };
      var box = doc.querySelector('#setbox'); if (!box || box.querySelector('#fx-row')) return;
      var row = doc.createElement('div'); row.id = 'fx-row'; row.style.cssText = 'margin:10px 0;padding:10px;border:1px solid #2a3040;border-radius:10px';
      var lab = doc.createElement('label'); lab.textContent = T('shell.set.fx.title', 'Animated background') + ' '; lab.style.cssText = 'font-weight:600;display:block;margin-bottom:6px';
      var sel = doc.createElement('select'); sel.id = 'fx-sel';
      [['auto', T('shell.set.fx.auto', 'Auto (adjusts itself)')], ['lite', T('shell.set.fx.lite', 'Light')], ['min', T('shell.set.fx.min', 'Minimal')], ['off', T('shell.set.fx.off', 'Off (fastest, still picture)')], ['full', T('shell.set.fx.full', 'Full')]].forEach(function (o) { var op = doc.createElement('option'); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
      var cur = ''; try { cur = root.localStorage.getItem('forge.fx') || 'auto'; } catch (e) { cur = 'auto'; }
      sel.value = cur;
      sel.onchange = function () { try { root.localStorage.setItem('forge.fx', sel.value); } catch (e) { } if (bgEl._setFx) bgEl._setFx(sel.value); };
      lab.appendChild(sel); row.appendChild(lab);
      var note = doc.createElement('div'); note.className = 'small'; note.textContent = T('shell.set.fx.note', 'If the app feels heavy or slow to tap, choose Off.'); row.appendChild(note);
      box.insertBefore(row, box.firstChild);
    }
    if (root.Forge && Forge.events && typeof Forge.events.on === 'function') Forge.events.on('tab:changed', function (p) { if (p && p.tab === 'set') addFxSetting(); });

    var chat = doc.querySelector('#t-chat');
    var bar = doc.querySelector('#bar');
    var send = doc.querySelector('#send');
    if (!chat || !bar || !send) return;
    var brain = buildBrain();
    chat.insertBefore(brain, bar);
    var log = doc.querySelector('#log');
    var title = brain.querySelector('#bw-title');
    var stats = brain.querySelector('#bw-stats');
    var chips = {};
    [].forEach.call(brain.querySelectorAll('.bw-steps i'), function (i) { chips[i.getAttribute('data-step')] = i; });
    var run = { snap: {}, busy: false, t0: 0, chars: 0, files: 0, state: 'idle', doneTimer: null, tick: null };

    // Real signals only: busy = the Send button shows Stop; chars = size of the newest assistant reply in the log;
    // files = files:changed events during this run. No fake progress.
    function lastReplyChars() {
      if (!log) return 0;
      var a = log.querySelectorAll('.a');
      var la = a.length ? a[a.length - 1] : null;
      return la && !(la.dataset && la.dataset.wait) ? String(la.textContent || '').length : 0;
    }
    function snapFiles() {
      var m = {};
      try { var f = (typeof files !== 'undefined' && files) ? files : {}; Object.keys(f).forEach(function (k) { m[k] = String(f[k]).length + ':' + String(f[k]).slice(0, 64); }); } catch (e) {}
      return m;
    }
    function countFileChanges() {
      var now = snapFiles(), n = 0;
      Object.keys(now).forEach(function (k) { if (run.snap[k] !== now[k]) n++; });
      return n;
    }
    function paint() {
      var st = run.state;
      brain.className = (st === 'idle' ? '' : 'on ') + 'st-' + st;
      var order = ['thinking', 'writing', 'files', 'done'];
      var idx = st === 'idle' ? -1 : order.indexOf(st);
      order.forEach(function (k, i) {
        chips[k].className = i === idx ? 'on' : (i < idx || st === 'done' ? 'done' : '');
      });
      title.textContent = st === 'done' ? 'Done' : st === 'files' ? 'Saving files' : st === 'writing' ? 'Writing code' : 'Thinking';
      var secs = run.t0 ? Math.max(0, Math.round((Date.now() - run.t0) / 1000)) : 0;
      stats.textContent = secs + 's  |  ' + run.chars + ' chars received  |  ' + run.files + ' file change' + (run.files === 1 ? '' : 's');
    }
    function update() {
      if (!run.busy) return;
      var base = run.base || 0;
      var c = Math.max(0, lastReplyChars() - base);
      if (c > run.chars) run.chars = c;
      var fc = countFileChanges();
      if (fc > run.files) run.files = fc;
      if (run.files > 0) run.state = 'files';
      else if (c > 8) run.state = 'writing';
      else run.state = 'thinking';
      paint();
      if (log) log.scrollTop = log.scrollHeight;
    }
    function start() {
      if (run.busy) return;
      clearTimeout(run.doneTimer);
      run.busy = true; run.t0 = Date.now(); run.chars = 0; run.files = 0; run.state = 'thinking';
      run.base = 0; run.snap = snapFiles();
      run.tick = setInterval(update, 1000);
      update();
    }
    function stop() {
      if (!run.busy) return;
      update();
      run.busy = false;
      clearInterval(run.tick);
      run.state = 'done';
      paint();
      run.doneTimer = setTimeout(function () { run.state = 'idle'; run.t0 = 0; paint(); }, 4000);
    }
    function sync() {
      var working = String(send.textContent || '').trim() === 'Stop';
      if (working) start(); else stop();
    }
    if (typeof root.MutationObserver === 'function') {
      new root.MutationObserver(sync).observe(send, { childList: true, characterData: true, subtree: true });
      if (log) new root.MutationObserver(update).observe(log, { childList: true, characterData: true, subtree: true });
    } else {
      setInterval(sync, 500);
    }
    if (root.Forge && Forge.events && typeof Forge.events.on === 'function') {
      Forge.events.on('files:changed', function () { if (run.busy) update(); });
    }
    sync();
    paint();
    Forge.visuals = {
      state: function () { return { state: run.state, chars: run.chars, files: run.files, busy: run.busy }; },
      preview: function (st) { run.state = st; run.t0 = run.t0 || Date.now(); paint(); }
    };
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(typeof globalThis !== 'undefined' ? globalThis : window);
