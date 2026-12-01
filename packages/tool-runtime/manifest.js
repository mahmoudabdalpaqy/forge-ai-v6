// P7 slice 10(a): the declarative tool record, and the rules a manifest must obey.
// What this proves: every tool the app can run has a record with a risk, a capability set, an egress statement and a
// bounded description; the runtime's own table is authoritative; and an imported manifest may only narrow what the runtime
// already allows. What this does NOT prove: that a tool is honest, that its host list is complete, or that per-tool health
// means anything at 200 tools. Nothing here runs a tool.

/** Risk, lowest first. A manifest may raise a tool's risk, never lower it. */
export const RISK_ORDER = Object.freeze({ read: 0, write: 1, run: 2 });
/** The capability vocabulary. An unknown capability is a refusal, not a new field. */
export const CAPABILITIES = Object.freeze(['files', 'shell', 'network', 'browser']);
/** A description longer than this is refused at load: 200 descriptions must stay inside a prompt budget. */
export const MAX_DESCRIPTION_CHARS = 240;

export const MANIFEST_CODES = Object.freeze([
  'E_TOOL_ID_DUPLICATE', 'E_TOOL_ID_INVALID', 'E_TOOL_RISK_UNKNOWN', 'E_TOOL_RISK_LOWERED',
  'E_TOOL_CAPABILITY_UNKNOWN', 'E_TOOL_CAPABILITY_WIDENED', 'E_TOOL_EGRESS_WIDENED', 'E_TOOL_EGRESS_HOST_INVALID',
  'E_TOOL_DESC_TOO_LONG', 'E_TOOL_ARGS_INVALID', 'E_TOOL_HOST_OUTSIDE_CEILING',
  'E_TOOL_SPENDS_INVALID', 'E_TOOL_SPENDS_CLEARED',
]);

/** @param {string} code @param {string} reason @param {Record<string, unknown>} [extra] */
function refusal(code, reason, extra) {
  return Object.freeze({ ok: false, code, reason, ...(extra || {}) });
}

/** @param {unknown} value @returns {string} */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The network helpers a V5 tool actually calls. A host counts only when a URL literal is an argument to one of these, so a
 * string that merely looks like a URL (an SVG namespace, a licence link in a message) is not a request. A new helper added to
 * tools/ has to be named here, and the guard test in tests/tool-runtime/manifest.test.js fails if a tool carries an http
 * literal that is neither a network-call argument nor a namespace declaration.
 */
export const NETWORK_CALLS = Object.freeze(['fetch', 'getJson', 'getText']);

/** @param {string} src @param {number} open index of the '(' that opens the argument list @returns {number} index just past its ')' */
function closeOf(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < src.length && src[i] !== quote) { if (src[i] === '\\') i += 1; i += 1; }
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') { depth -= 1; if (depth === 0) return i + 1; }
  }
  return src.length;
}

