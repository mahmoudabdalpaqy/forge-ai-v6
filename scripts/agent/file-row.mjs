// One new-file row: the model is given a format, writes a parser for it from nothing, and the row's own check decides
// whether the file is any good. The bar is quality, not size - a long honest implementation passes, a short stub does not -
// so the check runs a battery of cases a stub, a naive split and a lenient parser all fail, plus one behaviour (an
// unterminated quote is an error) that cannot be faked.
//   node scripts/agent/file-row.mjs --out file-out [--model qwen2.5-coder:7b] [--seed 4242] [--max-steps 16]
// Prints FILEROW_ lines for the job summary and writes filerow.json into the out dir.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, LIMITS } from './loop.mjs';
import { makeTools, research, ollamaModel } from './tools.mjs';
import { makeGeminiModel } from './cloud.mjs';
import { modelOrder, codingRecord, wireLocalTakeover, localDaemonUp } from './row-models.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK = path.join(REPO_ROOT, 'scripts', 'checks', 'parse-check.mjs');

const TASK = [
  'Write one new file in this project: lib/parse-csv.mjs',
  'It must export a function parseCsv(text) that returns an array of rows, each row an array of strings.',
  'The format: rows are separated by \\n or \\r\\n; fields are separated by commas; a field may be wrapped in double quotes, and inside the quotes a comma or a newline is part of the field and "" means one double quote; an empty line is not a row; an unterminated quoted field must throw an error rather than guess; spaces outside quotes are kept as they are.',
  'Use node builtins only: no packages, no network, no reading the check.',
  'Run run_check until it says CHECK_RESULT PASS, then explain in two lines how the parser handles quotes.',
].join('\n');

const TOOL_DOCS = {
  write_file: 'write_file {"path": "lib/parse-csv.mjs", "content": "..."} - write a whole file in the project',
  read_file: 'read_file {"path": "lib/parse-csv.mjs", "offset": 0, "limit": 12000} - read a file back; a long file comes back in chunks and its last line names the offset that continues it',
  edit_file: 'edit_file {"path": "lib/parse-csv.mjs", "old_string": "the exact text to replace", "new_string": "what replaces it"} - one targeted replacement in an existing file; refused if the old string is missing or appears more than once',
  run: 'run {"cmd": "node -e \\"import(\'./lib/parse-csv.mjs\').then(m=>console.log(m.parseCsv(\'a,b\')))\\""} - run a shell command in the project',
  run_check: 'run_check {} - run the acceptance check on the project; its output says CHECK_RESULT PASS or FAIL, CHECK_CASES passed/total, and on FAIL CHECK_CAUSE names the first case that broke',
  toolbelt_list: 'toolbelt_list {} - the tools already found and wired for this project',
  append_file: 'append_file {"path": "lib/parse-csv.mjs", "content": "..."} - add text to the end of a file, creating it if it is not there yet',
};
const RULES = [
  'Rules: you cannot write under scripts/, tests/ or .github/, and you cannot change the acceptance check. Nothing costs money.',
  'A file is only done when run_check says CHECK_RESULT PASS. Read CHECK_CAUSE, fix that case, and run the check again.',
  'The bar is behaviour, not length: a short file that passes every case is a good answer, and a long file that fails one is not.',
  'Change a file you already wrote with edit_file, one targeted replacement at a time, rather than rewriting it.',
  'When you finish, your summary may claim only what the check actually exercised.',
];
// Only when the row is run in chunked mode: a long file is written in parts so no single answer has to hold all of it.
const CHUNK_RULE = 'A file longer than about 120 lines goes in parts: append_file for the first part and for each part after it, each part small enough to finish in one answer. Do not send a whole long file in one action.';

export function buildSystem(names) {
  const chunked = (names || []).includes('append_file');
  return [
    'You are Forge, working on a real project directory through tools. You act, read the real output, then act again.',
    'Reply with exactly one JSON object and nothing else: {"tool":"<name>","args":{...}} or {"done":true,"summary":"..."}.',
    'Tools:',
    ...names.filter((n) => TOOL_DOCS[n]).map((n) => '  ' + TOOL_DOCS[n]),
    ...RULES,
    ...(chunked ? [CHUNK_RULE] : []),
  ].join('\n');
}

