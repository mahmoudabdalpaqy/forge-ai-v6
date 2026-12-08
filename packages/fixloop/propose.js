// P7 post-10, idea 2, slice 3: the proposer. One attempt = ONE model call through the page's own port, asking for complete
// files in the `file:PATH` blocks the app already parses. It sends what it can send whole and REFUSES the rest: a model that
// never saw a file would rewrite it from its own guess, which is worse than stopping.
//
// What this proves: the payload is bounded and named, a file that does not fit is a refusal rather than a truncated body, a
// no-model code becomes the translated no-model sentence, and a reply without a file block is a refusal and not an error.
// What this does NOT prove: that the proposal is good.

import { NO_PROPOSER } from './loop.js';
import { failingUnits } from './digest.js';
import { MAX_MUST } from './check-result.js';

/** The payload cap for one proposal, in characters of file bodies. */
export const MAX_CHARS = 70_000;
/** A single file the write path can carry: the tool registry refuses a string argument longer than 20,000 characters
 * (`core/forge-tools.js` checkArgs), so a file above this could never be written and must not be proposed. */
export const MAX_FILE_CHARS = 20_000;
/** Failing lines sent to the model, and the length of each: a prompt is not a log file. */
export const MAX_LINES = 5;
export const MAX_LINE_CHARS = 300;

/**
 * How long a fix-sized call may take. A whole-file answer from a small local model runs into minutes: measured on a CI runner,
 * a 2960-character prompt was still unanswered at the port's 120 s default, three times out of three. Eight minutes is a
 * starting value sized for a full-file answer, and it is the deadline the request itself carries so no other call waits that long.
 */
export const FIX_CALL_MS = 480000;

/** The codes that mean "there is no model to propose a fix", from packages/model/contract.js CODES. */
// A timed-out call is not a missing model: the port has a deadline (packages/model/gateway.js) and a fix-sized prompt on a
// local model can outrun it. It gets its own reason so the sentence a person reads says what actually happened.
export const TIMEOUT_REASON = 'the fix attempt timed out before the model answered';

export const NO_MODEL_CODES = Object.freeze([
  'E_NO_LOCAL_MODEL', 'E_NON_LOOPBACK', 'E_CLOUD_DISABLED', 'E_ONLINE_HOST_REFUSED',
  'E_DAEMON_UNREACHABLE', 'E_HEALTH_FAILED', 'E_CORS', 'E_STREAM_TIMEOUT', 'E_ONLINE_UNAVAILABLE',
]);

const refuse = (why) => ({ refuse: true, why });

/** The failing lines, shortest useful form. */
function failingLines(result) {
  return failingUnits(result).map((u) => `${u.id}: ${u.line}`.slice(0, MAX_LINE_CHARS)).slice(0, MAX_LINES);
}

/** The files a failing line names, when it names one of the project's own. */
function namedFiles(lines, paths) {
  const found = [];
  for (const line of lines) for (const p of paths) if (line.includes(p) && !found.includes(p)) found.push(p);
  return found;
}

/**
 * @param {{modelInvoke: Function, parseFiles: Function, files: () => Record<string, string>, maxChars?: number,
 *   maxFileChars?: number, now?: Function}} input
 * @returns {(req: {digest?: string, attempt?: number, result?: any}) => Promise<any>}
 */
export function createProposer(input) {
  const i = /** @type {any} */ (input || {});
  if (typeof i.modelInvoke !== 'function') throw new Error('fixloop proposer: the model port is required');
  if (typeof i.parseFiles !== 'function') throw new Error('fixloop proposer: the file-block parser is required');
  if (typeof i.files !== 'function') throw new Error('fixloop proposer: a project reader is required');
  const maxChars = Number.isInteger(i.maxChars) && i.maxChars > 0 ? i.maxChars : MAX_CHARS;
  const maxFileChars = Number.isInteger(i.maxFileChars) && i.maxFileChars > 0 ? i.maxFileChars : MAX_FILE_CHARS;

  return async function propose(req) {
    const r = /** @type {any} */ (req || {});
    const project = i.files() || {};
    const paths = Object.keys(project);
    const lines = failingLines(r.result);
    // What the check said a passing program has to do, when it said anything. The model is told the failure; without this it is
    // never told the job, which is how a 7b repaired a handshake and left the tunnel unbuilt (#24-#26).
    const must = r.result && Array.isArray(r.result.must)
      ? r.result.must.filter((x) => typeof x === 'string' && x.trim() !== '').slice(0, MAX_MUST)
      : [];
    // The files the failures name, or the whole project when they name none: the model needs the code it is asked to fix.
    const named = namedFiles(lines, paths);
    const chosen = named.length ? named : paths;
    const blocks = [];
    let total = 0;
    for (const p of chosen) {
      const body = typeof project[p] === 'string' ? project[p] : '';
      if (body.length > maxFileChars) {
        return refuse(`the file ${p} is ${body.length} characters and cannot be sent (the limit is ${maxFileChars}), so no fix was proposed`);
      }
      const block = `\n--- ${p} ---\n${body}\n`;
      if (total + block.length > maxChars) {
        return refuse(`${named.length ? 'the files the errors name' : 'the project'} do not fit in one request (${total + block.length} characters, the limit is ${maxChars}), so no fix was proposed`);
      }
      blocks.push(block);
      total += block.length;
    }
    const intent = [
      'Fix the failing checks in this project. Change only what is needed.',
      '',
      'What failed:',
      lines.length ? lines.join('\n') : '(the check reported a failure without naming a unit)',
      ...(must.length ? ['', 'What a passing program must do:', must.map((m) => `- ${m}`).join('\n')] : []),
      '',
      'Reply with the COMPLETE corrected files, each in a fenced block whose info string is file:PATH, like:',
      '```file:index.html',
      '...the whole file...',
      '```',
      'Send only the files you changed. Do not describe the change without sending the file.',
      '',
      `Project files:${blocks.join('')}`,
    ].join('\n');

    let answer;
    try {
      answer = await i.modelInvoke({ intent, timeoutMs: FIX_CALL_MS });
    } catch (e) {
      // A thrown call is a broken port, not a missing model: the loop reports it as an error, as in slice 1.
      throw new Error(`the model call threw: ${e && e.message ? e.message : String(e)}`);
    }
    const state = answer && answer.state;
    if (state !== 'served') {
      const code = answer && answer.code ? String(answer.code) : '';
      // "No model can propose" has its own translated sentence; anything else keeps its own reason inside the wrapper.
      // Before the no-model list: E_STREAM_TIMEOUT is in that list, and it is the one code there that means "too slow", not
      // "not there".
      if (code === 'E_STREAM_TIMEOUT') return refuse(TIMEOUT_REASON);
      if (NO_MODEL_CODES.includes(code)) return refuse(NO_PROPOSER);
      return refuse(`the model did not answer${code ? ` (${code})` : ''}`);
    }
    const content = typeof answer.content === 'string' ? answer.content : '';
    const files = i.parseFiles(content);
    if (!Array.isArray(files) || !files.length) return refuse('nothing usable came back: the answer had no file block');
    for (const f of files) {
      if (!f || typeof f.path !== 'string' || !f.path) return refuse('the answer named a file with no path');
      if (typeof f.content !== 'string') return refuse(`the answer gave no text for ${f.path}`);
      if (f.content.length > maxFileChars) return refuse(`the answer rewrote ${f.path} with ${f.content.length} characters, above the ${maxFileChars} a file can carry`);
    }
    return { patch: { files: files.map((f) => ({ path: f.path, content: f.content })) } };
  };
}
