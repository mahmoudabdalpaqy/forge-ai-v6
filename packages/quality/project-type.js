// P6 slice 3 (ADR-P6-03): project type is its OWN rule, not a detect.js field. Pure: a list of relative paths plus the text of
// the manifests -> a type with the evidence for it. `unknown` is a legal answer and yields an incomplete plan (Q12), never a pass.
// Several types in one tree are all reported (`types`); `type` is the single one, `multi` when more than one, `unknown` when none.
export const PROJECT_TYPES = Object.freeze(['web-app', 'node-library', 'python-project', 'go-module', 'c-cpp-build']);
const base = (p) => p.split('/').pop();
// Note (slice 3 review): a bundler or dev server in devDependencies (vite, webpack, parcel) is not by itself a web framework; a
// library that only builds with vite is typed web-app and then needs a build forever. Known heuristic, not fixed.
const WEB_DEPS = /^(react|react-dom|vue|svelte|@sveltejs\/kit|next|nuxt|vite|@angular\/core|solid-js|preact|astro|parcel|webpack)$/;
const C_SRC = /\.(?:c|cc|cpp|cxx|h|hpp)$/i;

/**
 * @param {{paths: string[], files: Record<string,string>}} input paths: every relative path in the tree (forward slashes);
 *   files: path -> text of the manifests that were read (package.json, pyproject.toml, ...).
 * @returns {{type: string, types: string[], evidence: {type: string, path: string, reason: string}[], notes: string[]}}
 */
export function detectProjectType(input) {
  const paths = [...(input && input.paths || [])].filter((p) => typeof p === 'string' && !/(^|\/)(node_modules|\.git|dist|build|\.forge)\//.test(p)).sort();
  const files = (input && input.files) || {};
  const evidence = []; const notes = [];
  const add = (type, path, reason) => evidence.push({ type, path, reason });
  for (const p of paths) {
    const b = base(p);
    if (b === 'package.json') {
      let pkg = null;
      try { pkg = JSON.parse(files[p] || ''); } catch { notes.push(`${p} is missing or not valid JSON: it is not used as evidence`); }
      if (pkg && typeof pkg === 'object') {
        const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
        const web = deps.find((d) => WEB_DEPS.test(d));
        const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
        const html = paths.includes(`${dir}index.html`) || paths.includes(`${dir}public/index.html`);
        if (web) add('web-app', p, `depends on ${web}`);
        else if (html) add('web-app', p, 'an index.html sits next to the package');
        else add('node-library', p, 'a package.json with no web framework dependency and no index.html (a library or a service: the plan does not tell them apart)');
      }
    } else if (b === 'go.mod') add('go-module', p, 'go.mod');
    else if (['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'].includes(b)) add('python-project', p, b);
    else if (b === 'CMakeLists.txt') add('c-cpp-build', p, 'CMakeLists.txt');
    else if (b === 'Makefile' && paths.some((q) => C_SRC.test(q))) add('c-cpp-build', p, 'Makefile next to C/C++ sources');
    else if (b === 'Makefile') notes.push(`${p}: a Makefile with no C/C++ source is not enough to call this a C/C++ project`);
  }
  const types = [...new Set(evidence.map((e) => e.type))];
  const type = types.length === 0 ? 'unknown' : types.length === 1 ? types[0] : 'multi';
  return { type, types, evidence, notes };
}