const args = process.argv.slice(2);
const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const out = path.resolve(get('--out', path.join(REPO_ROOT, 'file-out')));
const model = get('--model', process.env.FORGE_MODEL || 'qwen2.5-coder:7b');
const seed = Number(get('--seed', 4242));
fs.mkdirSync(path.join(out, 'lib'), { recursive: true });

const manifestPath = path.join(out, 'toolbelt.json');
if (!fs.existsSync(manifestPath)) fs.writeFileSync(manifestPath, JSON.stringify({ tools: [] }, null, 2));

const check = { cmd: process.execPath, args: [CHECK, out], cwd: REPO_ROOT, keep: /^CHECK_(RESULT|CASES|CAUSE)/, timeoutMs: 60000 };
const tools = makeTools({ root: out, repoRoot: REPO_ROOT, manifestPath, check });
delete tools.github_search;
delete tools.github_files;
delete tools.github_fetch;
delete tools.copy_file;

// Every check run the model asks for is recorded, so the report can say whether it ever looked at the result.
const checkCauses = [];
const innerCheck = tools.run_check;
tools.run_check = { run: async (a) => {
  const r = await innerCheck.run(a);
  const cause = String(r.output || '').split('\n').find((l) => l.startsWith('CHECK_CAUSE'));
  if (cause) checkCauses.push(cause);
  return r;
} };

// single is the default and stays the default until the chunked path beats it on the same row: a lower wall time and a lower
// token count with the same 15/15. The flag exists so the two can be compared on the real task rather than argued about.
const writeMode = String(get('--write-mode', process.env.FORGE_WRITE_MODE || 'single')).toLowerCase() === 'chunked' ? 'chunked' : 'single';
const toolNames = Object.keys(tools).filter((n) => writeMode === 'chunked' || n !== 'append_file');

const t0 = Date.now();
const cloudSwitch = String(get('--cloud', process.env.FORGE_CLOUD || 'off')).toLowerCase();
// Empty means the ordered candidate list in cloud.mjs, which is what survives a name Google retires; the model
// reported below is the one that actually answered, not the one we asked for.
const cloudModelName = get('--cloud-model', process.env.FORGE_CLOUD_MODEL || '');
const cloudKey = process.env.GEMINI_API_KEY || '';
let cloudFn = null;
let cloud = null;
let cloudUsage = null;
// ADR-P7-10: the cloud model is the primary path. With the switch on and a key present the row STARTS on the cloud model and a
// local model is only the take-over if the cloud one stalls; with the switch off the row stays local, as before.
const order = modelOrder({ cloud: cloudSwitch === 'on', hasKey: !!cloudKey });
if (order.warn === 'cloud-on-without-key') console.log('FILEROW_CLOUD off :: the switch is on but GEMINI_API_KEY is not set on this job');
const localModelFn = ollamaModel({ model, seed });
if (cloudSwitch === 'on' && cloudKey) cloudFn = makeGeminiModel({ apiKey: cloudKey, models: cloudModelName ? [cloudModelName] : undefined });
// The name is read after the run (see below): before the first call the adapter has not answered anything yet.

// A take-over into a daemon that is not installed costs a step and puts a local model into the record that never ran.
const localUp = order.escalate === 'local' ? await localDaemonUp() : false;
const report = await runAgent({
  system: buildSystem(toolNames),
  task: TASK,
  model: order.primary === 'cloud' ? cloudFn : localModelFn,
  tools,
  research,
  escalate: wireLocalTakeover({ order, localUp }) ? { model: localModelFn } : undefined,
}, { ...LIMITS, maxSteps: Number(get('--max-steps', 16)) });
if (cloudFn) {
  cloudUsage = cloudFn.usage();
  // Read the answering name AFTER the run: before the first call the adapter has nothing to report, which is how a passing run
  // came to be recorded with the model name "(none)" on 2026-12-11 03:06.
  cloud = (typeof cloudFn.model === 'function' && cloudFn.model()) || cloudModelName || '(none)';
  if (order.primary === 'cloud' && !report.escalated) console.log('FILEROW_CLOUD primary :: ' + cloud + ' ran the row from the start');
}
if (report.escalated) console.log('FILEROW_TAKE_OVER :: ' + (order.escalate === 'local' ? 'the local model ' + model : 'the cloud model ' + cloud) + ' after ' + report.escalatedFrom.stopped);

