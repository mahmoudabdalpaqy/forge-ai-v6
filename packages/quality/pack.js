/* global TextEncoder, TextDecoder */
// P6 slice 6 (ADR-P6-06): build, store and export the Evidence Pack. Pure apart from injected deps: the hash function, the
// redaction function, the clock value (`now` is an input) and the storage (`kv`, a key-value adapter) are all injected, so nothing
// here touches IndexedDB, the file system or the clock. Captured output is redacted BEFORE it is hashed or stored, argv is
// redacted, and the finished pack is checked once more: a pack that still holds a secret-shaped value is refused, not stored.
import { redact } from '../project-intelligence/redact.js';
import { validateEvidencePack, PACK_SCHEMA_VERSION } from './index.js';
import { qualityGate } from './gate.js';

export const REDACTION_VERSION = 'p2-redact (shape patterns as shipped in P2; P6 slice 6 label, the redactor itself carries no version number)';
export const DEFAULT_MAX_PACK_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MAX_LOG_TEXT_BYTES = 64 * 1024;
/** Sources of nondeterminism the pack cannot remove (stated in every pack). */
export const NONDETERMINISM = Object.freeze(['wall-clock time and test durations appear in tool output', 'parallel test ordering can reorder output lines', 'tool versions on the machine can change between runs']);
const enc = (s) => new TextEncoder().encode(s);
const byteLen = (s) => enc(s).length;

/**
 * @param {any} input see ADR-P6-06; `currentTreeHash` is the hash of the tree NOW, computed by the caller
 * @param {{sha256: (b: Uint8Array) => Promise<string>, redactFn?: (t: string) => {text: string, redactions: number}, redactionVersion?: string, verifyApproval?: (w: any) => boolean, agentActors?: string[], maxLogTextBytes?: number}} deps
 * @returns {Promise<{ok: true, pack: any, gate: any} | {ok: false, problems: string[]}>}
 */
