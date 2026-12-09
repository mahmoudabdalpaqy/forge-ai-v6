// Detecting that the agent is stuck, and turning the actual error into searches. Pure.
const DEPENDENCY = /ModuleNotFoundError|No module named|Cannot find module|npm ERR|pip(3)? install.*(error|could not)|Could not find a version|command not found/i;

// A short key for a failure that ignores paths, numbers, hex and timing, so "the same failure twice" survives a changed line number.
export function failureDigest(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/0x[0-9a-f]+/g, 'H')
    .replace(/[a-z]:\\[^\s]+|\/[^\s:]+/g, 'P')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

// steps: [{ ok, observation, tool }], newest last. Returns { stuck, reason } for the newest step.
export function detectStuck(steps) {
  const last = steps[steps.length - 1];
  if (!last) return { stuck: false, reason: null };
  const obs = String(last.observation || '').trim();
  if (last.ok === false && last.toolError) return { stuck: true, reason: 'a tool errored: ' + obs.slice(0, 120) };
  if (!obs) return { stuck: true, reason: 'the step produced nothing' };
  if (DEPENDENCY.test(obs)) return { stuck: true, reason: 'a dependency is missing or will not install' };
  if (last.ok === false) {
    const d = failureDigest(obs);
    const prev = steps.slice(0, -1).reverse().find((s) => s.ok === false && s.tool === last.tool);
    if (prev && failureDigest(prev.observation) === d) return { stuck: true, reason: 'the same failure came back twice' };
  }
  return { stuck: false, reason: null };
}

// The last line that looks like an error, cleaned of machine-specific parts.
export function errorLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = [...lines].reverse().find((l) => /error|exception|failed|refused|not found|cannot|unable|VPN_CAUSE/i.test(l)) || lines[lines.length - 1] || '';
  return hit.replace(/[A-Za-z]:\\[^\s)]+|\/[^\s):]+/g, '').replace(/\s+/g, ' ').slice(0, 140).trim();
}

// Searches built from the real error text, in the order worth trying.
export function searchPlan(text, context = '') {
  const e = errorLine(text);
  if (!e) return [];
  const plan = [
    { source: 'github-issues', query: '"' + e.slice(0, 90) + '" ' + context },
    { source: 'stackoverflow', query: e + ' ' + context },
    { source: 'github-issues', query: e.split(':').slice(-1)[0].trim().slice(0, 90) + ' ' + context },
  ];
  return plan.map((p) => ({ ...p, query: p.query.replace(/\s+/g, ' ').trim() })).filter((p, i, a) => p.query.length > 6 && a.findIndex((x) => x.source === p.source && x.query === p.query) === i);
}

// A failure the agent caused itself is not a bug in someone else's project. When the error is an import of a file the agent
// just fetched, searching the error text finds nothing useful (it did exactly that on the runner: "No module named 'vendor'"
// returned unrelated issues). The useful search is the tool it tried to use and how that tool is meant to be run.
export function selfInflicted(observation, steps) {
  const text = String(observation || '');
  const m = text.match(/No module named '([^']+)'/);
  if (!m) return null;
  const fetch = [...steps].reverse().find((s) => s.tool === 'github_fetch' && /^vendored /.test(String(s.observation || '')));
  if (!fetch) return null;
  const repo = (String(fetch.observation).match(/^vendored (\S+)\/[^\/\s]+ \(/) || [])[1] || '';
  const file = (String(fetch.observation).match(/to (\S+)/) || [])[1] || '';
  return {
    module: m[1],
    repo,
    file,
    plan: [
      { source: 'github-issues', query: repo + ' how to run the file as a script' },
      { source: 'github-issues', query: repo + ' ' + file.split('/').pop() + ' usage import' },
    ].filter((q) => q.query.trim().length > 6),
  };
}
