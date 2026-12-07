// How long a provider gets before it counts as stuck, and whether it is fair to stop using it for a while.
//
// The hazard this pins: one 30 s watchdog served every provider. A hosted API that says nothing in 30 s is stuck, but a
// model on the user's own PC has to be read into RAM first - 33.5 s for qwen2.5-coder:7b on the 8 GB two-core Windows
// runner, longer on a cold start. The watchdog aborted a healthy local answer, the failure was recorded as a 504,
// cool() benched the provider for 120 s, the chain emptied, and the chat showed "All providers/models are capped. Your
// message is queued." A free model on his own machine has no cap, so that sentence was false and it hid the real cause.
//
// The wiring checks at the end are on source text on purpose: app.js and app3.js are page scripts that cannot be
// imported here, so the test states which helper each one must call and which inline fallback it must keep for the case
// where the core bundle is missing from the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LOCAL_KINDS,
  isLocalKind,
  firstTokenMs,
  stallMs,
  coolSecondsFor,
  stopAfterLocalFailure,
  waitNote,
} from '../../packages/tool-runtime/provider-timing.js';

const app = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
const app3 = readFileSync(new URL('../../app3.js', import.meta.url), 'utf8');
const entry = readFileSync(new URL('../../packages/tool-runtime/browser-entry.js', import.meta.url), 'utf8');

test('a model on his own PC gets minutes for the first token, a hosted API keeps 30 s', () => {
  assert.deepEqual(LOCAL_KINDS, ['ollama', 'lmstudio']);
  assert.equal(firstTokenMs('ollama'), 180000, '7b took 33.5 s to first token on the runner; 30 s killed it');
  assert.equal(firstTokenMs('lmstudio'), 180000);
  assert.equal(firstTokenMs('gemini'), 30000);
  assert.equal(firstTokenMs('openrouter'), 30000);
  assert.equal(firstTokenMs('OLLAMA'), 180000, 'the kind is matched case-insensitively');
  assert.equal(firstTokenMs('ollama', 5000), 5000, 'an explicit override wins, as FORGE_FIRST_MS did in V5');
  assert.equal(firstTokenMs('gemini', 0), 30000, 'a zero or nonsense override is ignored, not waited on');
  assert.equal(firstTokenMs('gemini', 'abc'), 30000);
});

test('silence mid-answer is tolerated longer for a local model, which can pause between tokens on a weak CPU', () => {
  assert.equal(stallMs('ollama'), 180000, 'the runner streamed 5 letters in ~70 s; 60 s of silence still cut a live stream');
  assert.equal(stallMs('lmstudio'), 180000);
  assert.equal(stallMs('gemini'), 25000);
  assert.equal(stallMs('groq', 5000), 5000);
  assert.equal(stallMs('groq', -1), 25000);
});

test('a local provider is never benched: no quota to hit, so the error is shown instead', () => {
  assert.equal(coolSecondsFor('ollama', 504), 0);
  assert.equal(coolSecondsFor('ollama', 0), 0, 'Ollama not running is an error to show, not a cap');
  assert.equal(coolSecondsFor('ollama', 429), 0);
  assert.equal(coolSecondsFor('lmstudio', 401), 0);
});

test('every other provider keeps the V5 bench rule', () => {
  assert.equal(coolSecondsFor('gemini', 429), 60);
  assert.equal(coolSecondsFor('gemini', 429, 0, 'daily quota reached'), 3600);
  assert.equal(coolSecondsFor('gemini', 429, 99999), 7200, 'a retry-after is honoured but capped at two hours');
  assert.equal(coolSecondsFor('gemini', 402, 0, 'payment required'), 60);
  assert.equal(coolSecondsFor('gemini', 500), 120);
  assert.equal(coolSecondsFor('gemini', 0), 120);
  assert.equal(coolSecondsFor('gemini', 401), 86400);
  assert.equal(coolSecondsFor('gemini', 403), 86400);
  assert.equal(coolSecondsFor('gemini', 400), 300);
});

test('a failed local model that is the only candidate ends the attempt', () => {
  assert.equal(stopAfterLocalFailure('ollama', 1), true);
  assert.equal(stopAfterLocalFailure('ollama', 2), false, 'with a second model there is somewhere to switch to');
  assert.equal(stopAfterLocalFailure('gemini', 1), false, 'a hosted API keeps the V5 retry-and-queue behaviour');
});

