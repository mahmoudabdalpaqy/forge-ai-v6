'use strict';
// Serves the Forge app files to this computer only, at http://127.0.0.1:PORT.
// Why: Ollama accepts only a named origin (not "null"), and a page opened from a file has none.
// Read-only (GET/HEAD), stays inside the app folder, refuses other Host names.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
// How much memory this machine has, for the window decision the page makes before it asks a local model for one. The browser
// cannot answer it: navigator.deviceMemory is capped at 8 by the spec, so an 8 GB laptop and a 16 GB runner both report 8.
// MemAvailable is the figure that answers "how much can a new program take": it counts reclaimable page cache, which MemFree
// does not. Node's os.freemem() is MemFree on Linux and the available figure on Windows, so Linux is read directly.
function availableMemoryBytes() {
  try {
    const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
    if (m) return Number(m[1]) * 1024;
  } catch (e) {}
  try { return os.freemem(); } catch (e) { return 0; }
}
// Numbers only: no paths, no hostname, nothing about the person using the machine.
function machineBody() {
  let totalBytes = 0;
  try { totalBytes = os.totalmem(); } catch (e) { totalBytes = 0; }
  let cores = 0;
  try { cores = os.cpus().length; } catch (e) { cores = 0; }
  return JSON.stringify({ totalBytes, availableBytes: availableMemoryBytes(), cores });
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };
function create(appDir, port) {
  // The real path, resolved once: the containment test below compares real paths, and a folder reached through a symlink would
  // otherwise compare a resolved file against an unresolved root and let the check pass for the wrong reason.
  const root = fs.realpathSync(path.resolve(appDir));
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
  return http.createServer((req, res) => {
    const deny = (c) => { res.writeHead(c, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(String(c)); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405);
    if (!hosts.has(String(req.headers.host || '').toLowerCase())) return deny(421);
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { return deny(400); }
    if (rel.indexOf('\0') >= 0) return deny(400);
    if (rel === '/machine') {
      const body = machineBody();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      return res.end(body);
    }
    if (rel.endsWith('/')) rel += 'index.html';
    // Nothing whose name starts with a dot. This folder is the built app, but a source checkout is one level up from dist and
    // has .git, .env and .github in it; served from there, those were readable by any page on this port. Checked on the request
    // path first, so an encoded or repeated dot never reaches the disk.
    if (rel.split('/').some(seg => seg.length > 1 && seg.startsWith('.'))) return deny(403);
    const file = path.resolve(root, '.' + path.sep + rel.split('/').join(path.sep));
    if (file !== root && !file.startsWith(root + path.sep)) return deny(403);
    // Then again on the real path: a symlink inside the folder points outside it while the string above still looks contained.
    // realpathSync throws for a name that is not there, and that is the 404 case, not a 500.
    let real;
    try { real = fs.realpathSync(file); } catch (e) { return deny(404); }
    if (real !== root && !real.startsWith(root + path.sep)) return deny(403);
    fs.stat(real, (e, st) => {
      if (e || !st.isFile()) return deny(404);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(real).pipe(res);
    });
  });
}
module.exports = { create };
if (require.main === module) {
  const port = parseInt(process.argv[3] || '8787', 10);
  // The built app, not the repository. Serving the folder above it put package.json, the test tree and (through the server's own
  // read of it) anything else in a source checkout behind the same port as the app.
  const dist = path.resolve(__dirname, '..', 'dist');
  const dir = process.argv[2] || dist;
  try {
    fs.realpathSync(dir);
  } catch (e) {
    console.error('Nothing to serve at ' + dir + '. Run "npm run build" first, or pass the folder that holds index.html as the first argument.');
    process.exit(2);
  }
  create(dir, port).listen(port, '127.0.0.1', () => console.log('Forge app is served on http://127.0.0.1:' + port));
}
