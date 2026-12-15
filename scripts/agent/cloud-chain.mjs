// Two free providers behind one model function, so a row can start on one and finish on the other without dying in between.
//
// The order is the caller's: the first provider is primary. When it throws, the next one takes over from that call onwards and
// the switch is recorded with the reason, because a row that succeeded on two providers is not the same result as a row that
// succeeded on one, and the record has to be able to say which it was.
//
// It never hides the failure: if the last provider throws too, that error is what the caller sees.
export function makeCloudChain(providers = []) {
  const list = (providers || []).filter((p) => p && typeof p.fn === 'function');
  if (!list.length) throw new Error('a cloud chain needs at least one provider');
  let active = 0;
  let calls = 0;
  const switches = [];

  const fn = async (messages) => {
    calls += 1;
    let lastError = null;
    for (let i = active; i < list.length; i++) {
      try {
        const text = await list[i].fn(messages);
        if (i !== active) {
          // The move already happened on the failed call; this call just confirms the new provider is answering.
          active = i;
        }
        return text;
      } catch (e) {
        lastError = e;
        const next = list[i + 1];
        if (!next) throw e;
        switches.push({
          from: list[i].name,
          to: next.name,
          at_call: calls,
          reason: String((e && e.message) || e).slice(0, 300),
        });
        active = i + 1;
      }
    }
    throw lastError || new Error('the cloud chain had nothing to try');
  };

  fn.provider = () => (list[active] && list[active].name) || null;
  fn.model = () => {
    const p = list[active];
    return (p && typeof p.fn.model === 'function' && p.fn.model()) || null;
  };
  fn.switches = () => switches.slice();
  fn.changed = () => switches.length > 0;
  fn.lastFinish = () => {
    const p = list[active];
    return (p && typeof p.fn.lastFinish === 'function' && p.fn.lastFinish()) || 'UNKNOWN';
  };
  // What the run cost across every provider that served it, so a row that changed providers still reports one total.
  fn.usage = () => {
    const merged = { calls: 0, prompt_tokens: 0, output_tokens: 0, thinking_tokens: 0, total_tokens: 0, retries: 0, waited_ms: 0, finish_reasons: {}, providers: {} };
    for (const p of list) {
      if (typeof p.fn.usage !== 'function') continue;
      const u = p.fn.usage() || {};
      for (const k of ['calls', 'prompt_tokens', 'output_tokens', 'thinking_tokens', 'total_tokens', 'retries', 'waited_ms']) merged[k] += Number(u[k] || 0);
      for (const [k, v] of Object.entries(u.finish_reasons || {})) merged.finish_reasons[k] = (merged.finish_reasons[k] || 0) + v;
      merged.providers[p.name] = { calls: u.calls || 0, prompt_tokens: u.prompt_tokens || 0, output_tokens: u.output_tokens || 0 };
    }
    return merged;
  };
  return fn;
}
