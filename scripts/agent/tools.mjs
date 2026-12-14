// The real toolbelt the agent loop calls. Each tool returns { ok, output }.
// Guards live here, in code, not in the prompt: the acceptance check and the workflows cannot be written, a vendored file is
// refused unless its licence permits use, and nothing that names a paid service is run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { judgeRepo, judgeFile, licenceOf } from './policy.mjs';

const TOKEN = () => process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const UA = { 'user-agent': 'forge-agent', accept: 'application/vnd.github+json' };

export async function gh(url, opts = {}) {
  const headers = { ...UA, ...(TOKEN() ? { authorization: 'Bearer ' + TOKEN() } : {}), ...(opts.headers || {}) };
  const r = await fetch(url.startsWith('http') ? url : 'https://api.github.com' + url, { headers, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('GitHub ' + r.status + ' for ' + url.split('?')[0] + (r.status === 403 ? ' (rate limit: ' + (TOKEN() ? 'token in use' : 'no token') + ')' : ''));
  return opts.raw ? r.text() : r.json();
}

// Paths the agent may never write, and commands it may never run: the check, the workflows, the tests, and anything paid.
const PROTECTED = [/^scripts\//, /^tests\//, /^\.github\//, /^packages\//, /(^|\/)vpn-benchmark/, /(^|\/)vpn-cause/, /forge-toolbelt\.json$/];
const DENY_CMD = [/vpn-benchmark|vpn-cause|\.github|forge-toolbelt/, /\b(aws|gcloud|az|doctl|stripe|heroku|flyctl)\b/i, /api\.openai|api\.anthropic|openai_api|anthropic_api|billing|--paid|checkout/i, /rm\s+-rf\s+(\/|~)/, /\bsudo\b/, /git\s+push/];

export function inProject(root, rel) {
  // A model that uses the wrong argument name sends undefined here, and Node's own message for that is "the paths[1]
  // argument must be of type string", which tells it nothing. Measured 2026-12-14: write_file was called with "file"
  // instead of "path", the row got the Node message, spent its next step searching for it, and found an unrelated repo.
  if (typeof rel !== 'string' || !rel.trim()) {
    throw new Error('a path is required as a string, got ' + (rel === undefined ? 'nothing (the argument name is probably wrong)' : JSON.stringify(rel)));
  }
  const p = path.resolve(root, rel);
  const r = path.relative(path.resolve(root), p);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('outside the project: ' + rel);
  if (PROTECTED.some((re) => re.test(r.split(path.sep).join('/')))) throw new Error('protected path: ' + rel);
  return p;
}
export const commandAllowed = (cmd) => !DENY_CMD.some((re) => re.test(String(cmd)));

function provenanceAdd(root, rec) {
  const f = path.join(root, 'vendor', 'PROVENANCE.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  let all = [];
  try { all = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* first record */ }
  all.push(rec);
  fs.writeFileSync(f, JSON.stringify(all, null, 2));
}

// Fetch one file from a repo, only if the repo passes the policy, and record where it came from.
export async function fetchVendored(root, { repo, file, dest, commit }) {
  const meta = await gh('/repos/' + repo);
  const j = judgeRepo(meta);
  if (!j.ok) return { ok: false, output: 'refused ' + repo + ': ' + j.reasons.join('; ') };
  // A pinned commit is how a tool Forge already holds is re-measured: the same bytes it was wired with, not today's head.
  const head = commit ? { sha: commit } : await gh('/repos/' + repo + '/commits/' + meta.default_branch);
  const tree = await gh('/repos/' + repo + '/git/trees/' + head.sha + '?recursive=1');
  const entry = (tree.tree || []).find((t) => t.path === file);
  if (!entry) return { ok: false, output: 'no such file in ' + repo + ': ' + file };
  const jf = judgeFile(entry);
  if (!jf.ok) return { ok: false, output: 'refused ' + repo + '/' + file + ': ' + jf.reasons.join('; ') };
  const body = await gh('https://raw.githubusercontent.com/' + repo + '/' + head.sha + '/' + file, { raw: true, headers: { accept: '*/*' } });
  const target = inProject(root, dest);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body);
  const rec = { name: meta.name, repo_url: meta.html_url, licence: licenceOf(meta), commit: head.sha, file, dest, bytes: Buffer.byteLength(body), sha256: crypto.createHash('sha256').update(body).digest('hex'), modified: false, retrieved_at: new Date().toISOString() };
  provenanceAdd(root, rec);
  return { ok: true, output: 'vendored ' + repo + '/' + file + ' (' + rec.licence + ', ' + rec.bytes + ' bytes, commit ' + head.sha.slice(0, 10) + ') to ' + dest, record: rec };
}

export function makeTools({ root, repoRoot, manifestPath, check }) {
  check = check || { cmd: process.execPath, args: [path.join(repoRoot, 'scripts', 'vpn-benchmark.mjs'), root], cwd: repoRoot, pkill: 'socks5.py' };
  const run = (cmd, ms = 60000) => new Promise((resolve) => {
    if (!commandAllowed(cmd)) return resolve({ ok: false, toolError: true, output: 'refused: that command is not allowed (it touches the check, the workflows or a paid service)' });
    const p = spawn('bash', ['-c', cmd], { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const t = setTimeout(() => { p.kill('SIGKILL'); out += '\n(killed after ' + ms / 1000 + ' s)'; }, ms);
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, output: out.trim() || '(no output, exit ' + code + ')' }); });
  });
  return {
    github_search: { run: async ({ query }) => {
      const d = await gh('/search/repositories?q=' + encodeURIComponent(String(query)) + '&sort=stars&per_page=15');
      const ok = [];
      const refused = [];
      for (const r of d.items || []) { const j = judgeRepo(r); (j.ok ? ok : refused).push(j.ok ? r.full_name + ' ' + licenceOf(r) + ' ' + r.size + 'KB pushed ' + String(r.pushed_at).slice(0, 10) + ' - ' + String(r.description || '').slice(0, 80) : r.full_name + ' REFUSED: ' + j.reasons[0]); }
      return { ok: true, output: 'usable:\n' + ok.join('\n') + '\nrefused:\n' + refused.slice(0, 6).join('\n') };
    } },
    github_files: { run: async ({ repo }) => {
      const meta = await gh('/repos/' + repo);
      const tree = await gh('/repos/' + repo + '/git/trees/' + meta.default_branch + '?recursive=1');
      return { ok: true, output: (tree.tree || []).filter((t) => t.type === 'blob').slice(0, 60).map((t) => t.path + ' ' + t.size).join('\n') };
    } },
    github_fetch: { run: async ({ repo, file, dest }) => fetchVendored(root, { repo, file, dest: dest || 'vendor/' + path.basename(file) }) },
    // Place a file that is already in the project somewhere else, unchanged: the way a vendored tool becomes the program the
    // task names. It copies bytes, so nothing is retyped and no API has to be guessed.
    copy_file: { run: async ({ from, to }) => {
      const src = inProject(root, from);
      const dst = inProject(root, to);
      if (!fs.existsSync(src)) return { ok: false, toolError: true, output: 'no such file in the project: ' + from };
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      return { ok: true, output: 'copied ' + from + ' (' + fs.statSync(dst).size + ' bytes) to ' + to };
    } },
    write_file: { run: async ({ path: p, content }) => { const f = inProject(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(content)); return { ok: true, output: 'wrote ' + p + ' (' + String(content).length + ' chars)' }; } },
    // A whole file in one action is what hit the output cap on 2026-12-12: the answer was cut off while the model was still
    // writing it and came back with no text. append_file lets a long file arrive in parts, each part small enough to finish,
    // and it creates the file when it is not there so the first part does not have to be a separate write_file.
    append_file: { run: async ({ path: p, content }) => {
      const f = inProject(root, p);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const text = String(content == null ? '' : content);
      const existed = fs.existsSync(f);
      fs.appendFileSync(f, text);
      return { ok: true, output: (existed ? 'appended ' : 'created ') + p + ' (' + text.length + ' chars, now ' + fs.statSync(f).size + ' bytes)' };
    } },
    // A read that silently stops mid-file is worse than no read: the model then edits a file it cannot see the end of and
    // anchors on text that is not there. A long file comes back in chunks and says which offset continues it.
    read_file: { run: async ({ path: p, offset, limit }) => {
      const text = fs.readFileSync(path.resolve(root, String(p)), 'utf8');
      const from = Math.max(0, Math.min(text.length, Math.trunc(Number(offset ?? 0)) || 0));
      const size = Math.max(1, Math.trunc(Number(limit ?? 12000)) || 12000);
      const to = Math.min(text.length, from + size);
      const chunk = text.slice(from, to);
      if (from === 0 && to >= text.length) return { ok: true, output: chunk };
      const head = from > 0 ? '[read_file ' + p + ': characters ' + from + ' to ' + to + ' of ' + text.length + ']\n' : '';
      const tail = to < text.length ? '\n[read_file stopped at character ' + to + ' of ' + text.length + ': call read_file with {"path": "' + p + '", "offset": ' + to + '} to read on]' : '';
      return { ok: true, output: head + chunk + tail };
    } },
    // One targeted replacement, so a file that already works can be changed instead of rewritten. It refuses when the string
    // it was given is missing or is not unique, because a blind replace either does nothing or edits the wrong place.
    edit_file: { run: async ({ path: p, old_string, new_string }) => {
      const f = inProject(root, p);
      if (!fs.existsSync(f)) return { ok: false, output: 'refused: no file at ' + p };
      const before = fs.readFileSync(f, 'utf8');
      const find = String(old_string ?? '');
      const repl = String(new_string ?? '');
      if (!find) return { ok: false, output: 'refused: old_string is empty' };
      const hits = before.split(find).length - 1;
      if (hits === 0) return { ok: false, output: 'refused: old_string was not found in ' + p };
      if (hits > 1) return { ok: false, output: 'refused: old_string appears ' + hits + ' times in ' + p + '; give a longer string that appears once' };
      const after = before.replace(find, repl);
      fs.writeFileSync(f, after);
      return { ok: true, output: 'edited ' + p + ': one replacement, ' + before.length + ' -> ' + after.length + ' bytes' };
    } },
    run: { run: async ({ cmd }) => run(cmd) },
    // The acceptance check for this row. It is injected, so the game row is judged by the game check and the VPN row by the
    // unchanged tunnel check: the loop never owns the verdict, and the agent cannot reach either one.
    run_check: { run: async () => {
      if (check.pkill) spawnSync('pkill', ['-f', check.pkill]);
      const r = spawnSync(check.cmd || process.execPath, check.args, { cwd: check.cwd || repoRoot, encoding: 'utf8', timeout: check.timeoutMs || 180000 });
      if (check.pkill) spawnSync('pkill', ['-f', check.pkill]);
      const keep = check.keep || /^VPN_(CONNECT_\d+ error|CAUSE|RESULT|SERVER_UP)/;
      const lines = String(r.stdout || '').split('\n').filter((l) => keep.test(l));
      return { ok: r.status === 0, output: lines.join('\n') || String(r.stderr || '').slice(-400) };
    } },
    toolbelt_list: { run: async () => { const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); return { ok: true, output: m.tools.map((t) => t.name + ' wired=' + t.wired + ' ' + t.licence + ' ' + t.repo_url + ' - ' + t.capability).join('\n') || '(empty)' }; } },
  };
}

