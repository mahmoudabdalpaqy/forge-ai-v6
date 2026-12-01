// P7 post-10, idea 4, slice 1: the approval preset, and the pure rule that decides one call before it runs.
// What this proves: three named presets with exact, testable meanings; a decision for every call with the rule that produced it;
// a spending floor no preset and no setting can lift; a project-write boundary that fails closed; and a trail entry for every
// call a preset allows without asking. What this does NOT prove: that a tool tells the truth about what it spends, that a
// record's host list is complete, or that a path the desktop helper resolves is the path judged here. Nothing in this module
// runs a tool, calls a provider, uses a key, reads a setting store or touches the network: it is a function of its arguments.

import { ONLINE_PROVIDER_HOSTS } from '../model/online-transport.js';

/** The presets, loosest last. A name outside this list is not a preset. */
export const PRESETS = Object.freeze(['ask-all', 'safe-auto', 'full-auto']);
/** What V5 does today: every call that is not a plain local read asks. A fresh profile starts here, and so does a profile that
 * was never asked, so "no preset chosen" and "ask me" are the same state. */
export const DEFAULT_PRESET = 'ask-all';
/** The tool tiers that run on the user's own computer through the desktop helper. A preset never authorises these: the helper
 * asks before every command, and that is the point of it. */
export const HELPER_TIERS = Object.freeze(['pc', 'desktop', 'helper']);

/**
 * Hosts a call may never reach under any preset, whatever a record says about itself. This is the SECOND net: the first is
 * `record.spends`, which the tool's own definition declares. This list exists for the record that forgot to mark itself, and it
 * is pinned to the model port's own fixed provider set, so adding a provider host there without adding it here fails a test
 * instead of quietly widening what a preset may reach.
 */
export const PAID_HOSTS = Object.freeze([...new Set([
  ...ONLINE_PROVIDER_HOSTS,
  // Paid model APIs the app does not use today. Named so a record that carries one is refused even unmarked.
  'api.openai.com', 'api.anthropic.com', 'openai.azure.com',
  // Payment providers, for the same reason.
  'api.stripe.com', 'checkout.stripe.com', 'api.paypal.com', 'www.paypal.com',
])].sort());

/**
 * @param {'allow'|'ask'|'deny'} decision
 * @param {string} why
 * @param {string} preset
 * @returns {{decision: 'allow'|'ask'|'deny', why: string, preset: string}}
 */
function verdict(decision, why, preset) {
  /** @type {{decision: 'allow'|'ask'|'deny', why: string, preset: string}} */
  const answer = { decision, why, preset };
  return Object.freeze(answer);
}

/** @param {unknown} v @returns {string[]} */
function hostList(v) {
  return (Array.isArray(v) ? v : []).filter((h) => typeof h === 'string' && h).map((h) => h.toLowerCase());
}

/** @param {any} record */
function recordHosts(record) {
  const egress = record && record.egress && typeof record.egress === 'object' ? record.egress : {};
  return hostList(egress.hosts);
}

/**
 * The project-write boundary, resolved rather than felt. V5's own files are a flat map whose keys ARE project-relative paths, so
 * a key is judged by normalising it: `.` segments drop, `..` pops, and anything that pops past the root, starts at the root, or
 * carries a drive letter or a UNC prefix is outside. A path that cannot be normalised at all is refused, not guessed at.
 * @param {unknown} raw
 * @returns {{ok: true, path: string} | {ok: false, why: 'outside'|'unresolvable'}}
 */
export function resolveProjectPath(raw) {
  if (typeof raw !== 'string') return Object.freeze({ ok: false, why: 'unresolvable' });
  const text = raw.trim();
  if (!text) return Object.freeze({ ok: false, why: 'unresolvable' });
  // A NUL byte or any other control character is not a path anyone typed on purpose, and a filesystem may truncate at it.
  if (/[\u0000-\u001f\u007f]/.test(text)) return Object.freeze({ ok: false, why: 'unresolvable' });
  const slashed = text.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(slashed) || slashed.startsWith('//')) return Object.freeze({ ok: false, why: 'outside' });
  if (slashed.startsWith('/')) return Object.freeze({ ok: false, why: 'outside' });
  const parts = [];
  for (const seg of slashed.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return Object.freeze({ ok: false, why: 'outside' });
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  if (!parts.length) return Object.freeze({ ok: false, why: 'unresolvable' });
  return Object.freeze({ ok: true, path: parts.join('/') });
}

/**
 * One call, decided. Order matters and is the whole design:
 *  1. money, before any preset is read;
 *  2. the record's own limits (hosts it does not name, its kill switch, a helper command);
 *  3. the preset, which may replace an ASK with an ALLOW and may never turn a DENY into anything else.
 * @param {{record?: any, call?: any, preset?: string}} input
 */
