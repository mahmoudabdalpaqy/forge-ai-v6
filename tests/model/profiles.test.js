// P7 slice 4 (ADR-P7-04): profiles, the labelled estimate, the context budget and truncation detection.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateTokens, resolveProfile, planChatRequest, checkTruncation, checkModelIdentity, promptTokensFromUsage,
  CHARS_PER_TOKEN, MESSAGE_OVERHEAD_TOKENS, REQUEST_OVERHEAD_TOKENS, TRUNCATION_TOLERANCE, ESTIMATE_LABEL, PROFILE_TABLE, DEFAULT_PROFILE_ID,
} from '../../packages/model/profiles.js';
import { isResult } from '../../packages/model/contract.js';

const ascii = (n) => 'a'.repeat(n);

test('profiles: the prompt size is an ESTIMATE with the documented bands, never a tokenizer', () => {
  assert.equal(ESTIMATE_LABEL, 'estimate');
  assert.equal(CHARS_PER_TOKEN.latin, 3.6);
  assert.equal(CHARS_PER_TOKEN.cjk, 1.8);
  assert.equal(estimateTokens(''), REQUEST_OVERHEAD_TOKENS + MESSAGE_OVERHEAD_TOKENS, 'an empty message still costs its framing');
  assert.equal(estimateTokens(ascii(36)), REQUEST_OVERHEAD_TOKENS + MESSAGE_OVERHEAD_TOKENS + 10, '36 ASCII characters at 3.6 each');
  assert.ok(Number.isInteger(estimateTokens(ascii(37))), 'a whole number, rounded up, never a fraction');
  // Same character count, three scripts: CJK is densest, then other non-ASCII scripts, then Latin.
  const cjk = estimateTokens('漢'.repeat(13));
  const arabic = estimateTokens('مرحبا بالعالم');
  const latin = estimateTokens(ascii(13));
  assert.ok(cjk > arabic && arabic > latin, `cjk ${cjk} > other ${arabic} > latin ${latin}`);
  assert.throws(() => estimateTokens(42), /takes a string or a list of messages/);
});

test('profiles: every message pays its own overhead, so a list costs more than its text alone', () => {
  const one = estimateTokens([{ role: 'user', content: ascii(36) }]);
  const two = estimateTokens([{ role: 'system', content: '' }, { role: 'user', content: ascii(36) }]);
  assert.equal(two - one, MESSAGE_OVERHEAD_TOKENS, 'a second message adds its overhead even when empty');
  assert.equal(estimateTokens([{ role: 'user', content: ascii(36) }]), estimateTokens(ascii(36)), 'a bare string is counted as one message, because that is how it is sent');
});

