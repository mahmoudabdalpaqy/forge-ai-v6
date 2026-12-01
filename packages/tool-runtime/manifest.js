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
  'E_TOOL_DESC_TOO_LONG', 'E_TOOL_ARGS_INVALID',
]);

/** @param {string} code @param {string} reason @param {Record<string, unknown>} [extra] */
function refusal(code, reason, extra) {
  return Object.freeze({ ok: false, code, reason, ...(extra || {}) });
}

/** @param {unknown} value @returns {string} */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** The hosts a function actually names, taken from its own source. A tool that reaches the network says so by doing it. */
export function hostsInSource(fn) {
  const src = typeof fn === 'function' ? String(fn) : '';
  const hosts = new Set();
  const re = /https?:\/\/([A-Za-z0-9.-]+)/g;
  let m;
  while ((m = re.exec(src)) !== null) hosts.add(m[1].toLowerCase());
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
  const egress = r.egress && typeof r.egress === 'object' ? r.egress : { needs: false, hosts: [] };
  if (egress.needs === true && (!Array.isArray(egress.hosts) || egress.hosts.length === 0)) {
    return refusal('E_TOOL_EGRESS_HOST_INVALID', `tool ${id} says it needs the network but names no host`);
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
      const builtinHosts = (builtin.egress && Array.isArray(builtin.egress.hosts)) ? builtin.egress.hosts : [];
      const recordHosts = (record.egress && Array.isArray(record.egress.hosts)) ? record.egress.hosts : [];
      const extra = recordHosts.filter((h) => !builtinHosts.includes(h));
      if (extra.length) {
        refused.push(refusal('E_TOOL_EGRESS_WIDENED', `tool ${id} adds host ${extra.join(', ')}, which the runtime table does not allow`));
        continue;
      }
    }
    accepted.push(record);
  }
  return Object.freeze({ ok: refused.length === 0, accepted: Object.freeze(accepted), refused: Object.freeze(refused) });
}
