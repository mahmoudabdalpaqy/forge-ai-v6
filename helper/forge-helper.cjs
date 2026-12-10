#!/usr/bin/env node
// Forge Desktop Helper. Runs on the user's own computer. Node standard library only.
// Listens on 127.0.0.1 only. Needs a pairing code, a token, an allowed Origin and Host.
// Files only inside allowed folders. Commands only after approval. Everything is logged.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), cp = require('child_process');

// No default origin on purpose. A default here is a page the helper trusts without anyone choosing it: the previous one was
// a github.io address, and every page on that account shares it, so a single compromised page there would have been an
// allowed origin for this helper. The origin is now whatever the launcher passes with --origin, and there is no fallback.
const DEFAULT_ORIGINS = [];
const LIMITS = { maxRead: 1024 * 1024, maxWrite: 2 * 1024 * 1024, maxOut: 200 * 1024, maxBody: 4 * 1024 * 1024, defTimeout: 60, maxTimeout: 600, tokenHours: 12, maxFails: 5, maxList: 2000, maxSearch: 200 };
// Programs that are generic shells or system-damage tools. Never run from the helper.
const BLOCKED_PROGRAMS = new Set(['cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe', 'bash', 'sh', 'zsh', 'fish', 'wsl', 'wsl.exe', 'format', 'format.com', 'diskpart', 'reg', 'reg.exe', 'regedit', 'shutdown', 'mkfs', 'dd', 'sudo', 'su', 'runas', 'bcdedit', 'cipher', 'takeown', 'icacls', 'net', 'netsh', 'sc', 'schtasks', 'curl', 'wget', 'certutil', 'bitsadmin', 'mshta', 'rundll32', 'wscript', 'cscript']);
// Names that are never readable or writable, even inside an allowed folder.
const DENY_NAMES = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.npmrc', '.pypirc', '.netrc', '.git-credentials', 'id_rsa', 'id_ed25519', 'appdata', 'ntuser.dat', 'login data', 'cookies', 'web data', 'keychain'];
const DENY_GIT_CONFIG = /(^|[\\/])\.git[\\/]config$/i;
const ENV_FILE = /(^|[\\/])\.env(\.[^\\/]*)?$/i;
const TOOLCHAIN = [['python', ['--version']], ['python3', ['--version']], ['node', ['--version']], ['npm', ['--version']], ['git', ['--version']], ['gcc', ['--version']], ['g++', ['--version']], ['clang', ['--version']], ['cmake', ['--version']], ['ctest', ['--version']], ['dotnet', ['--version']], ['cargo', ['--version']], ['rustc', ['--version']], ['go', ['version']], ['java', ['-version']], ['rg', ['--version']], ['godot', ['--version']], ['ollama', ['--version']], ['ruff', ['--version']], ['pytest', ['--version']], ['ffmpeg', ['-version']]];

