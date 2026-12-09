// The new-file row's acceptance check, tested the same way the row itself is: a real implementation has to pass it and a
// stub, a naive split and a cheat all have to fail it. A check that cannot reject a stub is not a quality bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CHECK = path.resolve('scripts/checks/parse-check.mjs');
const project = (source) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parse-'));
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'parse-csv.mjs'), source);
  return dir;
};
const run = (dir) => spawnSync(process.execPath, [CHECK, dir], { encoding: 'utf8' });
const line = (out, key) => (String(out).split('\n').find((l) => l.startsWith(key + ' ')) || '').slice(key.length + 1);

const CORRECT = `export function parseCsv(text) {
  const s = String(text == null ? '' : text);
  const rows = [];
  let row = [], field = '', quoted = false, started = false, i = 0;
  const endRow = () => {
    if (started || field !== '' || row.length) { row.push(field); rows.push(row); }
    row = []; field = ''; started = false;
  };
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; started = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; started = true; i++; continue; }
    if (ch === '\\r' && s[i + 1] === '\\n') { endRow(); i += 2; continue; }
    if (ch === '\\n' || ch === '\\r') { endRow(); i++; continue; }
    field += ch; started = true; i++;
  }
  if (quoted) throw new Error('unterminated quoted field');
  endRow();
  return rows;
}
`;

test('parse-check: a real implementation passes the battery', () => {
  const r = run(project(CORRECT));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(line(r.stdout, 'CHECK_RESULT'), 'PASS');
  assert.equal(line(r.stdout, 'CHECK_CASES'), '15/15');
});

test('parse-check: a stub and a naive split both fail, and the cause names the case', () => {
  const stub = run(project('export function parseCsv() { return []; }\n'));
  assert.equal(stub.status, 1);
  assert.match(line(stub.stdout, 'CHECK_CAUSE'), /"two plain rows"/);

  const naive = run(project('export function parseCsv(t) { return String(t).split(/\\r?\\n/).filter(Boolean).map((l) => l.split(",")); }\n'));
  assert.equal(naive.status, 1, 'splitting on commas cannot survive a quoted comma');
  assert.match(line(naive.stdout, 'CHECK_CAUSE'), /quoted comma/);
});

test('parse-check: an empty file, a missing export and an outside import are all refused', () => {
  const empty = run(project('   \n'));
  assert.equal(empty.status, 1);
  assert.match(line(empty.stdout, 'CHECK_CAUSE'), /empty/);

  const notAFunction = run(project('export const parseCsv = 42;\n'));
  assert.equal(notAFunction.status, 1);
  assert.match(line(notAFunction.stdout, 'CHECK_CAUSE'), /does not export a function/);

  const dep = run(project("import Papa from 'papaparse';\nexport function parseCsv(t) { return Papa.parse(t).data; }\n"));
  assert.equal(dep.status, 1);
  assert.match(line(dep.stdout, 'CHECK_CAUSE'), /outside node builtins: papaparse/);

  const noFile = fs.mkdtempSync(path.join(os.tmpdir(), 'parse-none-'));
  const missing = run(noFile);
  assert.equal(missing.status, 1);
  assert.match(line(missing.stdout, 'CHECK_CAUSE'), /no lib\/parse-csv.mjs/);
});

test('parse-check: swallowing an unterminated quote is refused even when every case parses', () => {
  const lenient = CORRECT.replace("if (quoted) throw new Error('unterminated quoted field');", '');
  const r = run(project(lenient));
  assert.equal(r.status, 1);
  assert.match(line(r.stdout, 'CHECK_CAUSE'), /unterminated quote was accepted/);
});

test('parse-check: a correct parser written async passes, because the shape of the value is not the fault of the file', () => {
  // The row that cost a night: the model wrote a correct parser as `export async function`, the check compared a promise to an
  // array on case one and logged 0/15, and the loop then spent every attempt trying to fix a parse that was never wrong.
  const async = CORRECT.replace('export function parseCsv', 'export async function parseCsv');
  const r = run(project(async));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(line(r.stdout, 'CHECK_CASES'), '15/15');
});

test('parse-check: a near miss is logged as the cases it passed, not as a zero', () => {
  // A parser that splits rows on newlines first: it clears fourteen cases and breaks on a newline inside quotes.
  const NEAR = `export function parseCsv(text) {
  const out = [];
  for (const line of String(text == null ? '' : text).split(/\\r?\\n/)) {
    if (line === '') continue;
    const row = []; let f = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"') { if (line[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',') { row.push(f); f = ''; }
      else f += ch;
    }
    if (q) throw new Error('unterminated quoted field');
    row.push(f); out.push(row);
  }
  return out;
}
`;
  const r = run(project(NEAR));
  assert.equal(r.status, 1);
  assert.equal(line(r.stdout, 'CHECK_CASES'), '14/15', 'fourteen cases clear; the newline-inside-quotes case is the one that breaks');
  assert.notEqual(line(r.stdout, 'CHECK_CASES'), '0/15', 'a near miss is not a zero');
  assert.match(line(r.stdout, 'CHECK_CAUSE'), /newline inside quotes/);
});