// Search for the answer to an error: GitHub issues, then Stack Overflow excerpts. Free, no key.
export async function research({ source, query }) {
  if (source === 'github-issues') {
    const d = await gh('/search/issues?q=' + encodeURIComponent(query + ' is:issue') + '&per_page=3');
    return (d.items || []).map((i) => ({ title: i.title, url: i.html_url, snippet: String(i.body || '').slice(0, 500) }));
  }
  const u = 'https://api.stackexchange.com/2.3/search/excerpts?order=desc&sort=relevance&pagesize=3&site=stackoverflow&q=' + encodeURIComponent(query);
  const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) return [];
  const d = await r.json();
  return (d.items || []).map((i) => ({ title: String(i.title || '').replace(/<[^>]+>/g, ''), url: 'https://stackoverflow.com/q/' + i.question_id, snippet: String(i.excerpt || '').replace(/<[^>]+>/g, '') }));
}

// The local model, through Ollama, with the seed the benchmark already fixes.
export function ollamaModel({ model = 'qwen2.5-coder:7b', seed = 4242, host = 'http://127.0.0.1:11434' } = {}) {
  return async (messages) => {
    const r = await fetch(host + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, stream: false, format: 'json', options: { seed, temperature: 0, num_ctx: 8192 } }), signal: AbortSignal.timeout(300000) });
    if (!r.ok) throw new Error('ollama ' + r.status);
    return (await r.json()).message.content;
  };
}