export async function buildPack(input, deps) {
  const problems = [];
  if (!input || typeof input !== 'object') return { ok: false, problems: ['no input'] };
  if (!Number.isFinite(input.now)) problems.push('now (the injected clock value) is required');
  if (!input.currentTreeHash) problems.push('currentTreeHash is required: the gate compares the pack with the tree as it is now');
  if (!input.plan) problems.push('plan is required');
  else if (!Array.isArray(input.plan.requiredIds) || !input.plan.requiredIds.length) problems.push('the plan has no required check ids: apply extendPlan first, or the in-process secret, dependency and static checks are not required');
  if (problems.length) return { ok: false, problems };
  const redactFn = deps.redactFn || redact;
  const red = (t) => redactFn(String(t)).text;
  const version = deps.redactionVersion || REDACTION_VERSION;
  const maxLog = deps.maxLogTextBytes || DEFAULT_MAX_LOG_TEXT_BYTES;
  const runs = Array.isArray(input.runs) ? input.runs : [];
  const results = []; const commands = []; const logs = [];
  for (const run of runs) {
    const r = run && run.result;
    if (!r) { problems.push('a run has no result'); continue; }
    results.push({ ...r, reason: red(r.reason), findings: (r.findings || []).map((f) => ({ kind: f.kind, message: red(f.message) })) });
    let cmd = run.command;
    if (!cmd && r.state !== 'not-run') {
      const spec = run.spec || {};
      cmd = run.inProcess ? { id: r.id, argv: ['(in-process)', String(r.kind)], cwd: input.root || '/', envAllowlist: [], exitCode: Number.isInteger(r.exitCode) ? r.exitCode : -1 }
        : { id: r.id, argv: Array.isArray(spec.command) ? spec.command : ['(not started)'], cwd: spec.cwd || input.root || '/', envAllowlist: [], exitCode: -1 };
    }
    if (cmd) commands.push({ id: cmd.id, argv: cmd.argv.map((a) => red(a)), cwd: cmd.cwd, envAllowlist: [...cmd.envAllowlist], exitCode: cmd.exitCode });
    if (typeof run.output === 'string' && run.output.length) {
      const rd = redactFn(run.output);
      const full = enc(rd.text);
      const row = { id: r.id, sha256: await deps.sha256(full), size: full.length, redacted: true, redactionVersion: version, redactions: rd.redactions };
      if (full.length > maxLog) { row.truncated = true; row.text = textOf(full.slice(0, maxLog)); } else row.text = rd.text;
      logs.push(row);
    }
  }
  // artifacts: the writer is REQUIRED. An artifact with no stored path cannot be found again from the pack: the pack is refused.
  const artifacts = [];
  for (const a of input.artifacts || []) {
    if (!a || typeof a.path !== 'string' || !a.path) { problems.push(`artifact ${a && a.kind ? a.kind : '?'} (step ${a && a.step}) has no stored path: an artifact writer is required, a path-less artifact is refused`); continue; }
    artifacts.push({ path: a.path, sha256: a.sha256, size: a.size, kind: a.kind, step: a.step, check: a.check, redactions: a.redactions });
  }
  if (problems.length) return { ok: false, problems };
  const draft = {
    schemaVersion: PACK_SCHEMA_VERSION,
    runId: input.runId, requestVersion: input.requestVersion, specVersion: input.specVersion, planVersion: input.planVersion, modelProfile: input.modelProfile, diffSummary: input.diffSummary,
    createdAt: new Date(input.now).toISOString(),
    treeHash: input.treeHash,
    projectType: input.plan.projectType || { type: 'unknown', evidence: [] },
    gate: input.gate, results, commands, logs, artifacts,
    gaps: (input.plan.gaps || []).map((g) => ({ kind: g.kind, reason: red(g.reason), required: !!g.required, cause: g.cause })),
    findings: [...(input.plan.findings || []).map((f) => ({ kind: f.kind, message: red(f.message) })), ...results.flatMap((r) => (r.findings || []).map((f) => ({ kind: f.kind, message: `[${r.id}] ${f.message}` })))],
    outsideTreeReads: input.outsideTreeReads || [], changedFiles: input.changedFiles || [],
    openRisks: [...(input.openRisks || []), ...(input.plan.notCovered || [])].map(red), manualSteps: (input.manualSteps || []).map(red),
    waivers: input.waivers || [], toolchains: input.toolchains || {}, p5Gates: input.p5Gates, requiredKinds: [...(input.plan.required || [])],
    nondeterminism: [...NONDETERMINISM], redactionVersion: version,
    decision: 'incomplete', unverified: true,
  };
  const gate = qualityGate(input.plan, draft, { treeHash: input.currentTreeHash }, { now: input.now, verifyApproval: deps.verifyApproval, agentActors: deps.agentActors });
  const pack = { ...draft, decision: gate.decision, unverified: gate.unverified, label: gate.label, verdict: { reasons: gate.reasons, waived: gate.waived, waiversRejected: gate.waiversRejected } };
  const bad = validateEvidencePack(pack);
  if (bad.length) return { ok: false, problems: bad.map((b) => `pack invalid: ${b}`) };
  // last line of defence: the serialised pack must not change under redaction (a changed line means a secret-shaped value)
  const leak = serialisedLeak(pack, redact) || (deps.redactFn ? serialisedLeak(pack, deps.redactFn) : null); // the shipped P2 redactor always gets the last word
  if (leak) return { ok: false, problems: [`pack refused: ${leak} (value not shown)`] };
  return { ok: true, pack, gate };
}

function textOf(bytes) { return new TextDecoder("utf-8").decode(bytes); }

/**
 * @returns {string|null} a description (the JSON path, never the value) of the first string value that redaction would change.
 * Every string VALUE is checked on its own (keys are ours): scanning the pretty-printed text line by line flags our own field
 * names, and sha-256 digests (the pack's own content) look like high-entropy tokens to the P2 shapes, so a bare 64-hex string is
 * skipped. A secret that is itself a bare 64-hex string would pass this last check; per-value redaction above is the main defence.
 */