test('profiles: a profile carries a provenance per field - measured, declared, or the named default table', () => {
  const fallback = resolveProfile({ modelId: 'mystery' });
  assert.equal(fallback.profileId, DEFAULT_PROFILE_ID);
  assert.deepEqual({ ...fallback.contextWindow }, { value: PROFILE_TABLE[DEFAULT_PROFILE_ID].contextWindow, source: 'default', table: DEFAULT_PROFILE_ID });
  assert.equal(fallback.contextWindow.source, 'default');
  assert.equal(fallback.maxOutput.source, 'default');
  assert.equal(fallback.tools.value, false, 'an undeclared capability is never upgraded to true');
  assert.equal(fallback.streaming.source, 'default');
  assert.equal(fallback.budget, fallback.contextWindow.value - fallback.maxOutput.value);

  const declared = resolveProfile({ modelId: 'mystery', capabilities: {
    contextWindow: { value: 32768, source: 'declared' },
    maxOutput: { value: 2048, source: 'declared' },
    tools: { value: true, source: 'declared' },
    streaming: { value: true, source: 'unverified' },
  } });
  assert.deepEqual({ value: declared.contextWindow.value, source: declared.contextWindow.source }, { value: 32768, source: 'declared' });
  assert.equal(declared.maxOutput.source, 'declared');
  assert.equal(declared.tools.value, true);
  assert.equal(declared.streaming.value, false, 'an unverified capability is not a declared one');
  assert.equal(declared.budget, 32768 - 2048);

  const measured = resolveProfile({ modelId: 'mystery', measured: { contextWindow: 8192 },
    capabilities: { contextWindow: { value: 32768, source: 'declared' } } });
  assert.equal(measured.contextWindow.value, 8192, 'what the runtime measured beats what the daemon declared');
  assert.equal(measured.contextWindow.source, 'measured');

  assert.throws(() => resolveProfile({ modelId: 'x', profileId: 'no-such-table' }), /unknown profile table entry/);
  assert.throws(() => resolveProfile({}), /model id is required/);
  // Slice 5, N1: a cap above three quarters of the window is clamped, and the clamp is recorded rather than hidden.
  const clamped = resolveProfile({ modelId: 'x', capabilities: { contextWindow: { value: 4096, source: 'declared' }, maxOutput: { value: 4000, source: 'declared' } } });
  assert.equal(clamped.maxOutput.value, 1024, 'the daemon cannot shrink the prompt budget to nothing');
  assert.equal(clamped.maxOutput.source, 'default');
  assert.deepEqual({ ...clamped.maxOutput.clampedFrom }, { value: 4000, source: 'declared' });
  assert.equal(clamped.budget, 3072);
  const normal = resolveProfile({ modelId: 'x', capabilities: { contextWindow: { value: 8192, source: 'declared' }, maxOutput: { value: 4096, source: 'declared' } } });
  assert.equal(normal.maxOutput.value, 4096, 'a normal declared cap is left exactly as declared');
  assert.equal(normal.maxOutput.source, 'declared');
  assert.throws(() => resolveProfile({ modelId: 'x', measured: { contextWindow: 1, maxOutput: 1 } }), /leaves no room for a prompt/);
});

test('profiles: the default output cap never eats more than a quarter of the context', () => {
  const small = resolveProfile({ modelId: 'x', capabilities: { contextWindow: { value: 2048, source: 'declared' } } });
  assert.equal(small.maxOutput.value, 512);
  assert.equal(small.maxOutput.source, 'default');
  assert.equal(small.budget, 1536);
});

test('profiles: the request body tells the daemon what context it may use, per adapter', () => {
  const profile = resolveProfile({ modelId: 'llama3:8b', capabilities: { contextWindow: { value: 8192, source: 'declared' } } });
  const ollama = planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(ollama.ok, true);
  assert.equal(ollama.estimateLabel, 'estimate');
  assert.equal(ollama.body.options.num_ctx, 8192, 'Ollama is told the context size instead of choosing');
  assert.equal(ollama.body.max_tokens, profile.maxOutput.value);
  assert.equal(ollama.body.model, 'llama3:8b');
  assert.equal(ollama.body.stream, false);
  const lm = planChatRequest({ profile, adapter: 'lmstudio', messages: [{ role: 'user', content: 'hello' }], stream: true });
  assert.equal('options' in lm.body, false, 'LM Studio takes the output cap only');
  assert.equal(lm.body.max_tokens, profile.maxOutput.value);
  assert.equal(lm.body.stream, true);
  const two = planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }] });
  assert.equal(two.body.messages.length, 2, 'no message is dropped to fit');
  assert.equal(two.body.messages[0].role, 'system');
  assert.throws(() => planChatRequest({ profile, adapter: 'gemini', messages: [] }), /adapter kind must be ollama or lmstudio/);
  assert.throws(() => planChatRequest({ profile, adapter: 'ollama', messages: [] }), /at least one message/);
  assert.throws(() => planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'wizard', content: 'x' }] }), /unknown message role/);
  assert.throws(() => planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'user', content: 42 }] }), /string content/);
});

