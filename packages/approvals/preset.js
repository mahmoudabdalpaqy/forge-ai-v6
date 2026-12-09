// P7 post-10, idea 4, slice 1: the approval preset, and the pure rule that decides one call before it runs.
// What this proves: three named presets with exact, testable meanings; a decision for every call with the rule that produced it;
// a spending floor no preset and no setting can lift; a project-write boundary that fails closed; a helper rule that treats the
// project folder as the sandbox for reads and writes alike; and a trail entry for every call a preset allows without asking. What this does NOT prove: that a tool tells the truth about what it spends, that a
// record's host list is complete, or that a path the desktop helper resolves is the path judged here. Nothing in this module
// runs a tool, calls a provider, uses a key, reads a setting store or touches the network: it is a function of its arguments.

import { ONLINE_PROVIDER_HOSTS } from '../model/online-transport.js';

/** The presets, loosest last. A name outside this list is not a preset. */
export const PRESETS = Object.freeze(['deny-dangerous', 'ask-all', 'safe-auto', 'full-auto']);
/**
 * What a fresh profile starts with: the approval floor, three answers rather than two. A plain local read runs, because V5
 * already ran it. An ordinary tool that runs or writes asks first, and the answer has a place to land: `pending-surface.js` draws
 * the held call in the tools panel and a grant runs that one call once. The tools that run a program or change files on the
 * user's own computer are refused until a person writes the opt-out by name (DANGER_OPT_OUT); with the opt-out they ask like
 * everything else, so nothing machine-changing is one click from a fresh profile. This is `ask-all` with that one refusal kept.
 * The earlier reason for shipping `deny-dangerous` was that no V5 call reached an approval surface; the surface exists now
 * (docs/ENFORCEMENT_MIGRATION.md). The three counts are pinned in tests/approvals/default-floor.test.js.
 */
export const DEFAULT_PRESET = 'ask-all';
/** The tools that run a program or change files on the user's own computer: the helper tiers, everything that is not a read.
 * They are refused under every preset until the opt-out below is set to DANGER_OPT_OUT by a deliberate act. */
export const DANGER_KEY = 'forge.approval.dangerous-tools';
/** The only stored value that lifts the refusal. Not "yes", not "true", not 1: the exact word the settings surface writes when a
 * person turns it on. A value nobody wrote on purpose does not open the door. */
export const DANGER_OPT_OUT = 'allow';
/** The stored choice: one key, one place, read the same way the model port reads its mode. */
export const PRESET_KEY = 'forge.approval.preset';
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

/**
 * One host, normalised for comparison: trimmed, lowercased, scheme stripped, port stripped, path stripped, one trailing dot
 * dropped. Without this ` api.openai.com `, `https://api.openai.com/v1` and `api.openai.com:443` all read as different strings
 * and walk past a paid-host check that only compares exact text.
 * @param {string} raw
 */
