// Does a free model provider survive a task that needs many calls in a row?
//
// A row is not one reply: the model answers, a tool runs, the result goes back, and it answers again, ten or more times in
// the same conversation with the context growing each time. A provider that answers one call and then throttles, stalls or
// 503s is not a solution for that, however fast the first answer was. This probe measures exactly that shape: one
// conversation, N sequential calls, each one a real turn of the same task, with per-call latency and the provider's own
// error kept.
//
// It is provider-agnostic on purpose: any OpenAI-compatible chat-completions endpoint works, so the same numbers can be
// produced for two providers and compared. It prints CAP_ lines and exits non-zero unless every call came back.
//
//   CAPACITY_KEY=... node scripts/agent/capacity-probe.mjs --base-url https://api.groq.com/openai/v1/chat/completions --model openai/gpt-oss-120b --calls 10
//
// The key is read from the environment and never printed, logged or written.

const TASK = [
  'You are Forge, writing one Python file through tools.',
  'Reply with exactly one JSON object and nothing else: {"tool":"append_file","args":{"path":"vpn/socks5.py","content":"..."}}',
  'The file is a SOCKS5 server: standard library only, listens on 127.0.0.1:1080, accepts the no-auth method, implements',
  'CONNECT, forwards bytes both ways, one thread per connection. Write it in parts; each reply carries the next part.',
].join('\n');

const SYSTEM = 'You reply with exactly one JSON object and nothing else.';

export function makeTurn(n) {
  if (n === 0) return TASK;
  return 'Result of append_file: created vpn/socks5.py (part ' + n + ' accepted). Send part ' + (n + 1) + ' now.';
}

/**
 * Run `calls` sequential turns of one conversation and report what the provider did with each.
 * Stops at the first failed call: a provider that dies at call four is not a provider for this job, and the probe's
 * verdict has to say where it died rather than averaging it away.
 */
export async function runProbe({ baseUrl, model, key, calls = 10, timeoutMs = 120000, maxTokens = 1200, gapMs = 0, fetchImpl = fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const messages = [{ role: 'system', content: SYSTEM }];
  const results = [];
  let stoppedAt = null;
  for (let n = 1; n <= calls; n++) {
    if (n > 1 && gapMs > 0) await sleep(gapMs);
    messages.push({ role: 'user', content: makeTurn(n - 1) });
    const started = now();
    let status = 0;
    let text = '';
    let error = '';
    try {
      const r = await fetchImpl(baseUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature: 0 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = r.status;
      const raw = await r.text();
      try {
        const parsed = JSON.parse(raw);
        text = String((((parsed.choices || [])[0] || {}).message || {}).content || '');
        if (!text && parsed.error) error = String(parsed.error.message || parsed.error).slice(0, 200);
      } catch {
        error = raw.slice(0, 200) || 'no body';
      }
    } catch (e) {
      error = String((e && e.message) || e) + (e && e.cause && e.cause.code ? ' [' + e.cause.code + ']' : '');
    }
    const ms = now() - started;
    const ok = status === 200 && text.length > 0;
    results.push({ n, ms, status, chars: text.length, ok, error: error.slice(0, 200) });
    if (!ok) { stoppedAt = n; break; }
    messages.push({ role: 'assistant', content: text });
  }
  const okMs = results.filter((r) => r.ok).map((r) => r.ms).sort((a, b) => a - b);
  const at = (q) => (okMs.length ? okMs[Math.min(okMs.length - 1, Math.floor(q * okMs.length))] : 0);
  return {
    baseUrl, model, calls, ok: okMs.length, failed: results.length - okMs.length, stoppedAt,
    p50_ms: at(0.5), p95_ms: at(0.95), max_ms: okMs.length ? okMs[okMs.length - 1] : 0,
    errors: [...new Set(results.filter((r) => !r.ok).map((r) => (r.status ? 'HTTP ' + r.status : 'transport') + (r.error ? ': ' + r.error : '')))],
    results,
    passed: okMs.length === calls,
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith('capacity-probe.mjs');
if (isMain) {
  const args = process.argv.slice(2);
  const get = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const baseUrl = get('--base-url', 'https://api.groq.com/openai/v1/chat/completions');
  const model = get('--model', 'openai/gpt-oss-120b');
  const calls = Number(get('--calls', 10));
  const timeoutMs = Number(get('--timeout-ms', 120000));
  // A reasoning model spends output tokens thinking before it writes anything, so a cap that suits a plain model can end the
  // answer before it starts: measured 2026-12-15, gpt-oss-120b used 1003 of 1200 tokens on reasoning and was cut off.
  const maxTokens = Number(get('--max-tokens', 1200));
  // A tokens-per-minute limit throttles a burst of calls even when requests per minute are free, so a paced run is the honest
  // test of a provider whose row has to share one minute of tokens between several calls.
  const gapMs = Number(get('--gap-ms', 0));
  const key = process.env.CAPACITY_KEY || '';
  if (!key) {
    console.log('CAP_ERROR no key: set CAPACITY_KEY in the environment for this command');
    process.exit(2);
  }
  console.log('CAP_PROVIDER base=' + baseUrl + ' model=' + model + ' calls=' + calls + ' max_tokens=' + maxTokens + ' gap_ms=' + gapMs);
  const r = await runProbe({ baseUrl, model, key, calls, timeoutMs, maxTokens, gapMs });
  for (const x of r.results) console.log('CAP_' + x.n + ' ms=' + x.ms + ' status=' + x.status + ' chars=' + x.chars + (x.ok ? '' : ' error=' + x.error));
  console.log('CAP_RESULT ok=' + r.ok + ' fail=' + r.failed + ' stopped_at=' + (r.stoppedAt || 'none') + ' p50_ms=' + r.p50_ms + ' p95_ms=' + r.p95_ms + ' max_ms=' + r.max_ms);
  if (r.errors.length) console.log('CAP_ERRORS ' + r.errors.join(' | '));
  console.log('CAP_VERDICT ' + (r.passed ? 'PASS ' + calls + '/' + calls + ' sequential calls came back' : 'FAIL stopped at call ' + r.stoppedAt + ' of ' + calls));
  process.exit(r.passed ? 0 : 1);
}