test('the wait line never promises a switch that cannot happen', () => {
  const localOnly = waitNote('ollama', false, 12, 180, 'Ollama · qwen2.5-coder:7b');
  assert.doesNotMatch(localOnly, /next model/, 'there is no next model, so the line must not offer one');
  assert.match(localOnly, /loading into memory/);
  assert.match(localOnly, /12s/);

  const localWithNext = waitNote('ollama', true, 3, 180, 'x');
  assert.match(localWithNext, /next model/);
  assert.match(localWithNext, /180s/, 'the switch window is the real local window, not the 30 s hosted one');

  const cloudOnly = waitNote('gemini', false, 3, 30, 'x');
  assert.doesNotMatch(cloudOnly, /next model/);
  assert.match(cloudOnly, /Tap Stop/);

  const cloudWithNext = waitNote('gemini', true, 3, 30, 'x');
  assert.match(cloudWithNext, /next model/);
  assert.match(cloudWithNext, /30s/);
});

test('the page arms the watchdog through the kind-aware helper, and keeps the rule if the bundle is missing', () => {
  assert.match(app, /arm\(firstMsFor\(e\.kind\)\)/, 'the first-token arm must be kind-aware');
  assert.match(app, /arm\(got\?stallMsFor\(e\.kind\):firstMsFor\(e\.kind\)\)/, 'the mid-answer rearm must be kind-aware');
  assert.match(app, /LOCALK\(k\)\?180000:FIRST_MS\(\)/, 'the inline fallback must keep the local window when ForgeToolRuntime is absent');
  assert.match(app, /LOCALK\(k\)\?180000:STALL_MS\(\)/);
  assert.match(app, /firstTokenMs/, 'and must read the shared rule from the runtime');
  assert.match(app, /stallMs/);
});

test('cool() asks the runtime, and refuses to bench a local provider', () => {
  assert.match(app, /coolSecondsFor/, 'cool() must not keep its own copy of the bench rule');
  assert.match(app, /if\(LOCALK\(e\.kind\)\)return 0/, 'the inline fallback must never bench a local provider');
  assert.match(app, /if\(!s\)\{e\.until=0;/, 'a zero bench must clear any earlier bench instead of leaving it in place');
});

test('the chat stops on a local-only failure instead of queueing it, and its wait line comes from waitNote', () => {
  assert.match(app3, /stopAfterLocalFailure/, 'app3 must ask the runtime whether to stop');
  assert.match(app3, /stopLocal\(e\.kind,L\.length\)/);
  assert.match(app3, /waitNote/, 'the tick line must come from waitNote');
  assert.doesNotMatch(app3, /after \$\{Math\.round\(FIRST_MS\(\)\/1000\)\}s/, 'the hardcoded 30 s promise must be gone');
});

test('every helper the page reads from the runtime root is actually put there', () => {
  const line = entry.split('\n').find((l) => l.includes('root.ForgeToolRuntime = Object.freeze({'));
  assert.ok(line, 'browser-entry.js no longer assigns root.ForgeToolRuntime = Object.freeze({...})');
  for (const name of ['isLocalKind', 'firstTokenMs', 'stallMs', 'coolSecondsFor', 'stopAfterLocalFailure', 'waitNote']) {
    assert.ok(line.includes(name), `browser-entry.js must put ${name} on the runtime root`);
  }
});

// A model that has to be read off the disk before it answers takes longer the bigger it is. The 180 s local wait was set
// from a 7B model measured at 33.5 s; a 20 GB model on the same disk gets more room instead of being called a hang.
test('a bigger local model gets a longer first-token wait, and a small one keeps the old one', async () => {
  const { localFirstTokenMs } = await import('../../packages/tool-runtime/provider-timing.js');
  assert.equal(localFirstTokenMs(4), 180000);
  assert.equal(localFirstTokenMs(9), 210000);
  assert.equal(localFirstTokenMs(19), 510000);
  assert.equal(localFirstTokenMs(60), 900000, 'the wait is capped so a dead daemon is still noticed');
  assert.equal(localFirstTokenMs(null), 180000);
});
