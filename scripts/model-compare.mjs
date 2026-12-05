// Compares the local models on the same Arabic questions and prints every answer verbatim.
//
// All Arabic lives here, in a UTF-8 .mjs file, and never inside the workflow's inline PowerShell:
// the runner writes an inline `run:` script to a .ps1 with the system code page, so an Arabic literal
// in it is decoded as mojibake and breaks the parser (seen in run 47557536862, ParserError at the
// Arabic comma). Node reads this file as UTF-8, so the questions survive.
//
// Prints, per model: the memory the Ollama processes hold before and after, the seconds and token
// count of each answer, and the answer text between ANSWER_BEGIN and ANSWER_END.
// The memory numbers are Ollama's own working set on the runner; the runner has more RAM than an
// 8 GB laptop, so they are evidence of what the model needs, not proof that it runs well on his machine.
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const BASE = process.env.FORGE_OLLAMA_BASE || 'http://127.0.0.1:11434';
const MODELS = (process.env.FORGE_COMPARE_MODELS || 'qwen2.5-coder:3b,qwen2.5-coder:7b,qwen2.5:3b')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const QUESTIONS = [
  'اشرح بجملتين بالعربية الفصحى ما هي البرمجة.',
  'اكتب دالة بلغة بايثون تجمع رقمين، ثم اشرح بالعربية في جملتين كيف تعمل.',
  'ما الفرق بين المتغير والثابت في البرمجة؟ أجب بالعربية في ثلاث جمل.',
];

// Decimal gigabytes - the unit Ollama itself shows for a model.
const GB = 1e9;
const gb = (bytes) => (bytes / GB).toFixed(2);

function ollamaMemoryBytes() {
  if (process.platform !== 'win32') return 0;
  const cmd =
    '$s=(Get-Process -Name ollama* -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum; if($s){[int64]$s}else{0}';
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
    const n = Number(String(out).trim());
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

async function post(path, body, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Ollama's own account of what it holds: /api/ps lists each loaded model with the bytes it occupies,
// split between RAM and VRAM. This is the number that answers "how much memory does the model really take";
// the process working set measured above is only ollama.exe itself and misses a runner child process.
async function printLoaded(expected) {
  try {
    const ps = await (await fetch(BASE + '/api/ps')).json();
    for (const m of ps.models || []) {
      console.log('OLLAMA_PS_GB ' + m.name + ' size=' + gb(m.size) + ' vram=' + gb(m.size_vram || 0));
    }
    if (!(ps.models || []).length) console.log('OLLAMA_PS_GB ' + expected + ' none-loaded');
  } catch (err) {
    console.log('OLLAMA_PS_GB ' + expected + ' failed ' + (err && err.message ? err.message : String(err)));
  }
}

async function main() {
  console.log('RUNNER_RAM_GB ' + gb(os.totalmem()));
  console.log('RUNNER_CORES ' + os.cpus().length);

  const tags = await (await fetch(BASE + '/api/tags')).json();
  for (const m of tags.models || []) console.log('MODEL_SIZE_GB ' + m.name + ' ' + gb(m.size));

  let failures = 0;
  for (const model of MODELS) {
    console.log('===== MODEL ' + model);
    try {
      // Unload whatever is loaded, so the memory number belongs to this model alone.
      await post('/api/generate', { model, keep_alive: 0 }, 60000);
      console.log('OLLAMA_PROC_GB_BEFORE_LOAD ' + gb(ollamaMemoryBytes()));

      for (let i = 0; i < QUESTIONS.length; i++) {
        const q = QUESTIONS[i];
        const started = Date.now();
        const r = await post(
          '/api/chat',
          {
            model,
            stream: false,
            options: { num_predict: 300, temperature: 0 },
            messages: [{ role: 'user', content: q }],
          },
          900000,
        );
        const seconds = ((Date.now() - started) / 1000).toFixed(1);
        console.log('--- Q' + (i + 1) + ' : ' + q);
        console.log('SECONDS ' + seconds + ' EVAL_TOKENS ' + r.eval_count);
        console.log('ANSWER_BEGIN');
        console.log((r.message && r.message.content) || '');
        console.log('ANSWER_END');
        console.log('OLLAMA_PROC_GB_AFTER_Q' + (i + 1) + ' ' + gb(ollamaMemoryBytes()));
        await printLoaded(model);
      }
    } catch (err) {
      failures++;
      console.log('MODEL_FAILED ' + model + ' ' + (err && err.message ? err.message : String(err)));
    }
  }
  console.log('COMPARE_DONE failures=' + failures);
  if (failures) process.exitCode = 1;
}

main().catch((err) => {
  console.log('COMPARE_ERROR ' + (err && err.message ? err.message : String(err)));
  process.exitCode = 1;
});