export function normalizeHost(raw) {
  let h = String(raw).trim().toLowerCase();
  const scheme = h.indexOf('://');
  if (scheme >= 0) h = h.slice(scheme + 3);
  const cut = h.search(/[/?#]/);
  if (cut >= 0) h = h.slice(0, cut);
  const at = h.lastIndexOf('@');
  if (at >= 0) h = h.slice(at + 1);
  const colon = h.lastIndexOf(':');
  if (colon >= 0 && h.indexOf(']') < colon) h = h.slice(0, colon);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/**
 * A call's host list, or null when the shape is not a host list. `null` is a refusal, never an empty list: a string, a bare
 * object, a number or null must not read as "a plain local call" and walk past both the paid net and the record's own hosts.
 * @param {unknown} v
 * @returns {string[]|null}
 */
function hostList(v) {
  if (typeof v === 'string') return [normalizeHost(v)];
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const h of v) {
    if (typeof h !== 'string' || !h.trim()) return null;
    out.push(normalizeHost(h));
  }
  return out;
}

/** @param {any} record @returns {string[]|null} */
function recordHosts(record) {
  const egress = record && record.egress && typeof record.egress === 'object' ? record.egress : {};
  return hostList(egress.hosts === undefined ? [] : egress.hosts);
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
 * The preset a page is set to. Anything unrecognised, missing or unreadable is ask-all: a store that cannot be read is not a
 * reason to run without asking.
 * @param {{getItem?: Function}|null} store
 */
export function readPreset(store) {
  try {
    const raw = store && typeof store.getItem === 'function' ? store.getItem(PRESET_KEY) : null;
    return PRESETS.includes(raw) ? raw : DEFAULT_PRESET;
  } catch {
    return DEFAULT_PRESET;
  }
}

/** @param {any} record @returns {boolean} */
export function isDangerous(record) {
  const r = record && typeof record === 'object' ? /** @type {any} */ (record) : null;
  if (!r) return false;
  if (!HELPER_TIERS.includes(String(r.tier || ''))) return false;
  return String(r.risk || '') !== 'read';
}

/** The stored opt-out, read the same way the preset is: anything unreadable is "not opted out". @param {{getItem?: Function}|null} store */
export function readDangerousOptOut(store) {
  try {
    const raw = store && typeof store.getItem === 'function' ? store.getItem(DANGER_KEY) : null;
    return raw === DANGER_OPT_OUT;
  } catch {
    return false;
  }
}

/**
 * One call, decided. Order matters and is the whole design:
 *  1. money, before any preset is read;
 *  2. the dangerous tools, also before any preset is read: refused unless the opt-out was set on purpose;
 *  3. the record's own limits (hosts it does not name, its kill switch, a helper command);
 *  4. the preset, which may replace an ASK with an ALLOW and may never turn a DENY into anything else.
 * @param {{record?: any, call?: any, preset?: string, dangerousOptOut?: boolean}} input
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
  const callHosts = hostList(call.hosts === undefined ? [] : call.hosts);
  if (!callHosts) return verdict('deny', 'bad-hosts', preset);
  if (callHosts.some((h) => PAID_HOSTS.includes(h))) return verdict('deny', 'spends-host', preset);

  // 2. What the record itself allows. A host the record does not name is refused whatever the preset: `full-auto` means "what
  //    this record permits, without asking", not "anything".
  const named = recordHosts(record);
  if (!named) return verdict('deny', 'host-not-in-record', preset);
  const unnamed = callHosts.filter((h) => !named.includes(h));
  if (unnamed.length) return verdict('deny', 'host-not-in-record', preset);
  if (record.enabled === false || call.enabled === false) return verdict('deny', 'switched-off', preset);

  const risk = typeof record.risk === 'string' ? record.risk : '';
  const egressNeeds = !!(record.egress && record.egress.needs === true);
  // One rule for "this call leaves the machine", read by the app's own calls and by the helper's alike: safe-auto asks about it,
  // and it is asked before the project-write allow, because a write that leaves the machine is not "inside the project".
  const leavesMachine = egressNeeds || callHosts.length > 0;
  const tier = typeof record.tier === 'string' ? record.tier : '';

  // A path, when the call names one, is resolved once for every preset that has to care about it: a write's destination, a
  // command's working path, a helper call's path - and a read that names one too, because "the project's files" is a place, and
  // a read of /etc/passwd is not in it. A path that cannot be read is refused under all three: guessing at a path is how a
  // restore lands somewhere nobody asked for.
  const rawPath = call.path !== undefined ? call.path : (call.args && (call.args.path || call.args.file));
  let resolved = null;
  if (rawPath !== undefined) {
    resolved = resolveProjectPath(rawPath);
    if (!resolved.ok && resolved.why === 'unresolvable') return verdict('deny', 'unresolvable', preset);
  }

  // A plain local read is what V5 already runs without asking, under every preset: the app's own files, no egress, and - when
  // the call names a path at all - a path inside the project. A read that names a path outside it asks, and the sentence for
  // ask-all says so.
  const localRead = risk === 'read' && !egressNeeds && callHosts.length === 0 && (rawPath === undefined || !!(resolved && resolved.ok));

  // 3. The desktop helper. It runs on the user's own computer, so its calls are judged by where they point: inside the project or
  //    outside it. The project folder is the sandbox: under safe-auto, reads AND writes inside it run on their own - a coding
  //    agent that asks before every file read or write is not a product anyone uses, and the same write made through the app
  //    already runs. Everything else on the helper asks under safe-auto: a path outside the root, a command, and anything that
  //    leaves the machine. Only full-auto allows those. ask-all asks about every helper call, a read inside the project
  //    included - that is the preset the user chose, and the sentence in the panel says so. A path that cannot be resolved, or
  //    that lands outside the root after a link, is refused under every preset, and money was already refused above.
  if (HELPER_TIERS.includes(tier)) {
    // A helper call that names the path it really resolved to (after the helper followed a symlink) is judged on that path too:
    // a link that lands outside the root is refused, whatever the preset.
    if (call.realPath !== undefined) {
      const real = resolveProjectPath(call.realPath);
      if (!real.ok) return verdict('deny', 'outside-helper-root', preset);
    }
    const inside = !!(resolved && resolved.ok);
    // deny-dangerous, the shipped default: the tools that run a program or change files on the user's own computer are refused
    // until the opt-out below is written on purpose (DANGER_KEY). A read on that computer is not a change, so it runs. The other
    // presets keep their own documented meaning: a person who chose safe-auto or full-auto made a deliberate choice, and this
    // preset is not allowed to rewrite it.
    if (preset === 'deny-dangerous') {
      if (isDangerous(record) && i.dangerousOptOut !== true) return verdict('deny', 'dangerous-tool', preset);
      return verdict('allow', 'helper-read', preset);
    }
    // ask-all, the shipped default: every helper call asks, a read inside the project included - except the dangerous set, which
    // stays refused until the opt-out is written on purpose. With the opt-out it asks like the rest, so the release is one call at
    // a time and never a standing permission.
    if (preset === 'ask-all') {
      if (isDangerous(record) && i.dangerousOptOut !== true) return verdict('deny', 'dangerous-tool', preset);
      return verdict('ask', 'helper-asks', preset);
    }
    // full-auto runs whatever the record permits. The helper window still asks before it runs a command, and that ask is the
    // helper's own: this layer allows the call, and the helper is what stops it.
    if (preset === 'full-auto') return verdict('allow', 'helper-full-auto', preset);
    // safe-auto: the sandbox is the project folder, and the network is never inside it.
    if (leavesMachine) return verdict('ask', 'egress', preset);
    if (inside && risk === 'read') return verdict('allow', 'helper-read', preset);
    if (inside && risk === 'write') return verdict('allow', 'project-write', preset);
    return verdict('ask', 'helper-asks', preset);
  }

  if (localRead) return verdict('allow', 'read-local', preset);

  // deny-dangerous: everything this record permits (step 2 has already applied the record's own limits), minus the tools that run
  // or change things on the user's own computer.
  if (preset === 'deny-dangerous') {
    if (isDangerous(record) && i.dangerousOptOut !== true) return verdict('deny', 'dangerous-tool', preset);
    return verdict('allow', 'not-dangerous', preset);
  }

  if (preset === 'ask-all') return verdict('ask', 'ask-all', preset);

  if (preset === 'safe-auto') {
    // Reads, and writes inside the project. Anything with egress asks first - checked before the project-write allow, because a
    // write that leaves the machine is not "inside the project" whatever its path says. Any command asks too.
    if (leavesMachine) return verdict('ask', 'egress', preset);
    if (risk === 'write') {
      if (resolved && !resolved.ok) return verdict('ask', 'outside-project', preset);
      if (resolved && resolved.ok) return verdict('allow', 'project-write', preset);
      return verdict('ask', 'ask-all', preset);
    }
    if (risk === 'run') return verdict('ask', 'run', preset);
    // A read that is not a local read names a path outside the project: that is not "the project's files".
    if (risk === 'read') return verdict('ask', 'outside-project', preset);
    return verdict('ask', 'ask-all', preset);
  }

  // full-auto: everything this record permits, inside the record's own limits, which step 2 already enforced.
  return verdict('allow', 'full-auto', preset);
}

/**
 * The capability the setter requires. The settings surface creates ONE of these and hands it to the engine at construction; the
 * engine keeps it in a closure and never puts it on itself. What this stops: every data-driven path - a model reply, a tool
 * call's arguments, an imported manifest, a stored value - because those carry VALUES, and no value can be a reference to this
 * object. What it does NOT stop: code that already runs in the page, which can call this factory itself and get a token - though
 * a token made here is not the token a given engine holds, so it still cannot move that engine's preset.
 */
export function createPresetAuthority() {
  return Object.freeze({ authority: 'preset-settings' });
}

/**
 * The engine around `decide`: the current preset, the trail of what it allowed without asking, and the journal of who changed
 * it. The setter requires the authority object the settings surface passed in; a string, an object of the same shape, or a
 * token minted elsewhere are all refused, and with no authority at construction nobody can move the preset at all.
 * @param {{preset?: string, trail?: any[], journal?: any[], now?: () => number, authority?: object, dangerousOptOut?: boolean}} [input]
 */
export function createPresetEngine(input) {
  const i = /** @type {any} */ (input || {});
  const trail = Array.isArray(i.trail) ? i.trail : [];
  const journal = Array.isArray(i.journal) ? i.journal : [];
  // The engine does not read the clock: a trail entry is stamped by the clock the caller injected, or with 0.
  const now = typeof i.now === 'function' ? i.now : () => 0;
  // Held in a closure, never on the object below, so nothing can read it off the engine.
  const authority = i.authority && typeof i.authority === 'object' ? i.authority : null;
  let preset = PRESETS.includes(i.preset) ? i.preset : DEFAULT_PRESET;
  // The dangerous-tool opt-out, read once when the engine is built and re-read on refresh() like the preset.
  const optOut = i.dangerousOptOut === true;

  return Object.freeze({
    preset: () => preset,
    trail: () => trail.slice(),
    journal: () => journal.slice(),
    /** Decide, and write the trail entry when the answer was an allow nobody was asked about. */
    evaluate(call) {
      const c = /** @type {any} */ (call || {});
      const answer = decide({ record: c.record, call: c.call, preset, dangerousOptOut: c.dangerousOptOut !== undefined ? c.dangerousOptOut === true : optOut });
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
    setPreset(next, token) {
      if (!authority || token !== authority) return Object.freeze({ ok: false, code: 'E_PRESET_SOURCE', reason: 'only the settings surface may change the preset, and only through the capability it was given' });
      if (!PRESETS.includes(next)) return Object.freeze({ ok: false, code: 'E_PRESET_UNKNOWN', reason: `${JSON.stringify(next)} is not a preset; the vocabulary is ${PRESETS.join(', ')}` });
      const from = preset;
      preset = next;
      journal.push(Object.freeze({ at: now(), from, to: next }));
      return Object.freeze({ ok: true, from, to: next });
    },
  });
}