export function decide(input) {
  const i = /** @type {any} */ (input || {});
  const record = i.record && typeof i.record === 'object' ? i.record : null;
  const call = i.call && typeof i.call === 'object' ? i.call : {};
  const preset = PRESETS.includes(i.preset) ? i.preset : DEFAULT_PRESET;

  // No record, no call: an unrecorded tool is refused under every preset. The guarded run path refuses it too; this is the same
  // answer one layer earlier, so a preset can never be the reason an unrecorded tool ran.
  if (!record) return verdict('deny', 'no-record', preset);

  // 1. Money. `record.spends` is what the tool's own definition declares, and a paid host is the net for a record that forgot.
  //    Nothing below this line can turn these two into an allow, and no preset name reaches them.
  if (record.spends === true) return verdict('deny', 'spends', preset);
  const callHosts = hostList(call.hosts);
  if (callHosts.some((h) => PAID_HOSTS.includes(h))) return verdict('deny', 'spends-host', preset);

  // 2. What the record itself allows. A host the record does not name is refused whatever the preset: `full-auto` means "what
  //    this record permits, without asking", not "anything".
  const named = recordHosts(record);
  const unnamed = callHosts.filter((h) => !named.includes(h));
  if (unnamed.length) return verdict('deny', 'host-not-in-record', preset);
  if (record.enabled === false || call.enabled === false) return verdict('deny', 'switched-off', preset);

  const risk = typeof record.risk === 'string' ? record.risk : '';
  const egressNeeds = !!(record.egress && record.egress.needs === true);
  const tier = typeof record.tier === 'string' ? record.tier : '';

  // A plain local read is what V5 already runs without asking, under every preset.
  const localRead = risk === 'read' && !egressNeeds && callHosts.length === 0;

  // A write's destination, resolved once, for every preset that has to care about it. A path that cannot be read is refused
  // under all three: guessing at a path is how a restore lands somewhere nobody asked for.
  const wantsPath = risk === 'write' || risk === 'run';
  const rawPath = call.path !== undefined ? call.path : (call.args && (call.args.path || call.args.file));
  let resolved = null;
  if (wantsPath && rawPath !== undefined) {
    resolved = resolveProjectPath(rawPath);
    if (!resolved.ok && resolved.why === 'unresolvable') return verdict('deny', 'unresolvable', preset);
  }

  // 3. The desktop helper asks before every command, and no preset changes that. A helper call is therefore never auto-allowed;
  //    a helper call whose path is outside the helper's own root is refused outright.
  if (HELPER_TIERS.includes(tier)) {
    if (resolved && !resolved.ok) return verdict('deny', 'outside-helper-root', preset);
    // A helper call that names the path it really resolved to (after the helper followed a symlink) is judged on that path too:
    // a link that lands outside the root is refused, whatever the preset.
    if (call.realPath !== undefined) {
      const real = resolveProjectPath(call.realPath);
      if (!real.ok) return verdict('deny', 'outside-helper-root', preset);
    }
    return verdict('ask', 'helper-asks', preset);
  }

  if (localRead) return verdict('allow', 'read-local', preset);

  if (preset === 'ask-all') return verdict('ask', 'ask-all', preset);

  if (preset === 'safe-auto') {
    // Reads, and writes inside the project. Anything with egress asks first - checked before the project-write allow, because a
    // write that leaves the machine is not "inside the project" whatever its path says. Any command asks too.
    if (egressNeeds || callHosts.length) return verdict('ask', 'egress', preset);
    if (risk === 'write') {
      if (resolved && !resolved.ok) return verdict('ask', 'outside-project', preset);
      if (resolved && resolved.ok) return verdict('allow', 'project-write', preset);
      return verdict('ask', 'ask-all', preset);
    }
    if (risk === 'run') return verdict('ask', 'run', preset);
    return verdict('ask', 'ask-all', preset);
  }

  // full-auto: everything this record permits, inside the record's own limits, which step 2 already enforced.
  return verdict('allow', 'full-auto', preset);
}

/**
 * The engine around `decide`: the current preset, the trail of what it allowed without asking, and the journal of who changed
 * it. The setter takes a source and refuses anything that is not the settings surface, so a model reply, a tool call and an
 * imported manifest cannot move it: they have no way to pass `settings` that is not the settings surface's own call.
 * @param {{preset?: string, trail?: any[], journal?: any[], now?: () => number}} [input]
 */
export function createPresetEngine(input) {
  const i = /** @type {any} */ (input || {});
  const trail = Array.isArray(i.trail) ? i.trail : [];
  const journal = Array.isArray(i.journal) ? i.journal : [];
  const now = typeof i.now === 'function' ? i.now : () => Date.now();
  let preset = PRESETS.includes(i.preset) ? i.preset : DEFAULT_PRESET;

  return Object.freeze({
    preset: () => preset,
    trail: () => trail.slice(),
    journal: () => journal.slice(),
    /** Decide, and write the trail entry when the answer was an allow nobody was asked about. */
    evaluate(call) {
      const c = /** @type {any} */ (call || {});
      const answer = decide({ record: c.record, call: c.call, preset });
      if (answer.decision === 'allow') {
        trail.push(Object.freeze({
          at: now(),
          toolId: String((c.record && c.record.id) || ''),
          decision: 'allow',
          preset: answer.preset,
          why: answer.why,
          hosts: hostList(c.call && c.call.hosts),
        }));
      }
      return answer;
    },
    /**
     * Change the preset. `source` must be the settings surface; every other caller is refused with a code, so the refusal is
     * visible in a test rather than a silent no-op.
     */
    setPreset(next, source) {
      if (source !== 'settings') return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'only the settings surface may change the preset' });
      if (!PRESETS.includes(next)) return Object.freeze({ ok: false, code: 'E_PRESET_UNKNOWN', reason: `${JSON.stringify(next)} is not a preset; the vocabulary is ${PRESETS.join(', ')}` });
      const from = preset;
      preset = next;
      journal.push(Object.freeze({ at: now(), from, to: next }));
      return Object.freeze({ ok: true, from, to: next });
    },
  });
}
