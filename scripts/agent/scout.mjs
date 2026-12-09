// The discovery bot. For each capability Forge lacks it searches GitHub, judges each candidate (licence, upkeep, size),
// fetches the ones that pass into an isolated folder, RUNS them against the capability's probe, and wires only what passed.
// Nothing is connected that has not been run.
//
// Passing is not enough to be wired. A candidate is measured on the same check, on the same input, under the same
// conditions as whatever Forge uses for that job now, and it replaces the current holder only when it is equal or faster on
// that measurement. A newer commit of a tool already held wins nothing by being newer. When the bot has no measurement for
// the current holder it measures the holder first and replaces nothing until it does.
//
// A wired entry is a claim that Forge is at least as good as it was, and the bot keeps proving it: every run re-measures
// the holder, and a wired tool that comes out worse than the holder it replaced is removed and that holder restored, with
// both numbers and the reason kept in the manifest.
// Output: forge-toolbelt.json plus SCOUT lines.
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

// Every measurement is the median of this many runs of the same check, so one slow runner does not decide a swap.
export const RUNS = 3;

// Pure: the number a comparison is made on.
export function median(xs) {
  const a = (xs || []).filter((x) => typeof x === 'number' && isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

// Pure: may this candidate replace what Forge uses now?
export function decideWiring({ passed, ms, holder }) {
  if (!passed) return { wired: false, reason: 'did not pass the check' };
  if (!holder) return { wired: true, reason: 'first measured tool for this capability' };
  const hms = holder.holder && typeof holder.holder.ms === 'number' ? holder.holder.ms : null;
  if (hms == null) return { wired: false, reason: 'no measurement for the current holder, so it is not replaced' };
  if (ms == null) return { wired: false, reason: 'the candidate has no measurement, so it cannot win' };
  if (ms <= hms) return { wired: true, reason: 'equal or better than current' };
  return { wired: false, reason: 'slower or worse than current' };
}

// Pure: has the wired tool stopped being at least as good as the one it replaced?
export function decideRollback({ now, holder }) {
  const prev = holder && holder.previous;
  if (!prev || typeof prev.ms !== 'number') return { rollback: false, reason: 'no previous holder recorded' };
  if (!now || typeof now.ms !== 'number') return { rollback: false, reason: 'no fresh measurement' };
  if (!now.passed) return { rollback: true, reason: 'fails the check now' };
  if (now.ms > prev.ms) return { rollback: true, reason: 'slower or worse than the previous holder' };
  return { rollback: false, reason: 'still at least as good as the previous holder' };
}

// The capability an entry belongs to, in both the shape older entries were written in and the shape written now.
export function capabilityIdOf(t) {
  return t.capability_id || String(t.capability || '').split(':')[0];
}

export function currentHolder(manifest, cap) {
  return manifest.tools.find((t) => t.wired === true && capabilityIdOf(t) === cap.id) || null;
}

// Run the same check the same number of times and keep the median, plus every run so the number can be audited.
export function measure(probeFn, dir, runs = RUNS) {
  const out = [];
  for (let i = 0; i < runs; i++) {
    const t0 = Date.now();
    const p = probeFn(dir);
    out.push({ passed: p.passed, note: p.note, ms: Date.now() - t0 });
  }
  const failing = out.find((r) => !r.passed);
  return {
    ran: true,
    passed: !failing,
    note: (failing || out[0]).note,
    ms: median(out.map((r) => r.ms)),
    runs: out.length,
    all_ms: out.map((r) => r.ms),
  };
}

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

// Measure an entry Forge already holds, from its own pinned commit, on the same check as a candidate.
async function measureAt(entry, cap, probes, log, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  const repo = String(entry.repo_url).replace('https://github.com/', '');
  let fetched;
  try { fetched = await fetchVendored(dir, { repo, file: entry.file, dest: cap.dest, commit: entry.commit }); }
  catch (e) { log('SCOUT ' + label + '_unmeasured ' + entry.name + ' :: ' + e.message); return null; }
  if (!fetched.ok) { log('SCOUT ' + label + '_unmeasured ' + entry.name + ' :: ' + fetched.output); return null; }
  if (entry.sha256 && fetched.record.sha256 !== entry.sha256) { log('SCOUT ' + label + '_unmeasured ' + entry.name + ' :: the file at that commit is not the recorded sha256'); return null; }
  const m = measure(probes[cap.probe], dir);
  log('SCOUT ' + label + '_measured ' + entry.name + ' ms=' + m.ms + ' runs=' + m.runs + ' passed=' + m.passed);
  return m;
}

// Re-measure the wired tool and roll it back when it is no longer at least as good as the one it replaced.
async function revalidate(manifest, cap, probes, log) {
  const holder = currentHolder(manifest, cap);
  if (!holder) return null;
  const now = new Date().toISOString();
  const m = await measureAt(holder, cap, probes, log, 'holder');
  if (!m) { log('SCOUT holder_unmeasured ' + holder.name + ' :: nothing replaces it this run'); return holder; }
  const d = decideRollback({ now: m, holder });
  if (d.rollback) {
    const prev = holder.previous;
    const back = manifest.tools.find((t) => t.repo_url === prev.repo_url && t.file === prev.file) || null;
    holder.wired = false;
    holder.reason = 'rolled back: ' + d.reason + ' (' + m.ms + ' ms now against ' + prev.ms + ' ms for ' + prev.name + ')';
    holder.rolled_back_at = now;
    holder.vs_current = { holder: prev.name, holder_ms: prev.ms, candidate_ms: m.ms };
    if (back) {
      back.wired = true;
      back.restored_at = now;
      back.reason = 'restored: ' + holder.name + ' measured ' + m.ms + ' ms against this entry at ' + prev.ms + ' ms';
      back.holder = { name: back.name, repo_url: back.repo_url, file: back.file, commit: back.commit, sha256: back.sha256, ms: prev.ms, runs: prev.runs == null ? null : prev.runs, measured_at: prev.measured_at || null, check: cap.probe, passed: true };
    }
    log('SCOUT rolled_back ' + holder.name + ' ms=' + m.ms + ' :: previous ' + prev.name + ' ms=' + prev.ms + (back ? ' restored' : ' is not in the manifest, nothing to restore'));
    return back || null;
  }
  holder.holder = { name: holder.name, repo_url: holder.repo_url, file: holder.file, commit: holder.commit, sha256: holder.sha256, ms: m.ms, runs: m.runs, measured_at: now, check: cap.probe, passed: m.passed };
  log('SCOUT holder_confirmed ' + holder.name + ' ms=' + m.ms + ' :: ' + d.reason);
  return holder;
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
    await revalidate(manifest, cap, probes, log);
    let trials = 0;
    for (const [name, r] of repos) {
      const j = judgeRepo(r);
      if (!j.ok) { log('SCOUT refused ' + name + ' :: ' + j.reasons.join('; ')); continue; }
      if (trials >= Math.min(max, cap.maxTrials || max)) break;
      let tree;
      try { tree = (await gh('/repos/' + name + '/git/trees/' + r.default_branch + '?recursive=1')).tree; } catch (e) { log('SCOUT tree_failed ' + name); continue; }
      // A newer commit is a candidate like any other: it is measured, it does not win by being newer.
      let headSha = null;
      try { headSha = (await gh('/repos/' + name + '/commits/' + r.default_branch)).sha; } catch (e) { log('SCOUT head_unknown ' + name); }
      for (const f of pickFiles(tree, cap)) {
        if (trials >= Math.min(max, cap.maxTrials || max)) break;
        // A scheduled bot must not re-run what it already ran: a candidate that was tried stays tried, with its verdict.
        if (manifest.tools.some((t) => t.repo_url === r.html_url && t.file === f.path && t.probe && t.probe.ran && (!headSha || t.commit === headSha))) { log('SCOUT already_tried ' + name + '/' + f.path); continue; }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-'));
        let fetched;
        try { fetched = await fetchVendored(dir, { repo: name, file: f.path, dest: cap.dest }); } catch (e) { log('SCOUT fetch_failed ' + name + '/' + f.path + ' :: ' + e.message); continue; }
        if (!fetched.ok) { log('SCOUT skipped ' + name + '/' + f.path + ' :: ' + fetched.output); continue; }
        const src = fs.readFileSync(path.join(dir, cap.dest), 'utf8');
        if (!(cap.contentMustHave || []).every((s) => src.includes(s)) || !(cap.contentAnyOf || []).some((s) => src.includes(s))) { log('SCOUT skipped ' + name + '/' + f.path + ' :: does not look like the capability'); continue; }
        if (cap.stdlibOnly !== false) { const so = stdlibOnly(src); if (!so.ok) { log('SCOUT skipped ' + name + '/' + f.path + ' :: ' + so.reasons[0]); continue; } }
        trials++;
        const rec = fetched.record;
        const probe = measure(probes[cap.probe], dir);
        const holder = currentHolder(manifest, cap);
        const d = decideWiring({ passed: probe.passed, ms: probe.ms, holder });
        const entry = {
          name: r.name, repo_url: r.html_url, licence: rec.licence, capability: cap.id + ': ' + cap.need, capability_id: cap.id,
          file: f.path, commit: rec.commit, sha256: rec.sha256, stars: r.stargazers_count, pushed_at: r.pushed_at, size_kb: r.size,
          tried_at: now, check: cap.probe, probe, wired: d.wired, reason: d.reason,
          vs_current: holder && holder.holder && typeof holder.holder.ms === 'number'
            ? { holder: holder.name, holder_ms: holder.holder.ms, candidate_ms: probe.ms }
            : null,
        };
        if (d.wired) {
          entry.holder = { name: r.name, repo_url: r.html_url, file: f.path, commit: rec.commit, sha256: rec.sha256, ms: probe.ms, runs: probe.runs, measured_at: now, check: cap.probe, passed: probe.passed };
          if (holder) {
            entry.previous = { name: holder.name, repo_url: holder.repo_url, file: holder.file, commit: holder.commit, sha256: holder.sha256, ms: holder.holder.ms, runs: holder.holder.runs == null ? null : holder.holder.runs, measured_at: holder.holder.measured_at || null };
            holder.wired = false;
            holder.reason = 'superseded: ' + r.name + ' measured ' + probe.ms + ' ms against this entry at ' + holder.holder.ms + ' ms';
          }
        }
        upsert(manifest, entry);
        log('SCOUT tried ' + name + '/' + f.path + ' ' + rec.licence + ' passed=' + probe.passed + ' ms=' + probe.ms + ' wired=' + d.wired + ' reason=' + d.reason + ' :: ' + probe.note.slice(0, 140));
        if (entry.vs_current) log('SCOUT compare ' + r.name + ' ' + probe.ms + ' ms against current ' + entry.vs_current.holder + ' ' + entry.vs_current.holder_ms + ' ms :: ' + d.reason);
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