test('profiles: a prompt over the budget is refused as E_CONTEXT_BUDGET before any request body exists, never truncated', () => {
  const profile = resolveProfile({ modelId: 'tight', measured: { contextWindow: 100, maxOutput: 50 } });
  assert.equal(profile.budget, 50);
  const fits = planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'user', content: ascii(152) }] });
  assert.equal(fits.estimate, 50, 'exactly at the budget');
  assert.equal(fits.ok, true);
  const over = planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'user', content: ascii(160) }] });
  assert.equal(over.state, 'refused');
  assert.equal(over.code, 'E_CONTEXT_BUDGET');
  assert.equal(over.estimate, 52);
  assert.equal(over.budget, 50);
  assert.equal('body' in over, false, 'nothing was built to send');
  assert.equal(isResult(over), true);
  assert.match(over.reason, /refuses rather than truncate/);
  assert.match(over.reason, /estimated 52 tokens/);
  // The runtime has no truncation path: the caller's messages come back untouched and the list is never cut.
  const messages = [{ role: 'user', content: ascii(400) }, { role: 'assistant', content: 'ok' }];
  const refused = planChatRequest({ profile, adapter: 'ollama', messages });
  assert.equal(refused.code, 'E_CONTEXT_BUDGET');
  assert.equal(messages[0].content.length, 400);
  assert.equal(messages.length, 2);
  assert.equal('body' in refused, false);
});

test('profiles: truncation is detected from the daemon prompt-token count beyond the 25% tolerance', () => {
  assert.equal(TRUNCATION_TOLERANCE, 0.25);
  assert.equal(checkTruncation({ estimate: 100, usage: { prompt_tokens: 130 } }).ok, true, 'an over-count is not truncation');
  const within = checkTruncation({ estimate: 100, usage: { prompt_tokens: 80 } });
  assert.equal(within.ok, true);
  assert.equal(within.checked, true);
  assert.equal(within.shortfall.toFixed(2), '0.20');
  assert.equal(checkTruncation({ estimate: 100, usage: { prompt_tokens: 75 } }).ok, true, 'exactly at the tolerance is inside it');
  const cut = checkTruncation({ estimate: 100, usage: { prompt_tokens: 70 } });
  assert.equal(cut.state, 'unverified', 'a truncated answer is never served');
  assert.equal(cut.code, 'E_TRUNCATED');
  assert.equal(isResult(cut), true);
  assert.equal(cut.reported, 70);
  assert.equal(cut.tolerance, 0.25);
  assert.match(cut.reason, /shortfall of 30%/);
  assert.match(cut.reason, /not presented as complete/);
  // Ollama reports the same fact under a different key.
  assert.equal(promptTokensFromUsage({ prompt_eval_count: 70 }), 70);
  assert.equal(checkTruncation({ estimate: 100, usage: { prompt_eval_count: 70 } }).code, 'E_TRUNCATED');
  assert.throws(() => checkTruncation({ usage: {} }), /estimate is required/);
});

test('profiles: a daemon that reports no prompt-token count yields E_NO_USAGE when the check was required', () => {
  const optional = checkTruncation({ estimate: 100, usage: null });
  assert.equal(optional.ok, true);
  assert.equal(optional.checked, false, 'unchecked is stated, not claimed as checked');
  const required = checkTruncation({ estimate: 100, usage: { completion_tokens: 12 }, required: true });
  assert.equal(required.state, 'unverified');
  assert.equal(required.code, 'E_NO_USAGE');
  assert.equal(isResult(required), true);
  assert.match(required.reason, /cannot be checked/);
});

