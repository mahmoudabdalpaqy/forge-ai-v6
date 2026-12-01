// P6 slice 7 (ADR-P6-07): the V5 regression manifest and its gate.
// The manifest is committed data (packages/quality/data/v5-manifest.json); this module validates it against the
// real repo and never rewrites it. Pure over plain inputs, plus one loader that reads files.
// What the manifest claims, and what it does NOT: an entry says a named real test exercises a named V5 file (the test
// file must reference it and the marker must be an exact substring of a real test title), or it says the file is
// UNMAPPED with an owner and a reason. It does not claim V5_FEATURE_INVENTORY.md is complete, and a mapped entry
// proves the mapped behaviour ran, not that every behaviour of the file is covered.

export const MANIFEST_VERSION = 1;
export const MANIFEST_PATH = 'packages/quality/data/v5-manifest.json';

/** The V5 source roots the manifest covers (the same set scripts/state-write-scan.mjs scans). */
export const V5_ROOTS = ['app.js', 'app2.js', 'app3.js', 'app4.js', 'app5.js', 'app6.js', 'app7.js', 'app8.js', 'app9.js',
  'app10.js', 'app11.js', 'app12.js', 'app13.js', 'app14.js', 'app15.js', 'app16.js', 'visuals.js',
  'brain', 'core', 'editor', 'tools'];
/** Directories the repo loader and the runtime gate both skip. */
export const SKIP_DIRS = ['node_modules', '.git', 'dist', 'vendor', 'packages', 'fixtures'];

/** The compatibility-critical surface P6 must close with (ADR-P6-07 r2). Each id must be present and mapped. */
export const MINIMUM_MAPPED = [
  { id: 'facade', what: 'the V6 facade installed on the V5 namespace' },
  { id: 'state-write', what: 'the gated state write path' },
  { id: 'storage-keys', what: 'the twelve V5 state keys and their owners' },
  { id: 'app9-gate', what: "app9's test gate before write" },
  { id: 'app13-click', what: "app13's click-test automation" },
  { id: 'editor-save', what: 'the editor save path' },
];

const NAME_RE = /^[A-Za-z_$][\w$]*$/;
const TITLE_RE = /(?:^|\n)[ \t]*(?:test|it)\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;