export function serialisedLeak(pack, redactFn = redact) {
  let found = null;
  const walk = (v, where) => {
    if (found) return;
    if (typeof v === 'string') {
      if (/^[0-9a-f]{64}$/.test(v)) return;
      if (redactFn(v).text !== v) found = `${where} still holds a secret-shaped value after redaction`;
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], where ? `${where}.${k}` : k);
  };
  walk(pack, '');
  return found;
}

/**
 * Pack store over an INJECTED key-value adapter ({get, set, delete}, async). Production wiring (IndexedDB) is a thin adapter and is
 * NOT proven here (no browser path in this phase); the retention and cap rules below are proven against an in-memory adapter.
 * Rules: a pack over the per-pack cap is REFUSED (never truncated); to fit the total cap the OLDEST COMPLETED pack is dropped
 * first; a pack for an OPEN run is never dropped; if nothing droppable remains the new pack is refused.
 */
export function createPackStore(kv, opts = {}) {
  const maxPack = opts.maxPackBytes || DEFAULT_MAX_PACK_BYTES; const maxTotal = opts.maxTotalBytes || DEFAULT_MAX_TOTAL_BYTES;
  const IDX = 'index';
  const load = async () => (await kv.get(IDX)) || [];
  return {
    async put(pack, { open = false } = {}) {
      const bad = validateEvidencePack(pack);
      if (bad.length) return { ok: false, why: `not a valid pack: ${bad[0]}` };
      const body = JSON.stringify(pack); const size = byteLen(body);
      if (size > maxPack) return { ok: false, why: `pack is ${size} bytes, over the ${maxPack} byte per-pack cap: refused, not truncated` };
      let idx = (await load()).filter((e) => e.runId !== pack.runId);
      const evicted = [];
      const total = () => idx.reduce((n, e) => n + e.size, 0);
      while (total() + size > maxTotal) {
        const victim = idx.filter((e) => !e.open).sort((a, b) => a.seq - b.seq)[0];
        if (!victim) return { ok: false, why: 'the store is full of packs for open runs, which are never dropped: refused' };
        idx = idx.filter((e) => e !== victim); evicted.push(victim.runId); await kv.delete(`pack:${victim.runId}`);
      }
      const prev = await load(); const seq = 1 + Math.max(0, ...prev.map((e) => e.seq));
      await kv.set(`pack:${pack.runId}`, body);
      idx.push({ runId: pack.runId, size, open: !!open, seq, createdAt: pack.createdAt });
      await kv.set(IDX, idx);
      return { ok: true, size, evicted };
    },
    async complete(runId) { const idx = await load(); const e = idx.find((x) => x.runId === runId); if (!e) return false; e.open = false; await kv.set(IDX, idx); return true; },
    async get(runId) { const b = await kv.get(`pack:${runId}`); return b ? JSON.parse(b) : null; },
    async list() { return (await load()).map((e) => ({ ...e })); },
  };
}

/**
 * User-initiated export of the manifest, artifact list and hashes (V6 section 20). Refuses unless the caller says the USER asked:
 * the page never exports on its own. Returns data; it does not send or write anything.
 */
/**
 * @param {any} pack
 * @param {{userInitiated?: any}} opts
 * @param {{sha256: (b: Uint8Array) => Promise<string>}} deps
 */
export async function exportPack(pack, opts, deps) {
  const userInitiated = opts && opts.userInitiated;
  if (userInitiated !== true) return { ok: false, why: 'export is user-initiated only: the page never exports on its own' };
  const bad = validateEvidencePack(pack);
  if (bad.length) return { ok: false, why: `not a valid pack: ${bad[0]}` };
  const json = JSON.stringify(pack, null, 1);
  const manifest = { runId: pack.runId, treeHash: pack.treeHash, decision: pack.decision, createdAt: pack.createdAt, redactionVersion: pack.redactionVersion, packSha256: await deps.sha256(enc(json)), logs: pack.logs.map((l) => ({ id: l.id, sha256: l.sha256 })), artifacts: pack.artifacts.map((a) => ({ path: a.path, sha256: a.sha256 })) };
  return { ok: true, manifest, packJson: json };
}
