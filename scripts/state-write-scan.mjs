// Static scanner for direct `Forge.state` writes in V5 sources.
// It is a CONVENTION CHECK, not a proof: it sees the shapes below (property
// writes, setter calls, whole-namespace aliasing, bracket access) and cannot see
// a dynamic access built from strings at runtime.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOTS = ['app.js', 'app2.js', 'app3.js', 'app4.js', 'app5.js', 'app6.js', 'app7.js', 'app8.js', 'app9.js',
  'app10.js', 'app11.js', 'app12.js', 'app13.js', 'app14.js', 'app15.js', 'app16.js',
  'brain', 'core', 'editor', 'tools'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'vendor', 'packages', 'tests']);
// reference + optional member + optional call/assign operator
const REF = /Forge(?:\.state|\[\s*['"]state['"]\s*\])(?:\s*\.\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*))?\s*(\((?!\s*=)|=(?!=))?/g;

function walk(target, out = []) {
  const st = statSync(target);
  if (st.isFile()) { if (target.endsWith('.js')) out.push(target.split(path.sep).join('/')); return out; }
  for (const entry of readdirSync(target)) if (!SKIP_DIRS.has(entry)) walk(path.join(target, entry), out);
  return out;
}

export function scan() {
  const entries = [];
  for (const file of ROOTS.flatMap((r) => walk(r))) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(REF)) {
      const member = m[1] || '';
      const op = m[2] || '';
      const line = src.slice(0, m.index).split('\n').length;
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 12).trimStart();
      let kind = 'read';
      // A bare `Forge.state` is a read when used as a guard/argument
      // (`Forge.state && ...`, `f(Forge.state)`), and an ALIAS when the whole
      // namespace is bound or assigned - which is how a write could hide.
      if (!member) kind = /^(?:&&|\|\||\?|\)|,)/.test(after) ? 'read' : 'alias';
      else if (op === '=') kind = 'property-write';
      else if (op === '(' && /^(?:set[A-Z]\w*|replaceFiles)$/.test(member)) kind = 'setter';
      else if (op === '(') kind = 'read-call';
      if (kind === 'read' || kind === 'read-call') continue;
      entries.push({ file, line, kind, target: member || 'Forge.state' });
    }
  }
  return entries;
}

if (process.argv[1] && process.argv[1].endsWith('state-write-scan.mjs')) {
  const entries = scan();
  const counts = new Map();
  for (const e of entries) counts.set(`${e.file}|${e.kind}|${e.target}`, (counts.get(`${e.file}|${e.kind}|${e.target}`) || 0) + 1);
  for (const [key, count] of [...counts.entries()].sort()) console.log(`${key}|${count}`);
  console.error(`total write-shaped references: ${entries.length}`);
}