test('profiles: a different model than the one requested is refused as E_MODEL_MISMATCH unless the profile declares the alias', () => {
  assert.equal(checkModelIdentity({ requestedModelId: 'qwen2.5', servedModelId: 'qwen2.5' }).ok, true);
  const alias = checkModelIdentity({ requestedModelId: 'qwen2.5', servedModelId: 'qwen2.5:7b-instruct', aliases: ['qwen2.5:7b-instruct'] });
  assert.equal(alias.ok, true);
  assert.equal(alias.alias, true);
  const other = checkModelIdentity({ requestedModelId: 'qwen2.5', servedModelId: 'llama3:8b', aliases: ['qwen2.5:7b-instruct'] });
  assert.equal(other.state, 'refused');
  assert.equal(other.code, 'E_MODEL_MISMATCH');
  assert.equal(other.requestedModelId, 'qwen2.5');
  assert.equal(other.servedModelId, 'llama3:8b');
  assert.equal(isResult(other), true);
  assert.match(other.reason, /asked for qwen2\.5, llama3:8b answered/);
  const nameless = checkModelIdentity({ requestedModelId: 'qwen2.5' });
  assert.equal(nameless.state, 'unverified', 'a daemon that answers without a model id cannot be called verified');
  assert.equal(nameless.code, 'E_NO_MODEL_ID');
  assert.equal(isResult(nameless), true);
  assert.equal(checkModelIdentity({ requestedModelId: 'qwen2.5', servedModelId: '   ' }).code, 'E_NO_MODEL_ID');
  assert.throws(() => checkModelIdentity({}), /requested model id is required/);
});

test('profiles: a usage count is a real number or it is nothing - null, empty, false and an array are never zero', () => {
  for (const value of [null, '', false, [], {}, '12', undefined]) {
    assert.equal(promptTokensFromUsage({ prompt_tokens: value }), null, `${JSON.stringify(value)} is not a count`);
  }
  assert.equal(promptTokensFromUsage({ prompt_tokens: 0 }), 0, 'a reported zero IS a count');
  assert.equal(promptTokensFromUsage({ prompt_eval_count: 0 }), 0);
  assert.equal(promptTokensFromUsage({ prompt_tokens: 512 }), 512);
  // A daemon that says nothing must not be read as "processed 0 tokens": that would tell the user their prompt was cut.
  const silent = checkTruncation({ estimate: 100, usage: { prompt_tokens: null }, required: true });
  assert.equal(silent.state, 'unverified');
  assert.equal(silent.code, 'E_NO_USAGE');
  assert.equal(checkTruncation({ estimate: 100, usage: { prompt_tokens: null } }).checked, false);
  // A real zero means everything was cut.
  const zero = checkTruncation({ estimate: 100, usage: { prompt_tokens: 0 } });
  assert.equal(zero.state, 'unverified');
  assert.equal(zero.code, 'E_TRUNCATED');
  assert.equal(zero.reported, 0);
});

test('profiles: a prompt that filled the context window is E_TRUNCATED even when the estimate said it fitted', () => {
  // 5000 emoji estimate to 2280 tokens (the 2.2 band), the plan admits it under a 3072 budget, and the daemon cuts at
  // its own 4096 window: the estimate-based shortfall is negative, so only the window can catch it.
  const emojiPrompt = '😀'.repeat(5000);
  assert.equal(estimateTokens(emojiPrompt), 2280, 'the astral band under-counts emoji, which is why the window check exists');
  const profile = resolveProfile({ modelId: 'qwen2.5', capabilities: { contextWindow: { value: 4096, source: 'declared' } } });
  assert.equal(planChatRequest({ profile, adapter: 'ollama', messages: [{ role: 'user', content: emojiPrompt }] }).ok, true);
  const cut = checkTruncation({ estimate: 2280, usage: { prompt_tokens: 4096 }, contextWindow: profile.contextWindow.value });
  assert.equal(cut.state, 'unverified');
  assert.equal(cut.code, 'E_TRUNCATED');
  assert.equal(cut.contextWindow, 4096);
  assert.match(cut.reason, /filled the window/);
  assert.equal(cut.checked, undefined, 'a filled window is never reported as checked-and-clean');
  // One token below the window with the same estimate is the ordinary case: no cut can be inferred from the window.
  const below = checkTruncation({ estimate: 2280, usage: { prompt_tokens: 4095 }, contextWindow: 4096 });
  assert.equal(below.ok, true);
  assert.equal(below.checked, true);
  // Without a window the old behaviour stands: an over-count is never truncation.
  assert.equal(checkTruncation({ estimate: 2280, usage: { prompt_tokens: 4096 } }).ok, true);
  assert.equal(checkTruncation({ estimate: 2280, usage: { prompt_tokens: 4096 }, contextWindow: 'x' }).ok, true);
});

