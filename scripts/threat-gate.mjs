// The living-document gate for threat / false-success rows (P5 ADR-P5-05, extended by P6 ADR-P6-01 and P7 ADR-P7-01).
// ONE module: the P5 threat model, the P6 quality model and the P7 model runtime rows all go through it.
//
// A row is UNDEFENDED only when its id is in the explicit cannot-defend set below (one reason per row, in code) AND its
// doc row carries the `CANNOT DEFEND` marker. The free-text downgrade that used to count ("doc line", "No code defence")
// no longer does anything. Checked both ways: an id in the set with no doc row, a doc row marked CANNOT DEFEND whose id is
// not in the set, an undefended row that also cites a Test, and a defended row with no valid Test: marker all fail.
import fs from 'node:fs';
import path from 'node:path';

/** @type {Record<string, Record<string, string>>} */
export const CANNOT_DEFEND = {
  P5: {
    T1: 'page code can call Forge.broker.grant/enable/disable and helperTrust.liftStop in the same JS context; no in-page check can tell it from the user',
    T8: 'the initiator ("autonomous" vs "user-initiated") is asserted by the caller; page code can forge it, so it is treated as untrusted input, not defended',
  },
  P6: {
    Q9: 'page code, or hostile project code running in the page, can write a passing result, edit a saved pack or make the gate return pass; the pack hash is computed by the same code (same actor as P5 T1)',
  },
  P7: {
    M7: 'a loopback daemon can itself proxy to a cloud provider; the runtime cannot see behind loopback, and any other page in the same browser can reach the same daemon - the user trusts the daemon, P7 neither causes nor prevents it',
    M10: 'V5 cloud code stays reachable on the V5 path: a statement about code P7 may not touch without the user\'s explicit approval (the P6 Q9 pattern), so it is a stated carry, not a planned defence',
  },
};

/**
 * Rows whose defence is designed but lands in a later slice. Explicit, one place, one slice each. A planned row cites no
 * test; the phase close must find this set EMPTY (slice 7 adds that assertion), so "planned" cannot become a permanent excuse.
 * @type {Record<string, Record<string, number>>}
 */
export const PLANNED = {
  P5: {},
  P6: {},
  P7: { M1: 5, M2: 2, M3: 2, M4: 3, M5: 4, M6: 3, M8: 5, M9: 5 },
};

export function extractTestTitles(source) {
  const titles = [];
  const re = /\btest\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  let m;
  while ((m = re.exec(source))) titles.push(m[2].replace(/\\(['"`\\])/g, '$1'));
  return titles;
}

/** Titles of every *.test.js under `<root>/tests`, recursive (the same set `npm test` runs). */
export function collectAllTitles(root) {
  const titles = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
      else if (e.name.endsWith('.test.js')) titles.push(...extractTestTitles(fs.readFileSync(p, 'utf8')));
    }
  };
  walk(path.join(root, 'tests'));
  return titles;
}

/**
 * @param {string} doc the document text
 * @param {string[]} titles real test titles
 * @param {{idPattern: RegExp, minRows: number, cannotDefend: Record<string,string>, planned?: Record<string, number>, requiredIds?: string[], exact?: boolean}} cfg idPattern has the g flag, one capture group = id
 */
export function checkRows(doc, titles, cfg) {
  const problems = [];
  const idRe = cfg.idPattern.source.replace(/^\^/, '');
  const rowRe = new RegExp(`^- (${idRe}) (.+?)(?=\\n- ${idRe} |\\n\\n## |\\n$)`, 'gms');
  const rows = [...doc.matchAll(rowRe)].map((m) => [m[1], m[2].replace(/\s+/g, ' ')]);
  if (rows.length < cfg.minRows) problems.push(`expected at least ${cfg.minRows} rows, found ${rows.length}`);
  const ids = new Set(rows.map(([id]) => id));
  if (ids.size !== rows.length) {
    const seen = new Set();
    for (const [id] of rows) { if (seen.has(id)) problems.push(`${id}: duplicate row id (a row can disappear behind a duplicate)`); seen.add(id); }
  }
  for (const id of cfg.requiredIds || []) if (!ids.has(id)) problems.push(`${id}: required row is missing`);
  if (cfg.exact) for (const id of ids) if (!(cfg.requiredIds || []).includes(id)) problems.push(`${id}: not in the exact required id set`);
  for (const id of Object.keys(cfg.planned || {})) {
    if (!ids.has(id)) problems.push(`${id}: in the planned set but the document has no row for it`);
    if (Object.prototype.hasOwnProperty.call(cfg.cannotDefend, id)) problems.push(`${id}: cannot be both planned and cannot-defend`);
  }
  for (const id of Object.keys(cfg.cannotDefend)) {
    if (!ids.has(id)) problems.push(`${id}: in the cannot-defend set but the document has no row for it`);
    if (!cfg.cannotDefend[id] || cfg.cannotDefend[id].length < 20) problems.push(`${id}: the cannot-defend set needs a real reason`);
  }
  for (const [id, body] of rows) {
    const markers = [...body.matchAll(/Tests?: "([^"]{12,})"/g)].map((m) => m[1]);
    const planned = Object.prototype.hasOwnProperty.call(cfg.planned || {}, id);
    const pm = /PLANNED slice (\d+)/.exec(body);
    if (pm && !planned) problems.push(`${id}: row says PLANNED but the id is not in the explicit planned set`);
    if (planned && !pm) problems.push(`${id}: in the planned set but the row does not say PLANNED slice N`);
    if (planned && pm && Number(pm[1]) !== cfg.planned[id]) problems.push(`${id}: row says PLANNED slice ${pm[1]} but the set says slice ${cfg.planned[id]}`);
    if (planned && (markers.length > 0 || /CANNOT DEFEND/.test(body))) problems.push(`${id}: a planned row cites no Test and is not cannot-defend`);
    if (planned) continue;
    const inSet = Object.prototype.hasOwnProperty.call(cfg.cannotDefend, id);
    const claimsUndefended = /CANNOT DEFEND/.test(body);
    if (claimsUndefended && !inSet) problems.push(`${id}: row says CANNOT DEFEND but the id is not in the explicit cannot-defend set`);
    if (inSet && !claimsUndefended) problems.push(`${id}: in the cannot-defend set but the row does not say CANNOT DEFEND`);
    if (inSet && markers.length > 0) problems.push(`${id}: row is in the cannot-defend set and also cites a Test: pick one`);
    if (!inSet && markers.length === 0) problems.push(`${id}: no Test: "..." marker and not in the cannot-defend set`);
    for (const t of markers) {
      if (!titles.some((title) => title.includes(t))) problems.push(`${id}: Test: "${t}" matches no real test title`);
    }
  }
  return problems;
}

const range = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
export const P5_CONFIG = { idPattern: /^T\d+/g, minRows: 11, requiredIds: range('T', 11), cannotDefend: CANNOT_DEFEND.P5 };
export const P7_CONFIG = { idPattern: /^M\d+/g, minRows: 10, requiredIds: range('M', 10), exact: true, cannotDefend: CANNOT_DEFEND.P7, planned: PLANNED.P7 };
export const P6_CONFIG = { idPattern: /^Q\d+/g, minRows: 14, requiredIds: range('Q', 14), exact: true, cannotDefend: CANNOT_DEFEND.P6, planned: PLANNED.P6 };
