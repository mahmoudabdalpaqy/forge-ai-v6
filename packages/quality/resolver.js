// P6 slice 2 (ADR-P6-02): P6's own command resolver. detect.js is NOT edited and not used: it keeps ONE command per name
// (last writer wins, so file order decides) and stores `source` as a path-qualified string. Here every candidate per
// name is kept, `kind` (declared | convention) and `evidencePath` are separate fields, declared beats convention
// regardless of file order, and ties are surfaced for the plan to ASK about, never guessed. Pure: path -> text in.
const NAMES = Object.freeze({ test: 'test', build: 'build', lint: 'lint', typecheck: 'typecheck' });
const base = (p) => p.split('/').pop();
const dir = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const CHAIN = /(?:&&|\|\||[;|<>`$]|\n)/;

/** Which parser reads a package.json script, from its text. Unknown or composite scripts are `unrecognised`, never guessed. */
export function classifyScript(name, text) {
  const t = String(text).trim();
  if (name === 'build') return { adapter: 'exit-only', pin: [] }; // a build is judged by exit code whatever it runs
  if (CHAIN.test(t)) return { adapter: 'unrecognised', pin: [], why: 'composite script (&&, ;, |, redirects): the underlying runner cannot be attributed' };
  if (name === 'test' && /^node\s+(?:--[\w=-]+\s+)*--test(?:\s|$)/.test(t)) {
    if (/--test-reporter(?!=tap\b)/.test(t) || /--test-reporter\s+(?!tap\b)/.test(t)) return { adapter: 'unrecognised', pin: [], why: 'node --test with a reporter other than tap' };
    return { adapter: 'node-tap', pin: /--test-reporter[= ]tap\b/.test(t) ? [] : ['--test-reporter=tap'] };
  }
  if (name === 'typecheck' && /^tsc(?:\s|$)/.test(t)) return { adapter: 'tsc', pin: [] };
  if (name === 'lint' && /^eslint(?:\s|$)/.test(t)) {
    if (/(?:--format|-f)\b/.test(t)) return /(?:--format|-f)[= ]json\b/.test(t) ? { adapter: 'eslint-json', pin: [] } : { adapter: 'unrecognised', pin: [], why: 'eslint with a non-json formatter' };
    return { adapter: 'eslint-json', pin: ['--format', 'json'] };
  }
  return { adapter: 'unrecognised', pin: [], why: 'no parser for this script text' };
}

/**
 * @param {Record<string,string>} files path -> text
 * @returns {{candidates: Record<string, any[]>, winners: Record<string, any|null>, ties: Record<string, any[]>, ask: string[]}}
 */
export function resolveCommands(files) {
  /** @type {Record<string, any[]>} */
  const candidates = {};
  const add = (name, c) => { (candidates[name] = candidates[name] || []).push({ name, ...c, relCwd: dir(c.manifestPath) }); };
  for (const filePath of Object.keys(files || {}).sort()) {
    const text = files[filePath];
    const b = base(filePath);
    if (b === 'package.json') {
      let pkg;
      try { pkg = JSON.parse(text); } catch { continue; }
      for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
        if (!NAMES[name]) continue;
        const cls = classifyScript(name, cmd);
        add(name, { kind: 'declared', evidencePath: `${filePath}:scripts.${name}`, manifestPath: filePath, commandText: String(cmd), argv: ['npm', 'run', name, ...(cls.pin.length ? ['--', ...cls.pin] : [])], adapter: cls.adapter, why: cls.why });
      }
    }
    const conv = (name, argv, adapter) => add(name, { kind: 'convention', evidencePath: `${filePath}:convention`, manifestPath: filePath, commandText: argv.join(' '), argv, adapter });
    if (b === 'tsconfig.json') conv('typecheck', ['npx', '--no-install', 'tsc', '--noEmit', '-p', '.'], 'tsc');
    if (b === 'go.mod') conv('test', ['go', 'test', '-json', './...'], 'go-json');
    if (b === 'Makefile') conv('build', ['make'], 'exit-only');
    if (b === 'CMakeLists.txt') conv('build', ['cmake', '--build', 'build'], 'exit-only');
    if (b === 'Cargo.toml') conv('test', ['cargo', 'test'], 'unverified-cargo');
    if (b === 'pom.xml') conv('build', ['mvn', '-q', 'package'], 'exit-only');
    if (b.endsWith('.csproj') || b.endsWith('.sln')) { conv('build', ['dotnet', 'build'], 'exit-only'); conv('test', ['dotnet', 'test'], 'unverified-dotnet'); }
    if (['requirements.txt', 'pyproject.toml', 'setup.py', 'Pipfile'].includes(b)) {
      if (/(^|[^a-z])pytest([^a-z]|$)/i.test(text)) conv('test', ['pytest'], 'unverified-pytest');
      else conv('test', ['python3', '-m', 'unittest', 'discover', '-v'], 'py-unittest');
    }
  }
  const winners = {}; const ties = {}; const ask = [];
  for (const [name, list] of Object.entries(candidates)) {
    const declared = list.filter((c) => c.kind === 'declared');
    const pool = declared.length ? declared : list;
    if (pool.length === 1) winners[name] = pool[0];
    else { winners[name] = null; ties[name] = pool; ask.push(name); }
  }
  return { candidates, winners, ties, ask };
}

const joinPath = (root, rel) => (rel ? `${root.replace(/[\\/]+$/, '')}/${rel}` : root);

/**
 * Turn a resolved candidate into a CheckSpec bound to the run tree. `root` is the materialised tree (never '/').
 * @returns {object} a CheckSpec (call validateCheckSpec on it)
 */
export function buildCheckSpec(candidate, /** @type {{root: string, declaredArtifacts?: string[]}} */ opts) {
  const { root, declaredArtifacts } = opts;
  const spec = {
    id: candidate.relCwd ? `${candidate.name}:${candidate.relCwd}` : candidate.name,
    kind: candidate.name,
    command: candidate.argv,
    commandText: candidate.commandText,
    source: candidate.kind,
    evidencePath: candidate.evidencePath,
    manifestPath: candidate.manifestPath,
    root,
    cwd: joinPath(root, candidate.relCwd),
    adapter: candidate.adapter,
  };
  if (declaredArtifacts && declaredArtifacts.length) spec.declaredArtifacts = declaredArtifacts;
  return spec;
}
