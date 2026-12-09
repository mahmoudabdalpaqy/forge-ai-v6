// The agent loop: the model picks a tool, sees the real output, and acts again. When it gets stuck it searches for the answer
// from the actual error, reads it, applies it and re-runs the step, within hard bounds. Everything outside the loop (the model,
// the tools, the search) is injected, so each rule here is provable with a fake.
import { detectStuck, searchPlan, errorLine, selfInflicted } from './stuck.mjs';

export const LIMITS = { maxSteps: 14, maxStuckHandlings: 4, maxDoneRejections: 2, maxMs: 40 * 60 * 1000, obsChars: 1800 };

// The model's reply to one action. It may wrap the JSON in prose or a code fence; the first balanced object wins.
export function parseAction(text) {
  const s = String(text || '');
  for (let i = s.indexOf('{'); i >= 0 && i < s.length; i = s.indexOf('{', i + 1)) {
    let depth = 0;
    let inStr = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try {
          const o = JSON.parse(s.slice(i, j + 1));
          if (o && typeof o === 'object' && (typeof o.tool === 'string' || o.done === true)) return o;
        } catch { /* try the next opening brace */ }
        break;
      }
    }
  }
  return null;
}

// Pure: a completion claim is only worth accepting when there is work on disk and the check was actually run. The model's
// own summary is never evidence. An empty project, or a project the check never saw, is a row that has not done the job.
export const WROTE_TOOLS = ['write_file', 'copy_file'];
export function acceptDone(steps) {
  const wrote = (steps || []).some((s) => WROTE_TOOLS.includes(s.tool) && s.ok && !s.toolError);
  const checked = (steps || []).some((s) => s.tool === 'run_check');
  if (!wrote) return { ok: false, reason: 'no work on disk: nothing was written or copied in this row' };
  if (!checked) return { ok: false, reason: 'the check was never run: a claim without a check result is not a result' };
  return { ok: true, reason: 'there is work on disk and the check ran' };
}

// Pure: when the local model stops without a finished, checked piece of work, the row is a candidate for the cloud model.
// Mahmoud chose hybrid exactly so a stall does not end the build.
export function shouldEscalate(stop, steps) {
  if (!stop) return false;
  if (stop.why === 'done') return /rejected:/.test(String(stop.detail || ''));
  if (stop.why === 'stuck, out of attempts') return true;
  if (stop.why === 'model error') return true;
  if (stop.why === 'step limit' || stop.why === 'time limit') return !acceptDone(steps).ok;
  return false;
}

const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '\n...(' + (s.length - n) + ' more characters)' : s; };

