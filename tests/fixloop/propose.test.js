// P7 post-10, idea 2, slice 3: the proposer sends what it can send whole, refuses the rest, and makes exactly one model call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProposer, NO_MODEL_CODES, MAX_CHARS, MAX_FILE_CHARS, FIX_CALL_MS } from '../../packages/fixloop/propose.js';
import { NO_PROPOSER } from '../../packages/fixloop/loop.js';
import { TIMEOUT_REASON } from '../../packages/fixloop/propose.js';

/** The app's own parser, in the shape app.js:50 has: fenced file:PATH blocks. */
function parseFiles(text) {
  const out = [];
  const re = /```file:([^\n`]+)\n([\s\S]*?)\n```/g;
  let m;
  while ((m = re.exec(text))) {
    const path = m[1].trim().replace(/^\/+/, '');
    if (!path || ['__proto__', 'constructor', 'prototype'].includes(path)) continue;
    out.push({ path, content: m[2] });
  }
  return out;
}

/** A port that answers once and counts its calls. */
function port(answer) {
  const calls = [];
  return {
    calls,
    modelInvoke: async (call) => { calls.push(call); return typeof answer === 'function' ? answer(call) : answer; },
  };
}

const served = (content) => ({ state: 'served', content, code: null });
const failing = (ids) => ({ state: 'fail', failures: ids.map((id) => ({ id, message: `ERROR ${id} failed` })) });
const project = () => ({ 'index.html': '<html></html>', 'app.js': 'let a = 1;' });

test('fixloop: the proposer tells the model what a passing program must do, when the check said so', async () => {
  const p = port(served('```file:app.js\nlet a = 3;\n```'));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
  const stated = { ...failing(['ERROR the tunnel closed']), must: ['read the CONNECT request', 'relay both directions'] };
  await propose({ attempt: 1, result: stated });
  const intent = p.calls[0].intent;
  assert.ok(intent.includes('What a passing program must do:'), 'the requirements have their own heading');
  assert.ok(intent.includes('- read the CONNECT request'), 'each requirement is sent');
  assert.ok(intent.includes('- relay both directions'));
  assert.ok(intent.includes('What failed:'), 'the failure is still sent');
  assert.ok(intent.includes('--- app.js ---'), 'and the file it is asked to fix');
  // No statement from the check, no invented requirements: the prompt is what it was.
  const q = port(served('```file:app.js\nlet a = 4;\n```'));
  await createProposer({ modelInvoke: q.modelInvoke, parseFiles, files: project })({ attempt: 1, result: failing(['ERROR the tunnel closed']) });
  assert.equal(q.calls[0].intent.includes('must do'), false, 'nothing is invented when the check said nothing');
});

test('fixloop: the proposer makes exactly one model call, sends the files the failures name, and asks for file:PATH blocks', async () => {
  const p = port(served('here:\n```file:app.js\nlet a = 2;\n```'));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
  const out = await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
  assert.equal(p.calls.length, 1, 'one attempt is one model call');
  const intent = p.calls[0].intent;
  assert.ok(intent.includes('--- app.js ---'), 'the failing file is sent');
  assert.equal(intent.includes('--- index.html ---'), false, 'a file no failure names is not sent when some are named');
  assert.match(intent, /file:PATH/, 'the reply format is asked for');
  assert.deepEqual(out.patch.files, [{ path: 'app.js', content: 'let a = 2;' }]);
});

test('fixloop: when no failure names a file, the whole project is sent, and it is the project that is sent', async () => {
  const p = port(served('```file:index.html\n<html>ok</html>\n```'));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
  await propose({ attempt: 1, result: failing(['ERROR something broke']) });
  const intent = p.calls[0].intent;
  assert.ok(intent.includes('--- index.html ---') && intent.includes('--- app.js ---'));
});

test('fixloop: a file too large to send makes the proposal a refusal naming the cap, not a truncated file', async () => {
  const big = { 'index.html': 'x'.repeat(MAX_FILE_CHARS + 1) };
  const p = port(served('```file:index.html\nsmall\n```'));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: () => big });
  const out = await propose({ attempt: 1, result: failing(['ERROR index.html failed']) });
  assert.equal(out.refuse, true);
  assert.match(out.why, /index\.html/);
  assert.match(out.why, new RegExp(String(MAX_FILE_CHARS)), 'the cap is named');
  assert.equal(p.calls.length, 0, 'nothing was sent: a half file would be "fixed" by deleting the rest');
});

test('fixloop: a project that does not fit in one request is refused, with the cap in the reason', async () => {
  const many = {};
  for (let i = 0; i < 6; i += 1) many[`f${i}.js`] = 'y'.repeat(15_000);
  const p = port(served('```file:f0.js\nz\n```'));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: () => many });
  const out = await propose({ attempt: 1, result: failing(['ERROR nothing named']) });
  assert.equal(out.refuse, true);
  assert.match(out.why, new RegExp(String(MAX_CHARS)));
  assert.equal(p.calls.length, 0);
});

test('fixloop: a model answer with no file block is a refusal with its reason, not an error', async () => {
  const p = port(served('I would change line 3.'));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
  const out = await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
  assert.equal(out.refuse, true);
  assert.match(out.why, /no file block/);
});

test('fixloop: every no-model code becomes the translated no-model sentence, and a project refusal keeps its own reason', async () => {
  // A timeout is not a missing model. The port has a deadline and a real fix-sized call can outrun it; telling a person
  // "no model available" then is false in the one case they will most often see it.
  for (const code of NO_MODEL_CODES.filter((c) => c !== 'E_STREAM_TIMEOUT')) {
    const p = port({ state: 'unavailable', code, content: '' });
    const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
    const out = await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
    assert.equal(out.refuse, true, code);
    assert.equal(out.why, NO_PROPOSER, `${code} must read as "no model available to propose a fix"`);
  }
  {
    const p = port({ state: 'unavailable', code: 'E_STREAM_TIMEOUT', content: '' });
    const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
    const out = await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
    assert.equal(out.refuse, true);
    assert.notEqual(out.why, NO_PROPOSER, 'a timeout must not read as a missing model');
    assert.equal(out.why, TIMEOUT_REASON, 'a timeout gets its own reason');
  }
  // A code about the request or the project is not "no model": its own reason is kept, for the wrapper to carry.
  for (const code of ['E_CONTEXT_BUDGET', 'E_CANCELLED', 'E_EGRESS_DENIED', 'E_EMPTY_ANSWER']) {
    const p = port({ state: 'refused', code, content: '' });
    const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
    const out = await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
    assert.equal(out.refuse, true, code);
    assert.notEqual(out.why, NO_PROPOSER, `${code} is not a missing model`);
    assert.ok(out.why.includes(code), `${code} is named in the reason`);
  }
});

test('fixloop: a port that throws is an error the loop can report, not a refusal', async () => {
  const propose = createProposer({ modelInvoke: async () => { throw new Error('boom'); }, parseFiles, files: project });
  await assert.rejects(() => propose({ attempt: 1, result: failing(['ERROR app.js failed']) }), /the model call threw: boom/);
});

test('fixloop: a proposal that would carry a file above what the write path can hold is refused', async () => {
  const p = port(served(`\`\`\`file:app.js\n${'z'.repeat(MAX_FILE_CHARS + 1)}\n\`\`\``));
  const propose = createProposer({ modelInvoke: p.modelInvoke, parseFiles, files: project });
  const out = await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
  assert.equal(out.refuse, true);
  assert.match(out.why, /above the 20000/);
});

// A fix-sized call needs a fix-sized deadline. The port's default is two minutes, which a whole-file answer from a small local
// model outruns, and the loop then reads the timeout as "no model" - so the request itself has to carry the longer clock.
test('fixloop: the model call carries a deadline sized for a whole-file answer, not for a ping', async () => {
  const p2 = port(served('```file:app.js\nlet a = 2;\n```'));
  const propose = createProposer({ modelInvoke: p2.modelInvoke, parseFiles, files: project });
  await propose({ attempt: 1, result: failing(['ERROR app.js failed']) });
  assert.equal(p2.calls.length, 1);
  assert.equal(p2.calls[0].timeoutMs, FIX_CALL_MS, 'the call asks for the fix-sized deadline');
  assert.ok(FIX_CALL_MS >= 300000, 'a whole-file answer on a small local model takes minutes, not two');
});
