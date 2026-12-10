// The gate called after an execution, with its result shown in the page. The gate itself is packages/quality/gate.js and its
// sentences are packages/quality/gate-line.js; neither is changed here. What this adds is the caller: something has to run
// after the work and say what the gate could and could not establish, in the words a person reads.
//
// The rule it keeps: no line says the site works unless a runner actually ran it and came back with no errors. A probe that
// does not apply, or a probe that applies with no runner connected, is a stated gap and never a pass - the same shape as the
// refusals elsewhere in the app, because "nothing could be run" is the honest answer, not "syntax checked only" when not even
// that happened.
import { probePlan } from './probe.js';
import { gateLine } from './gate-line.js';

const SENTENCES = Object.freeze({
  // Short on the card: the reason belongs in the returned object (plan.reason), not in the sentence a person reads.
  'en:none': () => 'Gate: nothing could be run for these files, so nothing here says the site works.',
  'en:unavailable': () => 'Gate: these files could be run, but no runner is connected in this page, so nothing here says the site works.',
  'ar:none': () => 'الفحص: لا شيء قابل للتشغيل في هذه الملفات، فلا شيء هنا يقول إن الموقع يعمل.',
  'ar:unavailable': () => 'الفحص: هذه الملفات قابلة للتشغيل، لكن لا يوجد مشغّل موصول في هذه الصفحة، فلا شيء هنا يقول إن الموقع يعمل.',
});

/**
 * What the page gate's runner hands back: the errors it found and whether it actually ran.
 * @typedef {{errs?: unknown[], ran?: 'runtime'|'none'}} GateRun
 * What the gate needs from the page: something that can run the plan, and the language to answer in.
 * @typedef {{runner?: (plan: any) => Promise<GateRun>|GateRun, lang?: string}} PageGateDeps
 */
/**
 * Run the gate's probe decision over the current files and say what it established.
 * @param {Record<string, string>} files the live file map
 * @param {PageGateDeps} [deps]
 * @returns {Promise<{state: 'ran'|'none'|'unavailable'|'error', line: string, reason?: string, plan?: any, gate?: any}>}
 */
export async function pageGate(files, deps = {}) {
  const lang = deps && deps.lang === 'ar' ? 'ar' : 'en';
  const map = files && typeof files === 'object' ? files : {};
  let plan;
  try {
    plan = probePlan(map);
  } catch (e) {
    return { state: 'error', line: SENTENCES[`${lang}:none`](), reason: String((e && e.message) || e) };
  }
  if (!plan || plan.applies !== true) {
    return { state: 'none', line: SENTENCES[`${lang}:none`](), plan, reason: (plan && plan.reason) || '' };
  }
  if (typeof deps.runner !== 'function') {
    return { state: 'unavailable', line: SENTENCES[`${lang}:unavailable`](), plan };
  }
  let outcome;
  try {
    outcome = await deps.runner(plan);
  } catch (e) {
    return { state: 'error', line: SENTENCES[`${lang}:none`](), plan, reason: String((e && e.message) || e) };
  }
  // gateLine is the gate's own sentence, used exactly as it is: it has three true forms and no fourth.
  const line = gateLine({ errs: Array.isArray(outcome && outcome.errs) ? outcome.errs : [], ran: outcome && outcome.ran });
  const state = outcome && outcome.ran === 'runtime' && !(Array.isArray(outcome.errs) && outcome.errs.length) ? 'ran' : 'none';
  return { state, line, plan, gate: outcome };
}