// deps: { model: async (messages) => string, tools: { name: { describe, run: async (args) => { ok, output } } },
//         research: async ({source, query}) => [{ title, url, snippet }], now: () => ms, system: string, task: string }
export async function runAgent(deps, limits = LIMITS) {
  const { model, tools, research, now = Date.now } = deps;
  const t0 = now();
  // prior is the trace of an earlier attempt at the same task - a local model's transcript when the cloud model takes over.
  // It goes in as real turns so the cloud model continues the work instead of starting over, and the task text stays the
  // last instruction it sees.
  const messages = [{ role: 'system', content: deps.system }, ...(Array.isArray(deps.prior) ? deps.prior : []), { role: 'user', content: deps.task }];
  const steps = [];
  const searched = [];
  let stuckHandled = 0;
  let doneRejected = 0;
  let stop = null;
  while (!stop) {
    if (steps.length >= limits.maxSteps) { stop = { why: 'step limit', detail: limits.maxSteps + ' steps used' }; break; }
    if (now() - t0 > limits.maxMs) { stop = { why: 'time limit', detail: Math.round((now() - t0) / 1000) + ' s used' }; break; }
    const s0 = now();
    let reply;
    try { reply = await model(messages); } catch (e) { stop = { why: 'model error', detail: String((e && e.message) || e).slice(0, 200) }; break; }
    const action = parseAction(reply);
    messages.push({ role: 'assistant', content: clip(reply, 1200) });
    if (!action) {
      steps.push({ n: steps.length + 1, tool: null, args: null, ok: false, toolError: true, observation: 'the reply was not one JSON action', ms: now() - s0 });
      messages.push({ role: 'user', content: 'Reply with exactly one JSON object: {"tool": "<name>", "args": {...}} or {"done": true, "summary": "..."}.' });
    } else if (action.done) {
      const v = acceptDone(steps);
      if (!v.ok && doneRejected < limits.maxDoneRejections) {
        doneRejected++;
        steps.push({ n: steps.length + 1, tool: 'done(rejected)', args: { summary: clip(action.summary, 200) }, ok: false, observation: v.reason, ms: now() - s0 });
        messages.push({ role: 'user', content: 'Not done: ' + v.reason + '. Do the work with the tools, run the check, and only then reply done.' });
        continue;
      }
      steps.push({ n: steps.length + 1, tool: 'done', args: { summary: clip(action.summary, 300) }, ok: v.ok, observation: v.ok ? 'done' : 'done without work: ' + v.reason, ms: now() - s0 });
      stop = { why: 'done', detail: clip(action.summary, 300) + (v.ok ? '' : ' (rejected: ' + v.reason + ')') };
      break;
    } else if (!Object.prototype.hasOwnProperty.call(tools, action.tool)) {
      steps.push({ n: steps.length + 1, tool: action.tool, args: action.args, ok: false, toolError: true, observation: 'no such tool: ' + action.tool, ms: now() - s0 });
      messages.push({ role: 'user', content: 'No such tool. Tools: ' + Object.keys(tools).join(', ') + '.' });
    } else {
      let r;
      try { r = await tools[action.tool].run(action.args || {}); } catch (e) { r = { ok: false, toolError: true, output: String((e && e.message) || e) }; }
      const obs = clip(r.output, limits.obsChars);
      steps.push({ n: steps.length + 1, tool: action.tool, args: action.args || {}, ok: r.ok !== false, toolError: !!r.toolError, observation: obs, ms: now() - s0 });
      messages.push({ role: 'user', content: 'Result of ' + action.tool + ' (' + (r.ok === false ? 'failed' : 'ok') + '):\n' + obs });
    }
    const st = detectStuck(steps);
    if (st.stuck) {
      if (stuckHandled >= limits.maxStuckHandlings) { stop = { why: 'stuck, out of attempts', detail: st.reason + ' | last error: ' + errorLine(steps[steps.length - 1].observation) }; break; }
      stuckHandled++;
      const last = steps[steps.length - 1];
      // When the failure is an import of a file the agent just fetched, search for how that tool runs, not for the error text.
      const own = selfInflicted(last.observation, steps);
      const plan = own ? [...own.plan, ...searchPlan(last.observation, deps.searchContext || '')] : searchPlan(last.observation, deps.searchContext || '');
      if (own) steps[steps.length - 1].stuckReason = (st.stuckReason || '') + ' (self-inflicted: importing ' + own.module + ')';
      const found = [];
      for (const q of plan) {
        let hits = [];
        try { hits = await research(q); } catch (e) { hits = []; }
        searched.push({ source: q.source, query: q.query, results: hits.slice(0, 3).map((h) => h.title + ' ' + h.url) });
        for (const h of hits.slice(0, 3)) found.push(h);
        if (found.length >= 5) break;
      }
      const text = found.length
        ? found.slice(0, 5).map((h, i) => (i + 1) + '. ' + h.title + ' (' + h.url + ')\n' + clip(h.snippet, 500)).join('\n')
        : 'The search found nothing for this error.';
      messages.push({ role: 'user', content: 'You are stuck: ' + st.reason + '.\nSearched for the error and found:\n' + text + '\nDecide whether any of this applies to this case. If it does, apply it and re-run the same step. If not, try a different approach. Do not change the acceptance check.' });
      steps.push({ n: steps.length + 1, tool: 'search', args: { queries: plan.map((p) => p.query) }, ok: found.length > 0, observation: clip(text, 400), ms: 0, stuckReason: st.reason });
    }
  }
  const ranCheck = steps.filter((s) => s.tool === 'run_check');
  const report = {
    stopped: stop.why,
    detail: stop.detail,
    steps: steps.map((s) => ({ n: s.n, tool: s.tool, ok: s.ok, ms: s.ms, observation: clip(s.observation, 240), stuckReason: s.stuckReason })),
    searched,
    stuckHandled,
    checkRuns: ranCheck.length,
    lastCheckOk: ranCheck.length ? ranCheck[ranCheck.length - 1].ok : null,
    wallMs: now() - t0,
  };
  // One escalation per row. The local model's own trace is handed to the cloud model as context, so it continues from what
  // was actually tried instead of starting over, and the report keeps both halves.
  if (deps.escalate && !deps.escalate.used && deps.escalate.model && shouldEscalate(stop, steps)) {
    const hand = 'A smaller local model worked on this and stopped: ' + stop.why + ' (' + clip(stop.detail, 300) + ').\n'
      + 'What it did, in order: ' + (report.steps.map((s) => s.tool + (s.ok ? '' : '(failed)')).join(' > ') || '(nothing)') + '.\n'
      + 'The check ran ' + report.checkRuns + ' time(s). There is ' + (acceptDone(steps).ok ? 'work on disk' : 'no accepted work on disk') + '.\n'
      + 'Continue from here and finish the job. Do not repeat steps that already worked.';
    const second = await runAgent({ ...deps, model: deps.escalate.model, task: deps.task + '\n\n' + hand, escalate: { used: true } }, limits);
    return { ...second, escalated: true, escalatedFrom: { stopped: stop.why, detail: clip(stop.detail, 300), steps: report.steps.length, checkRuns: report.checkRuns, wallMs: report.wallMs } };
  }
  return report;
}
