'use strict';
// Serves the Forge app files to this computer only, at http://127.0.0.1:PORT.
// Why: Ollama accepts only a named origin (not "null"), and a page opened from a file has none.
// Read-only (GET/HEAD), stays inside the app folder, refuses other Host names.
const http = require('http');
const fs = require('fs');
const path = require('path');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };
function create(appDir, port) {
  const root = path.resolve(appDir);
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
  return http.createServer((req, res) => {
    const deny = (c) => { res.writeHead(c, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(String(c)); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405);
    if (!hosts.has(String(req.headers.host || '').toLowerCase())) return deny(421);
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { return deny(400); }
    if (rel.indexOf('\0') >= 0) return deny(400);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(root, '.' + path.sep + rel.split('/').join(path.sep));
    if (file !== root && !file.startsWith(root + path.sep)) return deny(403);
    fs.stat(file, (e, st) => {
      if (e || !st.isFile()) return deny(404);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    });
  });
}
module.exports = { create };
if (require.main === module) {
  const port = parseInt(process.argv[3] || '8787', 10);
  const dir = process.argv[2] || path.resolve(__dirname, '..');
  create(dir, port).listen(port, '127.0.0.1', () => console.log('Forge app is served on http://127.0.0.1:' + port));
}