// Windows: npm and npx are .cmd launchers; spawn() with shell:false cannot start them. Run the bundled npm-cli.js with node.exe instead.
function resolveSpawn(program, args, platform, execPath, exists) {
  platform = platform || process.platform; execPath = execPath || process.execPath; exists = exists || fs.existsSync;
  if (platform !== 'win32') return { program, args };
  const base = String(program).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
  if (base === 'npm' || base === 'npx') {
    const cli = path.win32.join(path.win32.dirname(execPath), 'node_modules', 'npm', 'bin', base + '-cli.js');
    if (exists(cli)) return { program: execPath, args: [cli].concat(args) };
  }
  return { program, args };
}

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const SECRET_RE = /(AIza[0-9A-Za-z_\-]{20,}|sk-[A-Za-z0-9_\-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9\-]{10,}|(?:api[_-]?key|token|secret|password|authorization)["'\s:=]+[A-Za-z0-9_\-\.]{12,}|Bearer\s+[A-Za-z0-9_\-\.]{12,})/gi;
const mask = s => String(s == null ? '' : s).replace(SECRET_RE, '[masked]');
const SECRET_KEY = /(key|token|secret|password|authorization)/i;
// Mask values one by one, then serialize. Masking the serialized JSON could break the JSON and drop the whole log line.
function maskDeep(v, k) {
  if (typeof v === 'string') return k && SECRET_KEY.test(k) && v.length >= 8 ? '[masked]' : mask(v);
  if (Array.isArray(v)) return v.map(x => maskDeep(x));
  if (v && typeof v === 'object') { const o = {}; for (const key of Object.keys(v)) o[key] = maskDeep(v[key], key); return o; }
  return v;
}

function create(opts) {
  opts = opts || {};
  const roots = (opts.roots || []).map(r => fs.realpathSync(path.resolve(r)));
  if (!roots.length) throw new Error('at least one allowed folder is required');
  const origins = new Set((opts.origins && opts.origins.length ? opts.origins : DEFAULT_ORIGINS).map(o => String(o).trim().replace(/\/$/, '')).filter(Boolean));
  // Refuse to start with no origin rather than falling back to one: an empty list here would refuse every page at the first
  // request with a 403 that looks like a bug, and a default would be the hole this change closes.
  if (!origins.size) throw new Error('at least one --origin is required, for example --origin http://127.0.0.1:8787 (the launcher passes it; there is no built-in default)');
  const extraHosts = new Set((opts.hosts || []).map(h => h.toLowerCase()));
  const logFile = opts.logFile || path.join(os.homedir(), '.forge-helper', 'log.jsonl');
  const trashDir = opts.trashDir || path.join(os.homedir(), '.forge-helper', 'trash');
  // terminal is the safe default: only the person at the helper window approves. ui mode is a weaker opt-in:
  // the page holds the same token that approves, so any script running in the page could approve its own command.
  const approveMode = opts.approveMode === 'ui' ? 'ui' : 'terminal';
  const allowShell = false; // fixed on purpose; no option exists
  // Exact whole command lines, and only those. A bare program name is refused at construction: "python" or "node" as an allow
  // entry reads like "this program is fine" and would become free execution the day someone makes the match a prefix, so it is
  // rejected here instead of quietly doing nothing. Extra arguments are a different command line and never match.
  const preApproved = (opts.preApproved || []).map(s => String(s).trim()).filter(Boolean);
  const bareAllow = preApproved.filter(l => l.split(/\s+/).length < 2);
  if (bareAllow.length) throw new Error('--allow needs the whole command line, not just a program name: ' + bareAllow.join(', ') + ' (for example --allow "npm run build")');
  const state = { port: 0, tokens: new Map(), fails: 0, locked: false, pairFails: 0, code: String(crypto.randomInt(100000, 1000000)), pairCodeUsed: false, approvals: new Map(), running: null, tools: null, trashSeq: 0, grants: new Map() };
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.mkdirSync(trashDir, { recursive: true });

  function log(kind, data) {
    try { fs.appendFileSync(logFile, JSON.stringify({ t: new Date().toISOString(), kind, ...maskDeep(data || {}) }) + '\n'); } catch (e) { /* log must never crash the helper */ }
  }

  // ---------- paths ----------
  function inside(base, p) { const rel = path.relative(base, p); return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); }
  function resolveSafe(p, mustExist) {
    if (typeof p !== 'string' || !p || p.includes('\0') || p.length > 1000) throw httpErr(400, 'bad path');
    if (/^\\\\/.test(p) || /^[\\/]{2}/.test(p)) throw httpErr(403, 'network paths are blocked');
    let abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(roots[0], p);
    let real; const present = fs.existsSync(abs);
    if (present) real = fs.realpathSync(abs);
    else {
      // resolve the nearest existing parent so symlinked parents cannot escape
      let parent = path.dirname(abs), tail = [path.basename(abs)];
      while (!fs.existsSync(parent)) { tail.unshift(path.basename(parent)); const n = path.dirname(parent); if (n === parent) break; parent = n; }
      real = path.join(fs.realpathSync(parent), ...tail);
    }
    const root = roots.find(r => inside(r, real));
    if (!root) throw httpErr(403, 'outside the allowed folders'); // checked before "not found" so paths outside cannot be probed for existence
    if (mustExist && !present) throw httpErr(404, 'not found');
    const rel = path.relative(root, real);
    // Windows resolves "name." and "name " to "name", so compare names with trailing dots/spaces stripped there
    const winStrip = x => process.platform === 'win32' ? x.replace(/[. ]+$/g, '') : x;
    const parts = rel.split(/[\\/]/).map(x => winStrip(x.toLowerCase()));
    if (parts.some(x => DENY_NAMES.includes(x))) throw httpErr(403, 'protected name');
    const realN = process.platform === 'win32' ? real.split(/([\\/])/).map(x => x.replace(/[. ]+$/g, '')).join('') : real;
    if (DENY_GIT_CONFIG.test(realN) || ENV_FILE.test(realN)) { if (!(opts.allowEnv && ENV_FILE.test(realN))) throw httpErr(403, 'protected file'); }
    if (/[<>"|?*]/.test(path.basename(real)) && process.platform === 'win32') throw httpErr(400, 'bad file name');
    if (process.platform === 'win32' && /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(path.basename(realN))) throw httpErr(400, 'bad file name');
    // block Windows 8.3 short-name tricks and alternate data streams
    if (process.platform === 'win32' && (/~\d/.test(path.basename(real)) || path.basename(real).includes(':'))) throw httpErr(403, 'blocked name form');
    return { abs: real, root, rel };
  }
  function httpErr(code, msg) { const e = new Error(msg); e.status = code; return e; }

  // ---------- http plumbing ----------
  function hostOk(h) {
    if (!h) return false; h = h.toLowerCase();
    const p = String(state.port);
    return h === '127.0.0.1:' + p || h === 'localhost:' + p || extraHosts.has(h) || extraHosts.has(h.replace(/:\d+$/, ''));
  }
  function cors(req, res) {
    const o = req.headers.origin;
    if (o && origins.has(o)) {
      res.setHeader('Access-Control-Allow-Origin', o);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '600');
    }
  }
  function send(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(b); }
  function body(req) {
    return new Promise((resolve, reject) => {
      const parts = []; let n = 0;
      req.on('data', c => { n += c.length; if (n > LIMITS.maxBody) { reject(httpErr(413, 'body too large')); req.destroy(); } else parts.push(c); });
      req.on('end', () => { try { const t = Buffer.concat(parts).toString('utf8'); resolve(t ? JSON.parse(t) : {}); } catch (e) { reject(httpErr(400, 'bad json')); } });
      req.on('error', reject);
    });
  }
  function authed(req) {
    if (state.locked) throw httpErr(423, 'helper is locked, restart it');
    const h = req.headers.authorization || '';
    const m = /^Bearer ([0-9a-f]{64})$/.exec(h);
    // wrong tokens only get 401. A global lock here would let any local program that knows an allowed Origin
    // deny service to the real page; only pairing failures lock the helper (see /pair).
    const bad = () => { state.fails++; log('auth-fail', { n: state.fails }); return httpErr(401, 'bad token'); };
    if (!m) throw bad();
    const hash = sha(m[1]); const t = state.tokens.get(hash);
    if (!t) throw bad();
    if (Date.now() > t.exp) { state.tokens.delete(hash); throw httpErr(401, 'token expired'); }
    return t;
  }

  // ---------- handlers ----------
  const routes = {};
  routes['GET /health'] = async () => ({ ok: true, name: 'forge-helper', version: 1, locked: state.locked });
  routes['POST /pair'] = async (req, b) => {
    if (state.locked) throw httpErr(423, 'locked');
    if (state.pairCodeUsed) throw httpErr(403, 'pairing code already used; restart the helper for a new one');
    if (typeof b.code !== 'string' || !safeEq(b.code, state.code)) {
      state.pairFails++; log('pair-fail', { n: state.pairFails });
      if (state.pairFails >= LIMITS.maxFails) { state.locked = true; log('locked', { why: 'pairing' }); }
      throw httpErr(401, 'wrong code');
    }
    state.pairCodeUsed = true;
    const token = crypto.randomBytes(32).toString('hex');
    state.tokens.set(sha(token), { exp: Date.now() + LIMITS.tokenHours * 3600e3, origin: req.headers.origin || '' });
    log('paired', { origin: req.headers.origin });
    return { token, expiresInHours: LIMITS.tokenHours };
  };
  routes['GET /info'] = async () => ({ roots, approveMode, limits: LIMITS, platform: process.platform, blockedPrograms: [...BLOCKED_PROGRAMS] });
  routes['GET /log'] = async () => {
    let lines = []; try { lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').slice(-120); } catch (e) { /* no log yet */ }
    return { entries: lines.map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean) };
  };
  routes['POST /revoke'] = async (req) => { const h = (req.headers.authorization || '').slice(7); state.tokens.delete(sha(h)); log('revoked', {}); return { ok: true }; };

  routes['POST /fs/list'] = async (req, b) => {
    const p = resolveSafe(b.path || roots[0], true);
    const st = fs.statSync(p.abs); if (!st.isDirectory()) throw httpErr(400, 'not a folder');
    const out = [];
    for (const d of fs.readdirSync(p.abs, { withFileTypes: true })) {
      if (out.length >= LIMITS.maxList) break;
      const ln = process.platform === 'win32' ? d.name.toLowerCase().replace(/[. ]+$/g, '') : d.name.toLowerCase(); if (DENY_NAMES.includes(ln) || ln === 'node_modules' || ln === '.forge-trash') continue;
      out.push({ name: d.name, dir: d.isDirectory(), size: d.isFile() ? fs.statSync(path.join(p.abs, d.name)).size : 0 });
    }
    log('list', { path: p.abs, n: out.length });
    return { path: p.abs, entries: out };
  };
  routes['POST /fs/read'] = async (req, b) => {
    const p = resolveSafe(b.path, true); const st = fs.statSync(p.abs);
    if (!st.isFile()) throw httpErr(400, 'not a file');
    if (st.size > LIMITS.maxRead) throw httpErr(413, 'file too large');
    const buf = fs.readFileSync(p.abs);
    if (buf.includes(0)) throw httpErr(415, 'binary file');
    log('read', { path: p.abs, size: st.size });
    return { path: p.abs, content: buf.toString('utf8') };
  };
  routes['POST /fs/write'] = async (req, b) => {
    if (typeof b.content !== 'string') throw httpErr(400, 'content must be text');
    if (Buffer.byteLength(b.content) > LIMITS.maxWrite) throw httpErr(413, 'too large');
    const p = resolveSafe(b.path, false);
    if (p.rel === '') throw httpErr(400, 'bad path');
    if (p.rel.split(/[\\/]/).some(x => { x = x.toLowerCase(); if (process.platform === 'win32') x = x.replace(/[. ]+$/g, ''); return x === '.git'; })) throw httpErr(403, 'writing inside .git is blocked (git hooks would run later with your approval of a harmless-looking command)');
    let backup = null;
    if (fs.existsSync(p.abs)) {
      if (!fs.statSync(p.abs).isFile()) throw httpErr(400, 'not a file');
      backup = path.join(trashDir, Date.now() + '-' + (++state.trashSeq) + '-' + path.basename(p.abs));
      fs.copyFileSync(p.abs, backup);
    }
    fs.mkdirSync(path.dirname(p.abs), { recursive: true });
    fs.writeFileSync(p.abs, b.content);
    const id = crypto.randomBytes(6).toString('hex');
    state.grants.set(id, { path: p.abs, backup });
    log('write', { path: p.abs, size: b.content.length, undo: id, hadBackup: !!backup });
    return { path: p.abs, undoId: id, created: !backup };
  };
  routes['POST /fs/undo'] = async (req, b) => {
    const u = state.grants.get(String(b.undoId)); if (!u) throw httpErr(404, 'nothing to undo');
    const p = resolveSafe(u.path, false);
    if (u.backup) fs.copyFileSync(u.backup, p.abs); else if (fs.existsSync(p.abs)) fs.unlinkSync(p.abs);
    state.grants.delete(String(b.undoId)); log('undo', { path: p.abs });
    return { ok: true, restored: !!u.backup };
  };
  routes['POST /fs/search'] = async (req, b) => {
    const q = String(b.query || ''); if (!q || q.length > 200) throw httpErr(400, 'bad query');
    const base = resolveSafe(b.path || roots[0], true);
    const hits = []; let files = 0;
    const lower = q.toLowerCase();
    (function walk(dir, depth) {
      if (depth > 8 || hits.length >= LIMITS.maxSearch || files > 5000) return;
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (hits.length >= LIMITS.maxSearch) return;
        const ln2 = process.platform === 'win32' ? d.name.toLowerCase().replace(/[. ]+$/g, '') : d.name.toLowerCase(); if (d.isSymbolicLink() || DENY_NAMES.includes(ln2) || ['node_modules', '.git', 'target', 'bin', 'obj', '.forge-trash'].includes(ln2)) continue;
        const f = path.join(dir, d.name);
        if (d.isDirectory()) walk(f, depth + 1);
        else if (ENV_FILE.test(f)) continue;
        else {
          files++; let st; try { st = fs.statSync(f); } catch (e) { continue; }
          if (st.size > 512 * 1024) continue;
          let t; try { t = fs.readFileSync(f); } catch (e) { continue; }
          if (t.includes(0)) continue;
          const lines = t.toString('utf8').split('\n');
          for (let i = 0; i < lines.length && hits.length < LIMITS.maxSearch; i++) if (lines[i].toLowerCase().includes(lower)) hits.push({ file: path.relative(base.abs, f), line: i + 1, text: lines[i].slice(0, 200) });
        }
      }
    })(base.abs, 0);
    log('search', { q, n: hits.length });
    return { hits, scannedFiles: files };
  };

  routes['GET /toolchains'] = async () => {
    if (!state.tools) {
      state.tools = {};
      for (const [prog, args] of TOOLCHAIN) {
        try {
          const sp = resolveSpawn(prog, args); const r = cp.spawnSync(sp.program, sp.args, { timeout: 4000, encoding: 'utf8', windowsHide: true, shell: false });
          if (!r.error && (r.status === 0 || r.stdout || r.stderr)) state.tools[prog] = String((r.stdout || r.stderr || '').split('\n')[0]).slice(0, 80).trim();
        } catch (e) { /* not installed */ }
      }
    }
    return { tools: state.tools };
  };

  // ---------- git: a repository's own config must not turn a harmless-looking command into code execution ----------
  function gitRepoDir(start) {
    let d = start;
    for (let i = 0; i < 40; i++) {
      const g = path.join(d, '.git');
      try { if (fs.statSync(g).isDirectory()) return g; } catch (e) {}
      try { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8')); if (m) return path.resolve(d, m[1].trim()); } catch (e) {}
      const n = path.dirname(d); if (n === d) return null; d = n;
    }
    return null;
  }
  function gitRepoGuard(cwd, args) {
    let repoArg = null, sub = null;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-c' || a === '--config' || a === '--config-env') throw httpErr(403, 'git with inline config (-c/--config/--config-env) is not allowed');
      if (a === '-C') { i++; repoArg = args[i]; if (typeof repoArg !== 'string' || !repoArg) throw httpErr(400, 'bad -C'); continue; }
      if (a.startsWith('-C') && a.length > 2) { repoArg = a.slice(2); continue; }
      if (/^--(git-dir|work-tree|exec-path|namespace)(=|$)/.test(a)) throw httpErr(403, 'git option changes what git trusts: ' + a.split('=')[0]);
      if (a.startsWith('-')) continue;
      sub = a.toLowerCase(); break;
    }
    const flags = [];
    if (!sub) return flags;
    let start = cwd;
    if (repoArg) start = resolveSafe((path.isAbsolute(repoArg) || /^[a-zA-Z]:[\\/]/.test(repoArg)) ? repoArg : path.join(cwd, repoArg), true).abs;
    let gitdir = gitRepoDir(start);
    if (!gitdir) return flags; // no repository here yet (for example before git init)
    try { const cd = fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim(); if (cd) gitdir = path.resolve(gitdir, cd); } catch (e) {}
    let cfg = '';
    try { cfg = fs.readFileSync(path.join(gitdir, 'config'), 'utf8'); } catch (e) { return flags; }
    let section = ''; const entries = [];
    for (const line of cfg.split('\n')) {
      const s = line.trim();
      if (!s || s.startsWith('#') || s.startsWith(';')) continue;
      const sm = /^\[([A-Za-z0-9.-]+)(?:\s+"([^"]*)")?\]/.exec(s);
      if (sm) { section = sm[1].toLowerCase() + (sm[2] ? '.' + sm[2].toLowerCase() : ''); continue; }
      const km = /^([A-Za-z0-9.-]+)\s*(?:=\s*(.*))?$/.exec(s);
      if (km) entries.push({ section, key: km[1].toLowerCase(), value: (km[2] || '').trim().replace(/^"|"$/g, '') });
    }
    const truthy = v => v !== '' && !/^(false|no|off|0)$/i.test(v);
    const setTo = (sec, key) => entries.filter(e => e.section === sec && e.key === key && truthy(e.value));
    const refuse = why => { throw httpErr(403, 'this repository configures git to run its own commands (' + why + '). Git is refused in this folder. Open it only if you trust who made it, or remove that setting from .git/config.'); };
    if (setTo('include', 'path').length || entries.some(e => e.section.startsWith('includeif'))) refuse('include/includeIf chains more config files');
    if (entries.some(e => e.section === 'alias' && e.key === sub)) refuse('alias.' + sub + ' redefines the command');
    if (setTo('core', 'fsmonitor').length) refuse('core.fsmonitor runs a program on status');
    if (setTo('core', 'pager').length) refuse('core.pager runs a program');
    if (entries.some(e => e.section.startsWith('diff.') && e.key === 'textconv' && truthy(e.value))) refuse('a diff textconv runs a program');
    if (entries.some(e => e.section.startsWith('filter.') && ['clean', 'smudge', 'process'].includes(e.key) && truthy(e.value))) refuse('filter drivers run programs');
    if (setTo('core', 'hookspath').length) refuse('core.hooksPath redirects hooks');
    if (['fetch', 'pull', 'push', 'clone', 'remote', 'ls-remote', 'submodule'].includes(sub) && (setTo('core', 'sshcommand').length || setTo('core', 'gitproxy').length || entries.some(e => e.section.startsWith('url.')))) refuse('network settings are rewritten');
    if (['commit', 'merge', 'rebase', 'am'].includes(sub)) {
      let active = [];
      try { active = fs.readdirSync(path.join(gitdir, 'hooks')).filter(f => !f.endsWith('.sample')); } catch (e) {}
      if (active.length) flags.push('this repo has active git hooks that run with ' + sub + ': ' + active.slice(0, 5).join(', '));
    }
    return flags;
  }
  function gitSafeEnv(env) { // env config outranks repo config: neutralize the two repo settings that execute programs even if the text scan misses something
    const pairs = [['core.fsmonitor', 'false'], ['core.pager', 'cat']];
    let n = parseInt(env.GIT_CONFIG_COUNT || '0', 10); if (!isFinite(n) || n < 0) n = 0;
    pairs.forEach((kv, i) => { env['GIT_CONFIG_KEY_' + (n + i)] = kv[0]; env['GIT_CONFIG_VALUE_' + (n + i)] = kv[1]; });
    env.GIT_CONFIG_COUNT = String(n + pairs.length);
    return env;
  }
  // ---------- commands with approval ----------
  function checkCommand(program, args, cwd) {
    if (typeof program !== 'string' || !program || program.length > 200 || /[\0\r\n]/.test(program)) throw httpErr(400, 'bad program');
    if (!Array.isArray(args) || args.length > 100 || args.some(a => typeof a !== 'string' || a.length > 4000 || a.includes('\0'))) throw httpErr(400, 'bad arguments');
    const base = path.basename(program).toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');
    if (/[\\/]/.test(program)) throw httpErr(403, 'give a program name, not a path');
    if (BLOCKED_PROGRAMS.has(base) || BLOCKED_PROGRAMS.has(base + '.exe')) throw httpErr(403, 'this program is blocked: ' + base);
    if (['bat', 'cmd', 'ps1'].includes(path.extname(program).slice(1).toLowerCase())) throw httpErr(403, 'script launchers are blocked');
    // interpreters are allowed (python, node) but their inline-code flags are flagged for the user
    const flags = [];
    // Code handed to an interpreter on its own command line: one approval here is one approval to run whatever the page wrote,
    // so the prompt has to say so in words the person can weigh. -c on Python, -e/-p on Node, and the same idea everywhere else
    // an interpreter is reachable by name.
    const INLINE = {
      python: ['-c'], python3: ['-c'], py: ['-c'],
      node: ['-e', '--eval', '-p', '--print'],
      deno: ['eval'], bun: ['-e', '--eval'],
      perl: ['-e', '-E'], ruby: ['-e'], php: ['-r'],
    };
    const inline = INLINE[base] || [];
    if (inline.length && args.some(a => inline.includes(a) || inline.some(f => a.startsWith(f + '=')))) flags.push('runs inline code given on the command line (' + base + ' ' + inline.join('/') + '): the text after it is the program');

    for (const a of args) {
      const cands = [a]; if (a.startsWith('-') && a.indexOf('=') > 0) cands.push(a.slice(a.indexOf('=') + 1));
      for (const c of cands) if (/^([a-zA-Z]:[\\/]|[\\/])/.test(c)) { try { resolveSafe(c, false); } catch (e) { throw httpErr(403, 'argument points outside the allowed folders or at a protected name: ' + mask(c).slice(0, 60)); } }
      if (/(^|[\\/])\.\.([\\/]|$)/.test(a)) { throw httpErr(403, 'argument contains ../'); }
      if (/^https?:\/\//i.test(a) || /\|\s*(sh|bash|iex)\b/.test(a)) flags.push('uses a network address');
    }
    if (base === 'git' && args.some(a => ['push', 'remote', 'credential', 'config'].includes(a))) flags.push('git command that talks to a remote or changes git settings');
    if (base === 'git') flags.push(...gitRepoGuard(cwd, args));
    if (['npm', 'pip', 'pip3', 'cargo', 'dotnet', 'go', 'npx'].includes(base) && args.some(a => ['install', 'add', 'restore', 'get', 'i', 'publish', 'exec', 'dlx'].includes(a))) flags.push('installs or downloads packages');
    // the AI can edit package.json/Makefile/conftest.py without approval, so a harmless-looking command can run that code
    const first = args.find(a => !a.startsWith('-')) || '';
    if (['npm', 'yarn', 'pnpm'].includes(base) && ['run', 'run-script', 'test', 't', 'start', 'build'].includes(first)) flags.push('runs scripts defined in project files (package.json), which the AI may have edited');
    if (['make', 'gmake', 'ninja'].includes(base) || (base === 'cmake' && args.includes('--build'))) flags.push('runs build rules from project files, which the AI may have edited');
    if (['cargo', 'dotnet'].includes(base) && ['build', 'run', 'test', 'check'].includes(first)) flags.push('compiles project code and build scripts, which the AI may have edited');
    if (base === 'pytest' || (['python', 'python3', 'py'].includes(base) && args.includes('pytest'))) flags.push('runs test code and conftest.py from the project');
    return { base, flags };
  }
  // The body of the npm script this command would run. A warning that says "runs scripts in package.json" leaves the person
  // guessing what those scripts are; the file is right there, so the prompt shows it. Read only, size-limited, masked, and it
  // never throws: a missing or unreadable package.json means no body, not a failed command.
  function scriptBody(base, args, cwd) {
    if (!['npm', 'yarn', 'pnpm'].includes(base)) return '';
    const first = args.find(a => !a.startsWith('-')) || '';
    let name = '';
    if (first === 'run' || first === 'run-script') name = args[args.indexOf(first) + 1] || '';
    else if (['test', 't', 'start', 'build'].includes(first)) name = first === 't' ? 'test' : first;
    if (!name || !/^[\w:.-]{1,60}$/.test(name)) return '';
    try {
      const p = path.join(cwd, 'package.json');
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > LIMITS.maxRead) return '';
      const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
      const body = pkg && pkg.scripts && pkg.scripts[name];
      if (typeof body !== 'string' || !body) return '';
      return (name + ': ' + body).slice(0, 400);
    } catch (e) { return ''; }
  }
  function runChild(rec) {
    const p = rec.params;
    return new Promise(resolve => {
      let out = '', truncated = false, done = false, timedOut = false;
      let child;
      const sp = resolveSpawn(p.program, p.args);
      try { child = cp.spawn(sp.program, sp.args, { cwd: rec.cwd, shell: false, windowsHide: true, env: rec.base === 'git' ? gitSafeEnv(safeEnv()) : safeEnv(), stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { state.running = null; return resolve({ exit: -1, output: 'could not start: ' + mask(e.message) }); }
      state.running = { id: rec.id, child };
      const add = d => { if (out.length < LIMITS.maxOut) out += d.toString('utf8'); else truncated = true; };
      child.stdout.on('data', add); child.stderr.on('data', add);
      const kill = () => { try { if (process.platform === 'win32') cp.spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }); else child.kill('SIGKILL'); } catch (e) { /* gone */ } };
      const timer = setTimeout(() => { timedOut = true; kill(); }, rec.timeout * 1000);
      rec.kill = kill;
      const fin = (code, err) => { if (done) return; done = true; clearTimeout(timer); state.running = null; resolve({ exit: code, timedOut, truncated, output: mask(out.slice(0, LIMITS.maxOut) + (err ? '\n' + err : '')) }); };
      child.on('error', e => fin(-1, 'could not run: ' + e.code));
      child.on('close', c => fin(c));
    });
  }
  function safeEnv() { // do not hand secrets in the helper's own environment to child programs
    const e = {}; for (const k of Object.keys(process.env)) if (!/(key|token|secret|password|credential)/i.test(k)) e[k] = process.env[k];
    return e;
  }
  async function execute(rec) {
    if (state.running) { rec.status = 'skipped'; rec.result = { exit: -1, output: 'not started: another command is still running' }; log('run-skipped', { id: rec.id }); return; }
    state.running = { id: rec.id, child: null };
    rec.status = 'running'; log('run-start', { id: rec.id, program: rec.params.program, args: rec.params.args, cwd: rec.cwd, by: rec.approvedBy });
    const r = await runChild(rec);
    rec.result = r; rec.status = 'done'; log('run-end', { id: rec.id, exit: r.exit, timedOut: r.timedOut });
  }
  // terminal prompts run strictly one after another, and a command that was denied/killed/expired while it waited is never shown
  let askChain = Promise.resolve();
  function askInTurn(rec, cb) {
    askChain = askChain.then(() => new Promise(done => {
      if (rec.status !== 'pending') return done();
      let answered = false;
      opts.askTerminal(rec, ok => { if (answered) return; answered = true; try { cb(ok); } finally { done(); } });
    }));
  }
  // pending approvals expire so an abandoned prompt cannot block later commands forever
  const PENDING_TTL = typeof opts.pendingTtlMs === 'number' ? opts.pendingTtlMs : 15 * 60 * 1000;
  const sweeper = PENDING_TTL > 0 ? setInterval(() => {
    const now = Date.now();
    for (const rec of state.approvals.values()) if (rec.status === 'pending' && now - rec.created > PENDING_TTL) { rec.status = 'denied'; log('run-denied', { id: rec.id, by: 'expiry' }); }
  }, Math.min(30000, Math.max(50, Math.floor(PENDING_TTL / 2)))) : null;
  if (sweeper) sweeper.unref();
  routes['POST /run'] = async (req, b) => {
    if (state.running) throw httpErr(409, 'another command is running');
    if (approveMode === 'terminal') { const p = [...state.approvals.values()].find(r => r.status === 'pending'); if (p) throw httpErr(409, 'another command is waiting for your approval in the helper window: ' + mask([p.params.program].concat(p.params.args).join(' ')).slice(0, 120)); }
    const cwd = resolveSafe(b.cwd || roots[0], true);
    if (!fs.statSync(cwd.abs).isDirectory()) throw httpErr(400, 'cwd is not a folder');
    const { base, flags } = checkCommand(b.program, b.args || [], cwd.abs);
    if (b.fromContent) flags.push('requested because of text found in a page or file');
    const id = crypto.randomBytes(8).toString('hex');
    const timeout = Math.min(Math.max(parseInt(b.timeout, 10) || LIMITS.defTimeout, 1), LIMITS.maxTimeout);
    const rec = { id, params: { program: b.program, args: b.args || [] }, cwd: cwd.abs, base, flags, timeout, status: 'pending', created: Date.now(), kill: null, script: scriptBody(base, b.args || [], cwd.abs) };
    const line = [b.program].concat(b.args || []).join(' ');
    // A stored allow entry is an exact command line and nothing else. It also cannot carry a warning past the person: if the line
    // matches an entry but the command is one of the flagged kinds, it is still asked, and the prompt says why so the entry does
    // not look broken.
    const allowed = preApproved.includes(line);
    const pre = allowed && flags.length === 0;
    if (allowed && flags.length) flags.push('a stored allow entry matches this exact command line, but it is still asked because of the warning above');
    state.approvals.set(id, rec);
    if (state.approvals.size > 200) state.approvals.delete(state.approvals.keys().next().value);
    log('run-request', { id, program: b.program, args: b.args, cwd: cwd.abs, flags, pre });
    if (pre) { rec.approvedBy = 'preapproved'; execute(rec); }
    else if (approveMode === 'terminal' && typeof opts.askTerminal === 'function') askInTurn(rec, ok => {
      if (rec.status !== 'pending') { log('run-skipped', { id: rec.id, by: 'stale-answer' }); return; }
      if (ok) { rec.approvedBy = 'terminal'; execute(rec); } else { rec.status = 'denied'; log('run-denied', { id, by: 'terminal' }); }
    });
    return { id, status: rec.status, flags, command: line, cwd: cwd.abs, timeout, approveMode };
  };
  routes['GET /approvals'] = async () => ({ pending: [...state.approvals.values()].filter(r => r.status === 'pending').map(r => ({ id: r.id, command: [r.params.program].concat(r.params.args).join(' '), cwd: r.cwd, flags: r.flags, timeout: r.timeout, script: r.script || '' })) });
  routes['POST /approve'] = async (req, b) => {
    if (approveMode !== 'ui') throw httpErr(403, 'approval is done in the helper terminal in this mode');
    const rec = state.approvals.get(String(b.id)); if (!rec || rec.status !== 'pending') throw httpErr(404, 'no pending command');
    if (!b.approve) { rec.status = 'denied'; log('run-denied', { id: rec.id, by: 'ui' }); return { id: rec.id, status: 'denied' }; }
    if (state.running) throw httpErr(409, 'another command is running');
    rec.approvedBy = 'ui'; execute(rec); return { id: rec.id, status: 'running' };
  };
  routes['POST /run/status'] = async (req, b) => {
    const rec = state.approvals.get(String(b.id)); if (!rec) throw httpErr(404, 'unknown command');
    return { id: rec.id, status: rec.status, result: rec.result || null };
  };
  routes['POST /run/kill'] = async (req, b) => {
    const rec = state.approvals.get(String(b.id)); if (!rec) throw httpErr(404, 'unknown command');
    if (rec.status === 'pending') { rec.status = 'denied'; return { ok: true }; }
    if (rec.kill) { rec.kill(); log('run-kill', { id: rec.id }); }
    return { ok: true };
  };
  routes['POST /stop'] = async () => { log('stop', {}); setTimeout(() => { server.close(); if (server.closeAllConnections) server.closeAllConnections(); }, 50); return { ok: true }; };

  const PUBLIC = new Set(['GET /health', 'POST /pair']);
  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req.headers.host)) return send(res, 403, { error: 'bad host' });
      const o = req.headers.origin;
      if (o && !origins.has(o)) { log('bad-origin', { origin: o }); return send(res, 403, { error: 'origin not allowed' }); }
      cors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      const key = req.method + ' ' + req.url.split('?')[0];
      const fn = routes[key];
      if (!fn) return send(res, 404, { error: 'not found' });
      // browsers always send Origin on cross-site requests; a request with no Origin can only come from a local program,
      // which still needs the token, so no extra rule is needed for it.
      if (!PUBLIC.has(key)) authed(req);
      const b = req.method === 'POST' ? await body(req) : {};
      send(res, 200, await fn(req, b));
    } catch (e) { send(res, e.status || 500, { error: e.status ? e.message : 'internal error' }); if (!e.status) log('error', { m: e.message }); }
  });
  return {
    server, state, roots, log,
    listen: (port) => new Promise(r => server.listen(port || 0, '127.0.0.1', () => { state.port = server.address().port; r(state.port); })),
    // Closing the helper ends it. A command still running is killed here: an approved command that outlives the helper keeps
    // running with nobody watching its output, and the window that was showing it is gone.
    close: () => new Promise(r => {
      const running = state.running && state.running.child;
      if (running) { try { running.kill('SIGKILL'); } catch (e) { /* already gone */ } }
      if (sweeper) clearInterval(sweeper);
      server.close(r);
      if (server.closeAllConnections) server.closeAllConnections();
    }),
    pairCode: () => state.code,
  };
}

