// @ts-check
/* global TextEncoder */
// Forge V6 project intelligence - file discovery (P2).
//
// Spec P2: "file discovery with ignore/secret/size/symlink policy". The rules
// here are the security-relevant part of indexing: a file classified as a secret
// or a binary is never read, and a symlink is never followed unless the policy
// says so explicitly.
//
// Pure module: the filesystem and the hash function are injected, so the same
// code runs on a Node adapter, an OPFS adapter or an in-memory test adapter.
// (packages/project-intelligence/*-node.js are the Node adapters and are the
// only files in this package allowed to import Node built-ins.)
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tiff', '.avif', '.heic'];
const MEDIA_EXT = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.mp3', '.wav', '.ogg', '.flac', '.m4a'];
const ARCHIVE_EXT = ['.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar'];
const BINARY_EXT = [...IMAGE_EXT, ...MEDIA_EXT, ...ARCHIVE_EXT,
  '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a', '.lib', '.class', '.jar', '.wasm',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.sqlite', '.db', '.pyc', '.node', '.map'];

export const DEFAULT_POLICY = Object.freeze({
  maxFileBytes: 512 * 1024,
  maxFiles: 20000,
  ignoreDirs: Object.freeze(['.git', '.hg', '.svn', 'node_modules', 'bower_components', 'dist',
    '.next', '.nuxt', 'coverage', '.cache', '__pycache__', '.venv', 'venv',
    '.idea', '.vscode', '.gradle', '.mypy_cache', '.pytest_cache', '.tox']),
  ignoreFiles: Object.freeze(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'Pipfile.lock',
    'Cargo.lock', 'composer.lock', 'Gemfile.lock', 'go.sum']),
  // compared lowercase
  secretNames: Object.freeze(['.env', '.env.local', '.env.development', '.env.production', '.env.test',
    'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.npmrc', '.pypirc', '.netrc', 'credentials.json', 'credentials',
    'secrets.json', 'secrets.yaml', 'secrets.yml', 'service-account.json', '.git-credentials', '.htpasswd',
    'kubeconfig', '.dockerconfigjson', 'terraform.tfstate', 'terraform.tfstate.backup', '.boto', '.s3cfg',
    '.pgpass', '.vault-token', 'application_default_credentials.json', '.secret', 'wp-config.php', '.my.cnf', '.pgservice.conf']),
  secretPatterns: Object.freeze([/\.tfvars(\.json)?$/, /(^|[._-])secrets?([._-].*)?\.(ya?ml|json|toml|ini)$/, /\.secret$/, /^firebase-adminsdk.*\.json$/, /\.tfstate(\.backup)?$/, /^\.env(\..+)?$/, /^kubeconfig/, /service[-_]?account.*\.json$/]),
  secretDirs: Object.freeze(['.aws', '.ssh', '.gnupg', '.kube']),
  // directories skipped only at the project root (src/build, src/env, lib/vendor are real source)
  rootOnlyIgnoreDirs: Object.freeze(['build', 'out', 'vendor', 'env', 'target', 'obj']),
  secretExtensions: Object.freeze(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.asc', '.gpg']),
  binaryExtensions: Object.freeze(BINARY_EXT),
  followSymlinks: false,
});

/** @param {string} p */
export function toPosix(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** @param {string} p */
export function extensionOf(p) {
  const base = toPosix(p).split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

/** @param {string} p */
export function basenameOf(p) {
  return toPosix(p).split('/').pop() || '';
}

/**
 * Decide what happens to one path, before any content is read.
 * @param {string} path relative path (posix or windows separators)
 * @param {typeof DEFAULT_POLICY} [policy]
 * @returns {{ action: 'read' } | { action: 'skip', reason: string }}
 */
export function classifyPath(path, policy = DEFAULT_POLICY) {
  const posix = toPosix(path);
  const segments = posix.split('/');
  const base = segments[segments.length - 1] || '';
  const lowerSegs = segments.map((x) => x.toLowerCase());
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (policy.ignoreDirs.includes(segments[i])) return { action: 'skip', reason: `ignored-dir:${segments[i]}` };
    if (i === 0 && policy.rootOnlyIgnoreDirs.includes(segments[i])) return { action: 'skip', reason: `ignored-dir:${segments[i]}` };
    if (policy.secretDirs.includes(lowerSegs[i])) return { action: 'skip', reason: `secret-dir:${segments[i]}` };
  }
  if (policy.ignoreDirs.includes(base) || (segments.length === 1 && policy.rootOnlyIgnoreDirs.includes(base))) return { action: 'skip', reason: `ignored-dir:${base}` };
  if (/\.(?:min|bundle)\.(?:js|css|mjs)$/i.test(base)) return { action: 'skip', reason: `generated:${base}` };
  if (policy.ignoreFiles.includes(base)) return { action: 'skip', reason: `lockfile:${base}` };
  const lbase = base.toLowerCase();
  const stem = lbase.replace(/(?:\.(?:bak|old|orig|save|backup|copy|tmp|swp)|~)$/, '');
  if (stem !== lbase) {
    const inner = classifyPath(posix.slice(0, posix.length - (lbase.length - stem.length)), policy);
    if (inner.action === 'skip' && inner.reason.startsWith('secret')) return { action: 'skip', reason: `secret-backup:${base}` };
  }
  if (policy.secretNames.includes(lbase) || policy.secretPatterns.some((re) => re.test(lbase))) return { action: 'skip', reason: `secret:${base}` };
  const ext = extensionOf(posix); // lowercased
  if (policy.secretExtensions.includes(ext)) return { action: 'skip', reason: `secret-ext:${ext}` };
  if (policy.binaryExtensions.includes(ext)) return { action: 'skip', reason: `binary:${ext}` };
  return { action: 'read' };
}

/**
 * Walk a project and return the readable text files plus everything skipped and why.
 * @param {{ root: string, fs: { list: (dir: string) => Promise<Array<{ name: string, isDir: boolean, isSymlink?: boolean, size?: number }>>, readText: (path: string) => Promise<string> }, policy?: typeof DEFAULT_POLICY, hash?: (text: string) => string, maxFiles?: number }} options
 */
export async function discover(options) {
  const { root, fs } = options || {};
  if (!root || typeof root !== 'string') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'discover: a project root is required', {});
  }
  if (!fs || typeof fs.list !== 'function' || typeof fs.readText !== 'function') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'discover: an fs adapter with list() and readText() is required', {});
  }
  const policy = options.policy || DEFAULT_POLICY;
  const hash = typeof options.hash === 'function' ? options.hash : null;
  const maxFiles = typeof options.maxFiles === 'number' ? options.maxFiles : policy.maxFiles;

  /** @type {Array<{ path: string, size: number, hash: string|null, ext: string, text: string }>} */
  const files = [];
  /** @type {Array<{ path: string, reason: string }>} */
  const skipped = [];
  const queue = [''];
  let capped = false;

  while (queue.length) {
    const dir = queue.shift();
    if (dir === undefined) break;
    let entries;
    try {
      entries = await fs.list(dir);
    } catch (err) {
      skipped.push({ path: dir || '.', reason: `unreadable-dir:${/** @type {Error} */ (err).message}` });
      continue;
    }
    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      const posix = toPosix(rel);
      if (entry.isSymlink && !policy.followSymlinks) { skipped.push({ path: posix, reason: 'symlink' }); continue; }
      if (entry.isDir) {
        const verdict = classifyPath(posix, policy);
        if (verdict.action === 'skip') { skipped.push({ path: posix, reason: verdict.reason }); continue; }
        queue.push(posix);
        continue;
      }
      const verdict = classifyPath(posix, policy);
      if (verdict.action === 'skip') { skipped.push({ path: posix, reason: verdict.reason }); continue; }
      const size = typeof entry.size === 'number' ? entry.size : 0;
      if (size > policy.maxFileBytes) { skipped.push({ path: posix, reason: `too-large:${size}` }); continue; }
      if (files.length >= maxFiles) { skipped.push({ path: posix, reason: 'file-cap' }); capped = true; continue; }
      let text;
      try {
        text = await fs.readText(posix);
      } catch (err) {
        skipped.push({ path: posix, reason: `unreadable:${/** @type {Error} */ (err).message}` });
        continue;
      }
      if (text.slice(0, 8192).includes('\u0000')) { skipped.push({ path: posix, reason: 'binary:nul' }); continue; }
      files.push({ path: posix, size: new TextEncoder().encode(text).length, hash: hash ? hash(text) : null, ext: extensionOf(posix), text });
    }
  }

  return {
    root,
    files,
    skipped,
    stats: {
      fileCount: files.length,
      skippedCount: skipped.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      capped,
      byReason: skipped.reduce((acc, s) => {
        const key = s.reason.split(':')[0];
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, /** @type {Record<string, number>} */ ({})),
    },
  };
}