test('profiles: planChatRequest needs numeric values on the profile, not truthy ones', () => {
  const messages = [{ role: 'user', content: 'hello' }];
  const handBuilt = { modelId: 'm', contextWindow: 4096, maxOutput: 1024 };
  assert.throws(() => planChatRequest({ profile: handBuilt, adapter: 'ollama', messages }), /resolved profile is required/);
  assert.throws(() => planChatRequest({ profile: { modelId: 'm', contextWindow: { value: 0 }, maxOutput: { value: 1024 } }, adapter: 'ollama', messages }), /positive numeric value/);
  assert.throws(() => planChatRequest({ profile: { modelId: 'm', contextWindow: { value: '4096' }, maxOutput: { value: 1024 } }, adapter: 'ollama', messages }), /positive numeric value/);
  assert.throws(() => planChatRequest({ profile: { contextWindow: { value: 4096 }, maxOutput: { value: 1024 } }, adapter: 'ollama', messages }), /resolved profile is required/);
  // A real resolved profile still sends both numbers explicitly.
  const profile = resolveProfile({ modelId: 'm', measured: { contextWindow: 4096, maxOutput: 512 } });
  const planned = planChatRequest({ profile, adapter: 'ollama', messages });
  assert.equal(planned.body.options.num_ctx, 4096);
  assert.equal(planned.body.max_tokens, 512);
});

test('profiles: the estimate bands are pinned per script, astral symbols included', () => {
  assert.equal(CHARS_PER_TOKEN.other, 2.2, 'the third band is a pinned number, not a preference');
  assert.equal(estimateTokens('م'.repeat(22)), REQUEST_OVERHEAD_TOKENS + MESSAGE_OVERHEAD_TOKENS + 10, '22 non-ASCII, non-CJK characters at 2.2 each');
  // 18 characters, because at 9 the CJK band and the other band round to the same number and the pin would be blind.
  assert.equal(estimateTokens('한'.repeat(18)), estimateTokens('漢'.repeat(18)), 'Hangul is in the CJK band, with Han');
  assert.equal(estimateTokens('한'.repeat(18)), REQUEST_OVERHEAD_TOKENS + MESSAGE_OVERHEAD_TOKENS + 10);
  assert.ok(estimateTokens('한'.repeat(18)) > estimateTokens('م'.repeat(18)), 'denser than the other band: fewer characters per token means more tokens');
  assert.equal(estimateTokens('😀'.repeat(5)), REQUEST_OVERHEAD_TOKENS + MESSAGE_OVERHEAD_TOKENS + 3, 'astral symbols fall in the other band - a known under-count the window check catches');
});

test('profiles: a capability flag is declared only for a declared boolean', () => {
  const yes = resolveProfile({ modelId: 'm', capabilities: { tools: { value: 'yes', source: 'declared' }, streaming: { value: 1, source: 'declared' } } });
  assert.equal(yes.tools.value, false, 'a non-boolean declaration is not a declaration');
  assert.equal(yes.tools.source, 'default');
  assert.equal(yes.streaming.value, false);
  assert.equal(yes.streaming.source, 'default');
  const real = resolveProfile({ modelId: 'm', capabilities: { tools: { value: true, source: 'declared' }, streaming: { value: false, source: 'declared' } } });
  assert.equal(real.tools.value, true);
  assert.equal(real.tools.source, 'declared');
  assert.equal(real.streaming.value, false);
  assert.equal(real.streaming.source, 'declared', 'a declared false is still a declaration');
});
