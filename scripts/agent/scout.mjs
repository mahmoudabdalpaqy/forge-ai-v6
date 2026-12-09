// The discovery bot. For each capability Forge lacks it searches GitHub, judges each candidate (licence, upkeep, size),
// fetches the ones that pass into an isolated folder, RUNS them against the capability's probe, and wires only what passed.
// Nothing is connected that has not been run. Output: forge-toolbelt.json plus SCOUT lines.
//   node scripts/agent/scout.mjs [--manifest forge-toolbelt.json] [--max N]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gh, fetchVendored } from './tools.mjs';
import { judgeRepo, judgeFile, licenceOf, stdlibOnly } from './policy.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// A probe runs a candidate in isolation and says whether it does the capability's job. The acceptance check is the probe.
export const PROBES = {
  'vpn-check': (dir) => {
    spawnSync('pkill', ['-f', 'socks5.py']);
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'vpn-benchmark.mjs'), dir], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 180000 });
    spawnSync('pkill', ['-f', 'socks5.py']);
    const out = String(r.stdout || '');
    const cause = out.split('\n').find((l) => l.startsWith('VPN_CAUSE')) || out.split('\n').find((l) => l.startsWith('VPN_RESULT')) || '';
    return { passed: r.status === 0, note: cause.slice(0, 300) };
  },
};

// Pure: which files of a repo tree are worth trying for this capability.
export function pickFiles(tree, cap) {
  const re = new RegExp(cap.filePattern);
  return (tree || [])
    .filter((t) => t.type === 'blob' && re.test(t.path) && !/(^|\/)(test|tests|setup|conftest|docs?)(\/|\.|_)/i.test(t.path) && judgeFile(t).ok && t.size > 600)
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.size - b.size)
    .slice(0, 6);
}

export function upsert(manifest, entry) {
  const i = manifest.tools.findIndex((t) => t.repo_url === entry.repo_url && t.file === entry.file);
  if (i >= 0) manifest.tools[i] = entry; else manifest.tools.push(entry);
  return manifest;
}

export async function scout({ manifestPath, capabilities, max = 10, log = console.log, probes = PROBES }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const now = new Date().toISOString();
  for (const cap of capabilities) {
    const repos = new Map();
    for (const q of cap.queries) {
      try { for (const r of (await gh('/search/repositories?q=' + encodeURIComponent(q) + '&sort=stars&per_page=15')).items || []) repos.set(r.full_name, r); }
      catch (e) { log('SCOUT search_failed ' + q + ' :: ' + e.message); }
    }
    log('SCOUT capability=' + cap.id + ' repos_found=' + repos.size);
    let trials = 0;
    for (const [name, r] of repos) {
      const j = judgeRepo(r);
      if (!j.ok) { log('SCOUT refused ' + name + ' :: ' + j.reasons.join('; ')); continue; }
      if (trials >= Math.min(max, cap.maxTrials || max)) break;
      let tree;
      try { tree = (await gh('/repos/' + name + '/git/trees/' + r.default_branch + '?recursive=1')).tree; } catch (e) { log('SCOUT tree_failed ' + name); continue; }
      for (const f of pickFiles(tree, cap)) {
        if (trials >= Math.min(max, cap.maxTrials || max)) break;
        // A scheduled bot must not re-run what it already ran: a candidate that was tried stays tried, with its verdict.
        if (manifest.tools.some((t) => t.repo_url === r.html_url && t.file === f.path && t.probe && t.probe.ran)) { log('SCOUT already_tried ' + name + '/' + f.path); continue; }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-'));
        let fetched;
        try { fetched = await fetchVendored(dir, { repo: name, file: f.path, dest: cap.dest }); } catch (e) { log('SCOUT fetch_failed ' + name + '/' + f.path + ' :: ' + e.message); continue; }
        if (!fetched.ok) { log('SCOUT skipped ' + name + '/' + f.path + ' :: ' + fetched.output); continue; }
        const src = fs.readFileSync(path.join(dir, cap.dest), 'utf8');
        if (!(cap.contentMustHave || []).every((s) => src.includes(s)) || !(cap.contentAnyOf || []).some((s) => src.includes(s))) { log('SCOUT skipped ' + name + '/' + f.path + ' :: does not look like the capability'); continue; }
        if (cap.stdlibOnly !== false) { const so = stdlibOnly(src); if (!so.ok) { log('SCOUT skipped ' + name + '/' + f.path + ' :: ' + so.reasons[0]); continue; } }
        trials++;
        const t0 = Date.now();
        const probe = probes[cap.probe](dir);
        const rec = fetched.record;
        const entry = { name: r.name, repo_url: r.html_url, licence: rec.licence, capability: cap.id + ': ' + cap.need, file: f.path, commit: rec.commit, sha256: rec.sha256, stars: r.stargazers_count, pushed_at: r.pushed_at, size_kb: r.size, tried_at: now, probe: { ran: true, passed: probe.passed, note: probe.note, ms: Date.now() - t0 }, wired: probe.passed };
        upsert(manifest, entry);
        log('SCOUT tried ' + name + '/' + f.path + ' ' + rec.licence + ' passed=' + probe.passed + ' wired=' + probe.passed + ' :: ' + probe.note.slice(0, 160));
      }
    }
  }
  manifest.updated_at = now;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const manifestPath = path.resolve(get('--manifest', path.join(REPO_ROOT, 'forge-toolbelt.json')));
  const caps = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'forge-capabilities.json'), 'utf8')).capabilities;
  const m = await scout({ manifestPath, capabilities: caps, max: Number(get('--max', 10)) });
  console.log('SCOUT done tools=' + m.tools.length + ' wired=' + m.tools.filter((t) => t.wired).length);
}