/** Every argument span of a call to one of NETWORK_CALLS, as source text. */
export function networkCallSpans(src) {
  const text = typeof src === 'string' ? src : '';
  const spans = [];
  const call = /([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  let m;
  while ((m = call.exec(text)) !== null) {
    if (!NETWORK_CALLS.includes(m[1])) continue;
    const open = m.index + m[0].length - 1;
    spans.push(text.slice(open, closeOf(text, open)));
  }
  return spans;
}

/** The hosts a function actually requests, taken from the arguments of its own network calls. */
export function hostsInSource(fn) {
  const src = typeof fn === 'function' ? String(fn) : '';
  const hosts = new Set();
  // A host counts only where a string literal STARTS with the URL: the host actually contacted. A URL embedded later in the
  // path (r.jina.ai/https://example.com) is data for that service, not a second request.
  const re = /['"`]https?:\/\/([A-Za-z0-9.-]+)/g;
  for (const span of networkCallSpans(src)) {
    let m;
    while ((m = re.exec(span)) !== null) hosts.add(m[1].toLowerCase());
  }
  return Object.freeze([...hosts].sort());
}

/**
 * Derive a record from a V5 tool definition (`Forge.tools.register({...})`). The derivation is mechanical on purpose: a
 * hand-written record can drift from the tool it describes, and the equality test would then be checking nothing.
 * @param {any} def
 */
export function recordFromDefinition(def) {
  const d = /** @type {any} */ (def || {});
  const args = d.args && typeof d.args === 'object' ? d.args : {};
  const argTypes = {};
  for (const key of Object.keys(args)) {
    const spec = args[key];
    argTypes[key] = typeof spec === 'string' ? spec : text(spec && spec.type) || 'string';
  }
  const hosts = hostsInSource(d.run);
  const extraHosts = hostsInSource(d.check).filter((h) => !hosts.includes(h));
  const allHosts = Object.freeze([...hosts, ...extraHosts].sort());
  const capabilities = [];
  if (allHosts.length) capabilities.push('network');
  if (text(d.tier) === 'desktop' || text(d.tier) === 'pc' || text(d.tier) === 'helper') capabilities.push('shell', 'files');
  const desc = text(d.desc) || text(d.title);
  return Object.freeze({
    id: text(d.id),
    group: text(d.group),
    tier: text(d.tier),
    risk: text(d.risk),
    title: text(d.title),
    description: desc.length > MAX_DESCRIPTION_CHARS ? desc.slice(0, MAX_DESCRIPTION_CHARS) : desc,
    args: Object.freeze(argTypes),
    capabilities: Object.freeze([...new Set(capabilities)].sort()),
    egress: Object.freeze({ needs: allHosts.length > 0, hosts: allHosts }),
    // Whether a call to this tool can spend money. Declared by the tool's own definition (`register({spends: true})`), next to
    // its risk, and carried here mechanically - so the person writing the tool states it where the tool lives, and the approval
    // layer reads it rather than guessing from a host name. Absent means false: a tool that does not say it spends is treated
    // as not spending, and the paid-host net in packages/approvals/preset.js is what catches a record that is wrong.
    spends: d.spends === true,
    // Where the record came from. A built-in comes from the app's own registry; an imported one comes from a manifest, and only
    // validateManifest marks it that way - a field a producer actually writes, not a value the panel has to guess.
    origin: 'builtin',
    provenance: 'core/forge-tools.js registration',
  });
}

/** @param {any} record */
export function validateRecord(record) {
  const r = /** @type {any} */ (record || {});
  const id = text(r.id);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return refusal('E_TOOL_ID_INVALID', `tool id ${JSON.stringify(id)} is not a plain dotted id`);
  if (!Object.prototype.hasOwnProperty.call(RISK_ORDER, text(r.risk))) return refusal('E_TOOL_RISK_UNKNOWN', `tool ${id} has risk ${JSON.stringify(r.risk)}; the vocabulary is read, write, run`);
  const caps = Array.isArray(r.capabilities) ? r.capabilities : [];
  for (const c of caps) {
    if (!CAPABILITIES.includes(c)) return refusal('E_TOOL_CAPABILITY_UNKNOWN', `tool ${id} declares capability ${JSON.stringify(c)}, which is not in the vocabulary`);
  }
  if (typeof r.description !== 'string') return refusal('E_TOOL_DESC_TOO_LONG', `tool ${id} has no description`);
  if (r.description.length > MAX_DESCRIPTION_CHARS) return refusal('E_TOOL_DESC_TOO_LONG', `tool ${id} has a ${r.description.length}-character description; the cap is ${MAX_DESCRIPTION_CHARS}`);
  if (r.spends !== undefined && typeof r.spends !== 'boolean') {
    return refusal('E_TOOL_SPENDS_INVALID', `tool ${id} has spends ${JSON.stringify(r.spends)}; the field is true or false, nothing else`);
  }
  const egress = r.egress && typeof r.egress === 'object' ? r.egress : { needs: false, hosts: [] };
  if (egress.needs === true && (!Array.isArray(egress.hosts) || egress.hosts.length === 0)) {
    return refusal('E_TOOL_EGRESS_HOST_INVALID', `tool ${id} says it needs the network but names no host`);
  }
  if (egress.needs === false && Array.isArray(egress.hosts) && egress.hosts.length > 0) {
    return refusal('E_TOOL_EGRESS_HOST_INVALID', `tool ${id} says it needs no network but names ${egress.hosts.length} host(s); the pair is inconsistent`);
  }
  for (const h of Array.isArray(egress.hosts) ? egress.hosts : []) {
    if (typeof h !== 'string' || !/^[a-z0-9.-]+$/.test(h)) return refusal('E_TOOL_EGRESS_HOST_INVALID', `tool ${id} names host ${JSON.stringify(h)}, which is not a plain host`);
  }
  const args = r.args && typeof r.args === 'object' ? r.args : {};
  for (const k of Object.keys(args)) {
    // The registry's own vocabulary, including the array forms a real tool uses (`string[]` for a file list).
    if (typeof args[k] !== 'string' || !/^(string|number|boolean|object|array)(\[\])?$/.test(args[k])) {
      return refusal('E_TOOL_ARGS_INVALID', `tool ${id} arg ${k} has type ${JSON.stringify(args[k])}`);
    }
  }
  return Object.freeze({ ok: true });
}

/**
 * Validate a whole manifest against the runtime's own table. The runtime wins: an imported record may narrow (smaller host
 * set, higher risk, subset of capabilities) and may not widen, lower a risk, or introduce a capability or a host the
 * runtime does not have.
 * @param {{records?: any[], builtins?: any[]}} input
 */
export function validateManifest(input) {
  const i = /** @type {any} */ (input || {});
  const records = Array.isArray(i.records) ? i.records : [];
  const builtins = Array.isArray(i.builtins) ? i.builtins : [];
  const byId = new Map();
  for (const b of builtins) byId.set(text(b && b.id), b);
  const seen = new Set();
  const accepted = [];
  const refused = [];
  for (const record of records) {
    const single = validateRecord(record);
    if (!single.ok) { refused.push(single); continue; }
    const id = text(record.id);
    if (seen.has(id)) { refused.push(refusal('E_TOOL_ID_DUPLICATE', `tool id ${id} appears twice in one manifest`)); continue; }
    seen.add(id);
    const builtin = byId.get(id);
    if (builtin) {
      const builtinRisk = RISK_ORDER[text(builtin.risk)];
      const recordRisk = RISK_ORDER[text(record.risk)];
      if (recordRisk < builtinRisk) {
        refused.push(refusal('E_TOOL_RISK_LOWERED', `tool ${id} is ${text(record.risk)} in this manifest but ${text(builtin.risk)} in the runtime table; a manifest may raise risk, never lower it`));
        continue;
      }
      const builtinCaps = Array.isArray(builtin.capabilities) ? builtin.capabilities : [];
      const widened = (Array.isArray(record.capabilities) ? record.capabilities : []).filter((c) => !builtinCaps.includes(c));
      if (widened.length) {
        refused.push(refusal('E_TOOL_CAPABILITY_WIDENED', `tool ${id} adds capability ${widened.join(', ')}, which the runtime table does not grant it`));
        continue;
      }
      // Spending is narrow-only in the one direction that matters: a manifest may mark its own record as spending, and may never
      // clear a built-in's marker. A manifest that omits the field on a spending built-in has cleared it, so omission is refused
      // exactly like an explicit false.
      if (builtin.spends === true && record.spends !== true) {
        refused.push(refusal('E_TOOL_SPENDS_CLEARED', `tool ${id} spends in the runtime table and this manifest does not say so; a manifest may mark a tool as spending, never unmark it`));
        continue;
      }
      const builtinHosts = (builtin.egress && Array.isArray(builtin.egress.hosts)) ? builtin.egress.hosts : [];
      const recordHosts = (record.egress && Array.isArray(record.egress.hosts)) ? record.egress.hosts : [];
      const extra = recordHosts.filter((h) => !builtinHosts.includes(h));
      if (extra.length) {
        refused.push(refusal('E_TOOL_EGRESS_WIDENED', `tool ${id} adds host ${extra.join(', ')}, which the runtime table does not allow`));
        continue;
      }
    }
    if (!builtin) {
      // A brand-new id has no row to be checked against, so the ceiling does the work: the fixed host set the runtime itself
      // reaches. A manifest cannot introduce a host the app never talks to.
      const ceiling = new Set();
      for (const b of builtins) for (const h of (b && b.egress && Array.isArray(b.egress.hosts)) ? b.egress.hosts : []) ceiling.add(h);
      const outside = ((record.egress && Array.isArray(record.egress.hosts)) ? record.egress.hosts : []).filter((h) => !ceiling.has(h));
      if (outside.length) {
        refused.push(refusal('E_TOOL_HOST_OUTSIDE_CEILING', `tool ${id} is not a runtime tool and names host ${outside.join(', ')}, which is outside the runtime's fixed host set`));
        continue;
      }
    }
    // An accepted manifest record is imported by definition: this is the marker the panel reads, written here because this is
    // the only place that knows the record came from outside the app's registry.
    // A manifest that re-declares a built-in id is still the app's own tool (narrowed), so only a NEW id is imported.
    accepted.push(builtin
      ? Object.freeze({ ...record, spends: record.spends === true, origin: 'builtin', provenance: builtin.provenance || 'core/forge-tools.js registration' })
      : Object.freeze({ ...record, spends: record.spends === true, origin: 'imported', provenance: 'manifest import' }));
  }
  return Object.freeze({ ok: refused.length === 0, accepted: Object.freeze(accepted), refused: Object.freeze(refused) });
}
