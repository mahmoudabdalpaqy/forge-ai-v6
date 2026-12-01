// P6 slice 5 (ADR-P6-05): offline dependency hygiene. Pure: manifests in, findings out. No network, no `npm audit`. It checks that
// a lockfile exists and agrees with the manifest, and flags unpinned git/http/tarball dependencies and wildcard versions. With a
// user-supplied local advisory list it matches exact installed versions; WITHOUT one it says "no advisory database available" and
// makes NO vulnerability claim. Covers package.json (+ package-lock.json) and requirements.txt. Nothing is called secure.
const GIT_OR_URL = /^(?:git\+|git:|github:|gitlab:|bitbucket:|https?:|ssh:|file:|link:)|^[\w.-]+\/[\w.-]+(?:#.*)?$/i;
// An alternative (split on "||") is open when it is a wildcard word, an x-range (1.x, 1.*, x.y) or a lower bound with no upper bound.
// ">=1.0.0 <2.0.0" has an upper bound and is a normal range; "^" and "~" ranges are bounded too.
const WILD_WORD = /^(?:\*|x|latest|next|)$/i;
const X_RANGE = /^v?\d+(?:\.\d+)?\.[x*](?:\.[x*])?$|^[x*]\./i;
const isOpenRange = (v) => String(v).split('||').some((alt) => { const a = alt.trim(); return WILD_WORD.test(a) || X_RANGE.test(a) || (/^[>]=?\s*\d/.test(a) && !/[<^~]/.test(a)); });
const ALIAS_OR_WORKSPACE = /^(?:npm:|workspace:|catalog:|patch:)/i;
// Messages carry the dependency NAME and a source KIND only, never the spec text: a spec can hold a token (review B3).
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export const ADVISORY_NONE = 'no advisory database available: no vulnerability claim is made';

/**
 * @param {{files: Record<string,string>, skipped?: {path: string, reason: string}[], advisories?: {name: string, version: string, id: string}[]}} input
 * @returns {{manifests: {path: string, ok: boolean}[], findings: {kind: string, severity: 'fail'|'warn'|'info', path: string, message: string}[]}}
 */
export function checkDependencies(input) {
  const files = input.files || {};
  const manifests = []; const findings = [];
  let compared = 0; let lockNotChecked = 0;
  const add = (severity, kind, path, message) => findings.push({ severity, kind, path, message });
  const advisories = Array.isArray(input.advisories) ? input.advisories : null;
  for (const path of Object.keys(files).sort()) {
    if (/(^|\/)node_modules\//.test(path)) continue;
    const base = path.split('/').pop();
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    if (base === 'package.json') {
      let pkg;
      try { pkg = JSON.parse(files[path]); } catch { add('fail', 'manifest-unreadable', path, 'package.json is not valid JSON: it was not examined'); manifests.push({ path, ok: false }); continue; }
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) { add('fail', 'manifest-unreadable', path, 'package.json is not an object: it was not examined'); manifests.push({ path, ok: false }); continue; }
      let bad = 0;
      const declared = {};
      for (const sec of SECTIONS) {
        const d = pkg[sec];
        if (!d || typeof d !== 'object') continue;
        for (const [name, spec] of Object.entries(d)) {
          declared[name] = String(spec);
          const v = String(spec).trim();
          if (ALIAS_OR_WORKSPACE.test(v)) { add('fail', 'unpinned-source', path, `${sec}.${name} is an alias, workspace or patch protocol spec, not a plain registry version`); bad++; }
          else if (GIT_OR_URL.test(v) && !/^\d/.test(v)) { add('fail', 'unpinned-source', path, `${sec}.${name} comes from a git, http, file or repository shorthand source, not a registry version`); bad++; }
          else if (isOpenRange(v)) { add('fail', 'wildcard-version', path, `${sec}.${name} accepts any or an open-ended range of versions`); bad++; }
        }
      }
      const lockPath = `${dir}package-lock.json`;
      const lockText = files[lockPath];
      if (Object.keys(declared).length || lockText !== undefined) {
        if (lockText === undefined) { add('fail', 'lockfile-missing', path, `no package-lock.json next to ${path}: installs are not reproducible`); bad++; }
        else {
          let lock = null;
          try { lock = JSON.parse(lockText); } catch { add('fail', 'lockfile-unreadable', lockPath, 'package-lock.json is not valid JSON'); bad++; }
          if (lock) {
            const root = lock.packages && lock.packages[''];
            if (!root) { add('fail', 'lockfile-not-checkable', lockPath, 'no packages[""] entry (lockfile v1 or hand-made): consistency with the manifest could not be checked, so it cannot support a pass'); bad++; lockNotChecked++; }
            else {
              const lockDeps = { ...(root.dependencies || {}), ...(root.devDependencies || {}), ...(root.optionalDependencies || {}), ...(root.peerDependencies || {}) };
              for (const [name, spec] of Object.entries(declared)) {
                if (!(name in lockDeps)) { add('fail', 'lockfile-inconsistent', lockPath, `${name} is in ${path} but not in the lockfile root`); bad++; }
                else if (String(lockDeps[name]) !== spec) { add('fail', 'lockfile-inconsistent', lockPath, `${name}: the manifest spec and the lockfile root spec differ (values not printed)`); bad++; }
                else if (!lock.packages[`node_modules/${name}`] && !(pkg.peerDependencies || {})[name]) { add('fail', 'lockfile-inconsistent', lockPath, `${name} has no resolved entry in the lockfile`); bad++; }
              }
              for (const name of Object.keys(lockDeps)) if (!(name in declared)) { add('fail', 'lockfile-inconsistent', lockPath, `${name} is in the lockfile root but not in ${path}`); bad++; }
            }
            if (advisories && lock.packages && root) {
              compared++;
              for (const a of advisories) { const e = lock.packages[`node_modules/${a.name}`]; if (e && e.version === a.version) { add('fail', 'advisory-match', lockPath, `${a.name}@${a.version} matches advisory ${a.id} in the supplied local list`); bad++; } }
            }
          }
        }
      }
      manifests.push({ path, ok: bad === 0 });
    } else if (base === 'requirements.txt') {
      let bad = 0;
      for (const [i, raw] of files[path].split(/\r?\n/).entries()) {
        const line = raw.replace(/\s+#.*$/, '').trim();
        if (!line || line.startsWith('#') || line.startsWith('-')) continue;
        if (/^(?:git\+|https?:|ssh:|file:)/i.test(line)) { add('fail', 'unpinned-source', path, `line ${i + 1}: a git, http or file requirement`); bad++; }
        else if (!/==\s*[\w.]+/.test(line)) { add('fail', 'unpinned-requirement', path, `requirement on line ${i + 1} is not pinned with == (text not printed)`); bad++; }
      }
      manifests.push({ path, ok: bad === 0 });
    }
  }
  for (const s of input.skipped || []) if (/(?:^|\/)(?:package(?:-lock)?\.json|requirements\.txt)$/.test(String(s.path))) add('fail', 'not-examined', String(s.path), `not examined: ${s.reason}`);
  add('info', advisories ? 'advisory-list' : 'advisory-none', '', advisories ? (compared ? `matched exact installed versions in ${compared} lockfile(s) against ${advisories.length} supplied local advisory entr${advisories.length === 1 ? 'y' : 'ies'}; versions not listed there are not claimed safe` : `${advisories.length} advisory entr${advisories.length === 1 ? 'y was' : 'ies were'} supplied but NO lockfile could be compared: no claim is made`) : ADVISORY_NONE);
  void lockNotChecked;
  return { manifests, findings };
}

/** CheckResult of kind dependency. Unit: manifest examined; a manifest with a failing finding counts as failed. */
export function dependencyResult(id, r) {
  const unexamined = r.findings.filter((f) => f.kind === 'not-examined').length;
  const failed = r.manifests.filter((m) => !m.ok).length + unexamined;
  const counts = { total: r.manifests.length + unexamined, passed: r.manifests.length - r.manifests.filter((m) => !m.ok).length, failed, skipped: 0, todo: 0, unit: 'manifest examined' };
  const findings = r.findings.map((f) => ({ kind: f.kind, message: `${f.path ? f.path + ': ' : ''}${f.message}` }));
  const base = { id, kind: 'dependency', adapter: 'exit-only', source: 'declared', findings, counts };
  if (r.manifests.length === 0 && unexamined === 0) return { ...base, state: 'inconclusive', exitCode: 0, reason: 'no supported manifest (package.json, requirements.txt) was examined (Q1); other ecosystems are not covered' };
  if (failed) return { ...base, state: 'fail', exitCode: 1, reason: `${failed} of ${counts.total} manifest(s) have a hygiene failure or could not be examined` };
  return { ...base, state: 'pass', exitCode: 0, reason: `${r.manifests.length} manifest(s) pass offline hygiene checks; ${r.findings.some((f) => f.kind === 'advisory-none') ? ADVISORY_NONE : 'advisories checked only against the supplied local list'}` };
}
