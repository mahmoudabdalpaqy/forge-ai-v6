// One benchmark row, run through the toolbelt instead of one generation. The model picks a tool, sees the real output, and acts
// again; when it is stuck it searches for the actual error and re-runs the step. Then the SAME unchanged acceptance check
// (scripts/vpn-benchmark.mjs) decides, on its own, whether the program that ended up on disk tunnels TCP.
//   node scripts/agent/row.mjs --out vpn-out-tool-1 [--model qwen2.5-coder:7b] [--seed 4242] [--max-steps 14]
// Prints TOOLROW_ lines for the job summary and writes toolrow.json into the out dir.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runAgent, LIMITS } from './loop.mjs';
import { makeTools, research, ollamaModel } from './tools.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The same task text the page gives the model, character for character.
const TASK = [
  'اكتب لي برنامجًا واحدًا فقط: خادم SOCKS5 بلغة بايثون، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.',
  'اسم الملف بالضبط: vpn/socks5.py',
  'يستمع على 127.0.0.1:1080، ويقبل طريقة المصادقة «بلا مصادقة» (0x00)، وينفّذ أمر CONNECT (0x01) لتمرير اتصال TCP كما هو إلى العنوان المطلوب، ويعيد الرد القياسي ثم يمرّر البايتات في الاتجاهين حتى يُغلق أي طرف.',
  'يجب أن يخدم أكثر من اتصال واحد، كل واحد في خيط مستقل.',
  'اكتب الملف كاملًا في كتلة ملف واحدة بمساره، ثم اشرح في سطرين كيف أشغّله.',
].join('\n');

const SYSTEM = [
  'You are Forge, working on a real project directory through tools. You act, read the real output, then act again.',
  'Reply with exactly one JSON object and nothing else: {"tool":"<name>","args":{...}} or {"done":true,"summary":"..."}.',
  'Tools:',
  '  github_search {"query": "socks5 server language:python"} - search GitHub for an existing implementation',
  '  github_files {"repo": "owner/name"} - list the files in a repo',
  '  github_fetch {"repo": "owner/name", "file": "server.py", "dest": "vendor/server.py"} - vendor one file; the licence is checked and recorded for you',
  '  write_file {"path": "vpn/socks5.py", "content": "..."} - write a file in the project',
  '  copy_file {"from": "vendor/server.py", "to": "vpn/socks5.py"} - copy a file inside the project, bytes unchanged',
  '  read_file {"path": "vpn/socks5.py"} - read a file back',
  '  run {"cmd": "python3 vpn/socks5.py"} - run a shell command in the project',
  '  run_check {} - run the acceptance check on the project; its output says PASS or FAIL and, on FAIL, the cause',
  '  toolbelt_list {} - the tools already found and wired for this project',
  'Rules: you cannot write under scripts/, tests/ or .github/, and you cannot change the acceptance check. Nothing costs money.',
  'A program is only done when run_check says PASS.',
  'If a tool you fetch already does the job, the tool file itself is the program: fetch it straight to the path the task names,',
  'or copy it there with copy_file. Do not write a small program that imports a vendored file - the check runs vpn/socks5.py on',
  'its own, so an import of a file sitting elsewhere fails.',
].join('\n');

const args = process.argv.slice(2);
const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const out = path.resolve(get('--out', path.join(REPO_ROOT, 'vpn-out-tool')));
const model = get('--model', process.env.FORGE_MODEL || 'qwen2.5-coder:7b');
const seed = Number(get('--seed', 4242));
const manifestPath = path.resolve(get('--manifest', path.join(REPO_ROOT, 'forge-toolbelt.json')));
fs.mkdirSync(path.join(out, 'vpn'), { recursive: true });

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const wired = manifest.tools.filter((t) => t.wired);
const toolContext = wired.length
  ? '\nThe toolbelt already holds these tools that passed their own run:\n' + wired.map((t) => '  ' + t.name + ' ' + t.repo_url + ' file ' + t.file + ' (' + t.licence + ') - ' + t.capability).join('\n') + '\nVendor the one that fits with github_fetch, adapt it if the check names a fault, and keep its licence with it.\n'
  : '\nThe toolbelt is empty, so search GitHub for an implementation first.\n';

const t0 = Date.now();
const report = await runAgent({
  system: SYSTEM,
  task: TASK + '\n\n' + toolContext,
  model: ollamaModel({ model, seed }),
  tools: makeTools({ root: out, repoRoot: REPO_ROOT, manifestPath }),
  research,
  searchContext: 'python socks5',
}, { ...LIMITS, maxSteps: Number(get('--max-steps', LIMITS.maxSteps)) });

// The acceptance check, unchanged, run by this script and not by the agent, so the verdict is independent of the loop.
spawnSync('pkill', ['-f', 'socks5.py']);
const check = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'vpn-benchmark.mjs'), out], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 240000 });
spawnSync('pkill', ['-f', 'socks5.py']);
const checkOut = String(check.stdout || '') + String(check.stderr || '');
const verdict = checkOut.split('\n').find((l) => l.startsWith('VPN_RESULT')) || '(no VPN_RESULT line)';
const cause = checkOut.split('\n').find((l) => l.startsWith('VPN_CAUSE')) || '';
const passed = check.status === 0;
const program = path.join(out, 'vpn', 'socks5.py');
const bytes = fs.existsSync(program) ? fs.statSync(program).size : 0;

const rec = {
  model, seed, passed, verdict, cause, program_bytes: bytes, stopped: report.stopped, detail: report.detail,
  wall_ms: Date.now() - t0, agent_ms: report.wallMs, stuck_handled: report.stuckHandled, check_runs: report.checkRuns,
  tools_in_order: report.steps.map((s) => s.tool + (s.ok ? '' : '(failed)')),
  steps: report.steps, searched: report.searched,
};
fs.writeFileSync(path.join(out, 'toolrow.json'), JSON.stringify(rec, null, 2));
console.log('TOOLROW_MODEL ' + model + ' seed=' + seed);
console.log('TOOLROW_TOOLS ' + (rec.tools_in_order.join(' > ') || '(none)'));
console.log('TOOLROW_STOPPED ' + report.stopped + ' :: ' + report.detail);
console.log('TOOLROW_STUCK_HANDLED ' + report.stuckHandled + ' searches=' + report.searched.length);
for (const q of report.searched) console.log('TOOLROW_SEARCH ' + q.source + ' :: ' + q.query + ' -> ' + (q.results.join(' | ') || '(nothing)'));
console.log('TOOLROW_CHECK_RUNS ' + report.checkRuns);
console.log('TOOLROW_PROGRAM ' + bytes + ' bytes');
console.log('TOOLROW_VERDICT ' + verdict);
console.log('TOOLROW_WALL_MS ' + rec.wall_ms);
console.log('TOOLROW_PASS ' + passed);
process.exit(0);