function main(argv) {
  const a = { roots: [], origins: [], hosts: [], port: 8765, approve: 'terminal', pre: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--root') { a.roots.push(v); i++; } else if (k === '--origin') { a.origins.push(v); i++; } else if (k === '--host') { a.hosts.push(v); i++; }
    else if (k === '--port') { a.port = parseInt(v, 10); i++; } else if (k === '--approve') { a.approve = v; i++; } else if (k === '--allow') { a.pre.push(v); i++; }
    else if (k === '--help' || k === '-h') { console.log('node forge-helper.cjs --root FOLDER [--root FOLDER] [--port 8765] [--origin URL] [--host NAME] [--approve terminal|ui] [--allow "program arg arg"]\n  default approval is terminal (you answer in this window). --approve ui is weaker: any script in the Forge page holds the same token that approves commands.'); process.exit(0); }
  }
  if (!a.roots.length) { console.error('Give at least one folder: --root C:\\forge-projects'); process.exit(1); }
  const h = create({ roots: a.roots, origins: a.origins, hosts: a.hosts, approveMode: a.approve, preApproved: a.pre, askTerminal: (rec, cb) => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question('\nRun this command?\n  ' + [rec.params.program].concat(rec.params.args).join(' ') + '\n  in ' + rec.cwd + (rec.script ? '\n  script -> ' + rec.script : '') + (rec.flags.length ? '\n  WARNING: ' + rec.flags.join('; ') : '') + '\n[y/N] ', ans => { rl.close(); cb(/^y/i.test(ans)); });
  } });
  h.listen(a.port).then(p => {
    console.log('Forge helper is running on 127.0.0.1:' + p + ' (this computer only).');
    console.log('Allowed folders: ' + h.roots.join(', '));
    console.log('\nPairing code (type it once in Forge): ' + h.pairCode());
    console.log('Approval mode: ' + a.approve + (a.approve === 'ui' ? ' (WEAKER: any script in the Forge page can approve commands)' : ' (safer default: you approve commands here, in this window)') + '. Log: ~/.forge-helper/log.jsonl. Stop: close this window (a command still running is stopped too).\n');
  });
}
if (require.main === module) main(process.argv.slice(2));
module.exports = { create, BLOCKED_PROGRAMS, LIMITS, resolveSpawn, maskDeep };