// The verdict is the check's, run here and not by the agent.
const { spawnSync } = await import('node:child_process');
const run = spawnSync(process.execPath, [CHECK, out], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000 });
const checkOut = String(run.stdout || '') + String(run.stderr || '');
const lineOf = (k) => (checkOut.split('\n').find((l) => l.startsWith(k + ' ')) || '').slice(k.length + 1);
const checkPassed = run.status === 0;
const cases = lineOf('CHECK_CASES');
const cause = lineOf('CHECK_CAUSE');
const filePath = path.join(out, 'lib', 'parse-csv.mjs');
const bytes = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;

// What this row actually measured, recorded next to the verdict rather than only in a report: with no local model on
// the machine, the loop takes over on the cloud model and the coding in the verdict is the cloud model's. The local
// model's coding is then unmeasured, and the record has to say so in the same object as the pass.
const measured = codingRecord({
  order,
  escalated: !!report.escalated,
  cloudName: cloud,
  localModel: model,
  // The loop returns the SECOND run when it escalates, so the primary's stop is on escalatedFrom and the take-over's own step
  // count is on the report itself.
  primaryStopped: report.escalated ? report.escalatedFrom.stopped : report.stopped,
  primarySteps: report.escalated ? report.escalatedFrom.steps : report.steps.length,
  takeoverSteps: report.escalated ? report.steps.length : 0,
  takeoverStopped: report.escalated ? report.stopped : null,
});
const rec = {
  model, cloud, measured, cloud_usage: cloudUsage, write_mode: writeMode, seed, passed: checkPassed, check_passed: checkPassed,
  cases, cause, file_bytes: bytes, check_runs: report.checkRuns, check_causes: checkCauses,
  stopped: report.stopped, detail: report.detail, steps: report.steps, resamples: report.resamples, wall_ms: Date.now() - t0,
};
fs.writeFileSync(path.join(out, 'filerow.json'), JSON.stringify(rec, null, 2));
console.log('FILEROW_MODEL ' + model + ' seed=' + seed + ' task=file lang=en write_mode=' + writeMode);
console.log('FILEROW_CLOUD_MODEL ' + (cloud || 'off'));
if (cloudUsage) console.log('FILEROW_CLOUD_USAGE calls=' + cloudUsage.calls + ' prompt_tokens=' + cloudUsage.prompt_tokens + ' output_tokens=' + cloudUsage.output_tokens + ' thinking_tokens=' + (cloudUsage.thinking_tokens || 0) + ' total_tokens=' + cloudUsage.total_tokens);
if (cloudUsage && cloudUsage.finish_reasons) console.log('FILEROW_CLOUD_FINISH ' + Object.entries(cloudUsage.finish_reasons).map(([k, v]) => k + '=' + v).join(' '));
console.log('FILEROW_TOOLS ' + (report.steps.map((s) => s.tool + (s.ok ? '' : '(failed)')).join(' > ') || '(none)'));
console.log('FILEROW_MEASURED ' + (measured.cloud_coding ? 'cloud-coding=' + measured.cloud_coding + ' local-model=' + measured.local_model + ' local-steps=' + measured.local_steps + ' local-stopped=' + measured.local_stopped : 'local-coding=' + measured.local_model) + ' :: ' + measured.note);
console.log('FILEROW_STOPPED ' + report.stopped + ' :: ' + report.detail);
for (const s of report.steps) console.log('FILEROW_STEP ' + s.n + ' ' + s.tool + (s.ok ? '' : '(failed)') + ' ' + s.ms + 'ms :: ' + String(s.observation || '').split('\n')[0].slice(0, 120));
for (const c of checkCauses) console.log('FILEROW_CHECK_CAUSE ' + c);
console.log('FILEROW_CHECK_RUNS ' + report.checkRuns);
console.log('FILEROW_CASES ' + (cases || '0/0'));
console.log('FILEROW_FILE lib/parse-csv.mjs ' + bytes + ' bytes');
console.log('FILEROW_VERDICT ' + (checkPassed ? 'CHECK PASS' : 'CHECK FAIL'));
console.log('FILEROW_WALL_MS ' + rec.wall_ms);
console.log('FILEROW_PASS ' + checkPassed);
console.log('FILELOOP_PASS ' + checkPassed);
process.exit(0);