/** Lines of a `scripts/script-files.txt`-shaped list, trimmed, blanks dropped. */
export function parseList(text) {
  return String(text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
}

/** Split one declaration list on top-level commas (quotes, parens, brackets and braces hold together). */
function splitDeclarators(src) {
  const out = [];
  let depth = 0, quote = '', cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === '\\') { cur += src[++i] ?? ''; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * Which file declares each global name. A global counts as declared by `const`/`let`/`var` (including multi-declarator
 * statements), `function`, `class`, or `window.<name> =`. Two files declaring the same name are both kept.
 * @param {{file: string, text: string}[]} sources
 * @returns {Map<string, string[]>}
 */
export function declarationOwners(sources) {
  /** @type {Map<string, string[]>} */
  const owners = new Map();
  const add = (name, file) => {
    if (!NAME_RE.test(name)) return;
    const list = owners.get(name) || [];
    if (!list.includes(file)) list.push(file);
    owners.set(name, list);
  };
  for (const { file, text } of sources) {
    const src = String(text ?? '');
    for (const m of src.matchAll(/(?:^|[\s;}])(?:const|let|var)\s+([^;\n]+)/g)) {
      for (const decl of splitDeclarators(m[1])) add(decl.split('=')[0].trim(), file);
    }
    for (const m of src.matchAll(/(?:^|[\s;}])(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) add(m[1], file);
    for (const m of src.matchAll(/(?:^|[\s;}])class\s+([A-Za-z_$][\w$]*)/g)) add(m[1], file);
    for (const m of src.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) add(m[1], file);
  }
  return owners;
}

/** Every test title a test source registers, in file order. A marker must be an exact substring of one of these. */
export function collectTestTitles(sources) {
  /** @type {{file: string, title: string}[]} */
  const out = [];
  for (const { file, text } of sources) {
    const src = String(text ?? '');
    for (const m of src.matchAll(TITLE_RE)) out.push({ file, title: m[2] });
  }
  return out;
}

const problem = (code, detail) => ({ code, detail });

/**
 * @param {{manifest: any, scripts: string[], globals: string[], titles: {file: string, title: string}[], testSources: {file: string, text: string}[], declarations: Map<string, string[]>, files: Set<string>}} input
 */
export function validate(input) {
  const problems = [];
  const m = input.manifest;
  if (!m || typeof m !== 'object') return { problems: [problem('MANIFEST_MISSING', 'no manifest object')], stats: emptyStats() };
  if (m.version !== MANIFEST_VERSION) problems.push(problem('MANIFEST_VERSION', `manifest version ${JSON.stringify(m.version)} is not ${MANIFEST_VERSION}`));
  if (!Array.isArray(m.scripts) || !Array.isArray(m.globals) || !Array.isArray(m.minimum)) {
    return { problems: [problem('MANIFEST_SHAPE', 'manifest needs scripts[], globals[] and minimum[]')], stats: emptyStats() };
  }
  const titleList = input.titles.map((t) => t.title);
  const hasTitle = (marker) => typeof marker === 'string' && marker.length > 0 && titleList.some((t) => t.includes(marker));
  const titlesByFile = new Map();
  for (const t of input.titles) {
    const list = titlesByFile.get(t.file) || [];
    list.push(t.title);
    titlesByFile.set(t.file, list);
  }
  const testSource = new Map(input.testSources.map((s) => [s.file, s.text]));

  // scripts: complete, no stale, no duplicates, mapped entries carry resolvable evidence, unmapped carry a reason
  const scriptEntries = new Map();
  for (const e of m.scripts) {
    if (!e || typeof e.script !== 'string') { problems.push(problem('SCRIPT_ENTRY_SHAPE', JSON.stringify(e))); continue; }
    if (scriptEntries.has(e.script)) problems.push(problem('SCRIPT_DUPLICATE', e.script));
    scriptEntries.set(e.script, e);
  }
  for (const s of input.scripts) if (!scriptEntries.has(s)) problems.push(problem('SCRIPT_MISSING_ENTRY', s));
  for (const s of scriptEntries.keys()) if (!input.scripts.includes(s)) problems.push(problem('SCRIPT_STALE_ENTRY', s));

  let mapped = 0, unmapped = 0;
  for (const [script, e] of scriptEntries) {
    if (e.unmapped) {
      unmapped++;
      if (!e.unmapped.owner || !e.unmapped.reason) problems.push(problem('UNMAPPED_NO_REASON', `${script}: unmapped needs an owner and a reason`));
      if (e.test) problems.push(problem('UNMAPPED_WITH_TEST', `${script}: an unmapped entry must not claim a test marker`));
      continue;
    }
    mapped++;
    if (!e.owner || !e.test || !e.file) { problems.push(problem('MAPPED_INCOMPLETE', `${script}: a mapped entry needs owner, file and test`)); continue; }
    if (!input.files.has(e.owner)) problems.push(problem('OWNER_MISSING', `${script}: owner ${e.owner} is not a file in the repo`));
    if (!input.files.has(e.file)) { problems.push(problem('TEST_FILE_MISSING', `${script}: ${e.file} is not a file in the repo`)); continue; }
    const src = testSource.get(e.file);
    if (src === undefined) problems.push(problem('TEST_FILE_NOT_A_TEST', `${script}: ${e.file} is not a test file npm test runs`));
    else if (!src.includes(script) && !src.includes(script.replace(/\.js$/, ''))) problems.push(problem('TEST_FILE_NO_REFERENCE', `${script}: ${e.file} never names ${script}`));
    if (!hasTitle(e.test)) problems.push(problem('MARKER_UNRESOLVED', `${script}: no test title contains "${e.test}"`));
    else if (!(titlesByFile.get(e.file) || []).some((t) => t.includes(e.test))) problems.push(problem('MARKER_NOT_IN_FILE', `${script}: "${e.test}" is not a title in ${e.file}`));
  }

  // globals: complete, no stale, mapped owners actually declare the name, unmapped carry a reason
  const globalEntries = new Map();
  for (const e of m.globals) {
    if (!e || typeof e.global !== 'string') { problems.push(problem('GLOBAL_ENTRY_SHAPE', JSON.stringify(e))); continue; }
    if (globalEntries.has(e.global)) problems.push(problem('GLOBAL_DUPLICATE', e.global));
    globalEntries.set(e.global, e);
  }
  for (const g of input.globals) if (!globalEntries.has(g)) problems.push(problem('GLOBAL_MISSING_ENTRY', g));
  for (const g of globalEntries.keys()) if (!input.globals.includes(g)) problems.push(problem('GLOBAL_STALE_ENTRY', g));

  let globalsMapped = 0, globalsUnmapped = 0;
  for (const [name, e] of globalEntries) {
    if (e.unmapped) {
      globalsUnmapped++;
      if (!e.unmapped.owner || !e.unmapped.reason) problems.push(problem('GLOBAL_UNMAPPED_NO_REASON', `${name}: unmapped needs an owner and a reason`));
      continue;
    }
    globalsMapped++;
    if (!e.owner) { problems.push(problem('GLOBAL_OWNER_MISSING', `${name}: mapped globals need an owner`)); continue; }
    const declarers = input.declarations.get(name) || [];
    if (!declarers.includes(e.owner)) problems.push(problem('GLOBAL_OWNER_NOT_DECLARED', `${name}: ${e.owner} does not declare it (declared by: ${declarers.join(', ') || 'nothing'})`));
  }

  // baseline: the unmapped count is capped and the cap may only shrink
  const base = m.baseline || {};
  if (!Number.isInteger(base.unmappedScripts) || !Number.isInteger(base.unmappedGlobals)) {
    problems.push(problem('BASELINE_SHAPE', 'baseline needs integer unmappedScripts and unmappedGlobals'));
  } else {
    if (unmapped > base.unmappedScripts) problems.push(problem('BASELINE_EXCEEDED', `unmapped scripts ${unmapped} > baseline ${base.unmappedScripts}`));
    if (unmapped < base.unmappedScripts) problems.push(problem('BASELINE_STALE', `unmapped scripts ${unmapped} < baseline ${base.unmappedScripts}: lower the baseline`));
    if (globalsUnmapped > base.unmappedGlobals) problems.push(problem('BASELINE_EXCEEDED', `unmapped globals ${globalsUnmapped} > baseline ${base.unmappedGlobals}`));
    if (globalsUnmapped < base.unmappedGlobals) problems.push(problem('BASELINE_STALE', `unmapped globals ${globalsUnmapped} < baseline ${base.unmappedGlobals}: lower the baseline`));
  }

  // minimum mapped set: present, mapped, and its marker real
  const minimum = new Map(m.minimum.map((e) => [e && e.id, e]));
  for (const need of MINIMUM_MAPPED) {
    const e = minimum.get(need.id);
    if (!e) { problems.push(problem('MINIMUM_SET_MISSING', need.id)); continue; }
    if (e.unmapped || !e.test) { problems.push(problem('MINIMUM_SET_UNMAPPED', need.id)); continue; }
    if (!hasTitle(e.test)) problems.push(problem('MINIMUM_SET_MARKER', `${need.id}: no test title contains "${e.test}"`));
    if (e.owner && !input.files.has(e.owner)) problems.push(problem('OWNER_MISSING', `${need.id}: owner ${e.owner} is not a file in the repo`));
  }
  for (const id of minimum.keys()) if (!MINIMUM_MAPPED.some((n) => n.id === id)) problems.push(problem('MINIMUM_SET_STALE', String(id)));

  const stats = { scripts: input.scripts.length, mapped, unmapped, globals: input.globals.length, globalsMapped, globalsUnmapped, minimum: MINIMUM_MAPPED.length };
  return { problems, stats };
}

function emptyStats() {
  return { scripts: 0, mapped: 0, unmapped: 0, globals: 0, globalsMapped: 0, globalsUnmapped: 0, minimum: MINIMUM_MAPPED.length };
}

/**
 * The built-runtime half: a V5 script or a mapped global missing from a built runtime fails.
 * @param {{manifest: any, present: Set<string>, sources: {file: string, text: string}[]}} input
 */
export function checkRuntime(input) {
  const problems = [];
  const m = input.manifest || {};
  const declarations = declarationOwners(input.sources);
  for (const e of Array.isArray(m.scripts) ? m.scripts : []) {
    if (!e || typeof e.script !== 'string') continue;
    if (!input.present.has(e.script)) problems.push(problem('RUNTIME_MISSING_SCRIPT', e.script));
  }
  for (const e of Array.isArray(m.globals) ? m.globals : []) {
    if (!e || typeof e.global !== 'string' || e.unmapped) continue;
    if (!declarations.has(e.global)) problems.push(problem('RUNTIME_MISSING_GLOBAL', e.global));
  }
  return { problems };
}

/** A human line per problem, for the gate output. */
export function describe(problems) {
  return problems.map((p) => `${p.code}: ${p.detail}`);
}
