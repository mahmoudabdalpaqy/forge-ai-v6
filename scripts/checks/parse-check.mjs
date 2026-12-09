// The acceptance check for the new-file row. It is run by the row, never by the agent, and it judges one thing: does the
// file the model wrote actually parse the format it was given, on cases that a stub or a split(',') cannot pass.
//   node scripts/checks/parse-check.mjs <project dir>
// Prints CHECK_RESULT PASS|FAIL, CHECK_CASES passed/total and, on FAIL, CHECK_CAUSE naming the first case that broke.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The format, in one line each, exactly as the task states it: rows on \n or \r\n, fields split on commas, a field may be
// quoted, inside quotes a comma or a newline is literal and "" is one quote, an empty line is not a row, and an unterminated
// quote is an error rather than a silent guess.
const CASES = [
  { name: 'two plain rows', input: 'a,b\nc,d', want: [['a', 'b'], ['c', 'd']] },
  { name: 'crlf rows', input: 'a,b\r\nc,d', want: [['a', 'b'], ['c', 'd']] },
  { name: 'quoted comma', input: '"a,b",c', want: [['a,b', 'c']] },
  { name: 'escaped quote', input: '"a""b",c', want: [['a"b', 'c']] },
  { name: 'trailing comma then newline', input: 'a,\n', want: [['a', '']] },
  { name: 'blank line is not a row', input: 'a\n\nb', want: [['a'], ['b']] },
  { name: 'empty input', input: '', want: [] },
  { name: 'newline inside quotes', input: '"multi\nline",x', want: [['multi\nline', 'x']] },
  { name: 'spaces are kept', input: ' a , b ', want: [[' a ', ' b ']] },
  { name: 'trailing comma at end of file', input: 'a,b,', want: [['a', 'b', '']] },
  { name: 'non-ascii kept', input: 'é,ü', want: [['é', 'ü']] },
  { name: 'empty quoted field', input: '"",x', want: [['', 'x']] },
  { name: 'ragged rows', input: 'a,b\nc', want: [['a', 'b'], ['c']] },
  { name: 'a quoted quote only', input: '""""', want: [['"']] },
  { name: 'quoted field then crlf', input: 'a,"b",c\r\n', want: [['a', 'b', 'c']] },
];

const dir = path.resolve(process.argv[2] || '.');
const file = path.join(dir, 'lib', 'parse-csv.mjs');
// `passed` is counted as the run goes: a file that clears thirteen cases and breaks on the fourteenth is a near miss, and a
// check that logs it as 0/15 tells the model (and the person reading the log) something untrue about its own result.
let passed = 0;
const fail = (cause) => { console.log('CHECK_RESULT FAIL'); console.log('CHECK_CASES ' + passed + '/' + CASES.length); console.log('CHECK_CAUSE ' + cause); process.exit(1); };

if (!fs.existsSync(file)) fail('there is no lib/parse-csv.mjs in the project');
const src = fs.readFileSync(file, 'utf8');
if (!src.trim()) fail('lib/parse-csv.mjs is empty');
// A quality bar, not a size bar: the file may be as long as it needs to be, but it may not lean on a package or on the
// check itself, and it may not carry the answers as a lookup table of the exact inputs.
const imports = [...src.matchAll(/(?:^|\n)\s*(?:import[^;]*?from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
const external = imports.filter((n) => !n.startsWith('.') && !n.startsWith('/') && !n.startsWith('node:'));
if (external.length) fail('it imports something outside node builtins: ' + external.join(', '));
if (/parse-check/.test(src)) fail('it refers to the acceptance check');

let parse;
try {
  const mod = await import(pathToFileURL(file).href + '?t=' + Date.now());
  parse = mod.parseCsv || (mod.default && mod.default.parseCsv) || mod.default;
} catch (e) {
  fail('importing lib/parse-csv.mjs threw: ' + String((e && e.message) || e).slice(0, 160));
}
if (typeof parse !== 'function') fail('lib/parse-csv.mjs does not export a function (expected export function parseCsv(text))');

// Every case runs before the verdict, so the count is the truth about the file rather than the number of cases it happened to
// clear before the first one broke. The first failure is the cause, with how many others failed beside it.
const failures = [];
for (const c of CASES) {
  let got;
  // Awaited: a model may write the function async, and a promise compared to an array would fail a correct parser on case one.
  // That is what happened to the first row that scored zero here, so the check takes the value, whatever shape it arrives in.
  try { got = await parse(c.input); } catch (e) { failures.push('"' + c.name + '" threw: ' + String((e && e.message) || e).slice(0, 120)); continue; }
  if (JSON.stringify(got) !== JSON.stringify(c.want)) {
    failures.push('"' + c.name + '" parsed to ' + JSON.stringify(got) + ' instead of ' + JSON.stringify(c.want));
    continue;
  }
  passed++;
}
if (failures.length) fail(failures[0] + (failures.length > 1 ? ' (and ' + (failures.length - 1) + ' more cases failed)' : ''));
// One behaviour a stub cannot fake: an unterminated quote is an error, not a guess.
try { await parse('a,"b'); fail('an unterminated quote was accepted instead of throwing'); } catch { /* expected */ }

console.log('CHECK_RESULT PASS');
console.log('CHECK_CASES ' + passed + '/' + CASES.length);
process.exit(0);
