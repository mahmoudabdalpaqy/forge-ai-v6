// brain/skill-registry.js
// Phase 6 core: Language & Skill Ecosystem.
// Adds (without touching existing modules): versioned skill/language/framework/runtime/tool entries,
// dependency graph with cycle rejection, evidence-based proficiency, a verification lab,
// brain-skill mapping (declared vs verified vs proficiency), brain matching, knowledge references,
// and JSON-only skill package import/export. Languages, frameworks and skills are mirrored into the
// existing Forge.brain.capabilities metadata catalog so nothing is duplicated.
(function (root) {
  'use strict';

  const Forge = root.Forge;
  if (!Forge) throw new Error('Forge core must be loaded before brain/skill-registry.js');
  if (!Forge.brain || !Forge.brain.registry || !Forge.brain.contract) {
    throw new Error('Forge brain registry and contract must be loaded before brain/skill-registry.js');
  }

  const STORAGE_KEY = 'forge.skills.registry';
  const KINDS = ['skill', 'language', 'framework', 'runtime', 'tool'];
  const CATALOG_KIND = { skill: 'skills', language: 'languages', framework: 'frameworks' };
  const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
  // Only these evidence sources count toward proficiency. Fixtures and manual notes are kept but never counted.
  const COUNTED_SOURCES = new Set(['live-model', 'executed-test']);
  const ALL_SOURCES = new Set(['live-model', 'executed-test', 'fixture', 'manual']);
  const MAX_EVIDENCE_PER_PAIR = 200;
  const compareSemver = (a, b) => Forge.brain.contract.compareSemver(a, b);

  // skillId -> { id, kind, versions: Map<version, entry> }
  const skills = new Map();
  // brainId -> skillId -> evidence[]
  const evidence = new Map();
  // skillId -> testId -> { id, prompt, check }   (functions are never persisted)
  const labTests = new Map();

  function fail(code, msg) {
    return new Forge.errors.ForgeError(code, msg);
  }

  function normId(id, what) {
    const v = String(id == null ? '' : id).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._+#-]{0,63}$/.test(v) || UNSAFE.has(v)) {
      throw fail('INVALID_SKILL_ID', `${what || 'Id'} must match [a-z0-9][a-z0-9._+#-]{0,63}: ${String(id).slice(0, 40)}`);
    }
    return v;
  }

  function isHttpUrl(u) {
    return /^https?:\/\/[^\s<>"']+$/i.test(String(u));
  }

  function text(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  }

  function sanitizeEntry(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('INVALID_SKILL', 'Skill entry must be an object.');
    const id = normId(raw.id, 'Skill id');
    const kind = String(raw.kind || 'skill').toLowerCase();
    if (!KINDS.includes(kind)) throw fail('INVALID_SKILL_KIND', `kind must be one of: ${KINDS.join(', ')}`);
    const version = String(raw.version || '1.0.0').trim();
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw fail('INVALID_SKILL_VERSION', 'version must be semver x.y.z');
    const dependsOn = [...new Set((Array.isArray(raw.dependsOn) ? raw.dependsOn : []).map(d => normId(d, 'dependency id')))];
    if (dependsOn.includes(id)) throw fail('SKILL_SELF_DEPENDENCY', `Skill ${id} cannot depend on itself.`);
    const references = [];
    for (const r of Array.isArray(raw.references) ? raw.references.slice(0, 20) : []) {
      if (!r || typeof r !== 'object') continue;
      const url = r.url ? String(r.url) : '';
      if (url && !isHttpUrl(url)) continue; // drop javascript:, data:, etc.
      references.push({ title: text(r.title, 120), url: url.slice(0, 500), note: text(r.note, 200) });
    }
    return {
      id,
      kind,
      version,
      label: text(raw.label || id, 80),
      description: text(raw.description, 500),
      dependsOn,
      references,
      metadata: kind === 'runtime' || kind === 'tool' ? { target: text(raw.target, 80), notes: text(raw.notes, 200) } : {},
    };
  }

  function latestEntry(id) {
    const rec = skills.get(id);
    if (!rec) return null;
    const vs = [...rec.versions.keys()].sort(compareSemver);
    return rec.versions.get(vs[vs.length - 1]);
  }

  // Would adding `deps` to `id` create a cycle? Walk dependencies of each dep looking for id.
  function wouldCycle(id, deps, pending) {
    const seen = new Set();
    const stack = [...deps];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === id) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const e = pending && pending.has(cur) ? pending.get(cur) : latestEntry(cur);
      if (e) stack.push(...e.dependsOn);
    }
    return false;
  }

  function mirrorToCatalog(entry) {
    const ck = CATALOG_KIND[entry.kind];
    const caps = Forge.brain.capabilities;
    if (!ck || !caps || typeof caps.registerMetadata !== 'function') return;
    try {
      caps.registerMetadata(ck, { id: entry.id, label: entry.label, description: entry.description });
    } catch (e) {
      Forge.errors.record(e, 'SKILL_CATALOG_MIRROR', { id: entry.id });
    }
  }

  function persist() {
    if (!Forge.storage || typeof Forge.storage.writeJson !== 'function') return;
    const out = { schemaVersion: 1, savedAt: Date.now(), skills: [], evidence: [] };
    for (const rec of skills.values()) for (const e of rec.versions.values()) out.skills.push(e);
    for (const [brainId, bySkill] of evidence) {
      for (const [skillId, list] of bySkill) out.evidence.push({ brainId, skillId, list });
    }
    Forge.storage.writeJson(STORAGE_KEY, out);
  }

  function registerSkill(raw, opts = {}) {
    const entry = sanitizeEntry(raw);
    if (wouldCycle(entry.id, entry.dependsOn)) {
      throw fail('SKILL_DEPENDENCY_CYCLE', `Registering ${entry.id} would create a circular dependency.`);
    }
    let rec = skills.get(entry.id);
    if (rec && rec.kind !== entry.kind) throw fail('SKILL_KIND_CONFLICT', `${entry.id} already exists as ${rec.kind}.`);
    if (!rec) {
      rec = { id: entry.id, kind: entry.kind, versions: new Map() };
      skills.set(entry.id, rec);
    }
    if (rec.versions.has(entry.version)) {
      const old = JSON.stringify(rec.versions.get(entry.version));
      if (old !== JSON.stringify(entry)) throw fail('SKILL_VERSION_EXISTS', `${entry.id}@${entry.version} already registered with different content; bump the version.`);
    } else {
      rec.versions.set(entry.version, entry);
    }
    mirrorToCatalog(entry);
    if (!opts.skipPersist) persist();
    Forge.events.emit('brain:skill-registered', { id: entry.id, version: entry.version, kind: entry.kind });
    return JSON.parse(JSON.stringify(entry));
  }

  function getSkill(id, version) {
    const rec = skills.get(String(id || '').trim().toLowerCase());
    if (!rec) return null;
    const e = version ? rec.versions.get(version) : latestEntry(rec.id);
    return e ? JSON.parse(JSON.stringify(e)) : null;
  }

  function listSkills(kind) {
    const out = [];
    for (const rec of skills.values()) {
      if (kind && rec.kind !== kind) continue;
      out.push(getSkill(rec.id));
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  function getVersions(id) {
    const rec = skills.get(String(id || '').trim().toLowerCase());
    return rec ? [...rec.versions.keys()].sort(compareSemver) : [];
  }

  function getDependencies(id, opts = {}) {
    const start = String(id || '').trim().toLowerCase();
    const direct = latestEntry(start);
    if (!direct) return { ok: false, error: 'Unknown skill: ' + id, dependencies: [], missing: [] };
    const out = [];
    const missing = [];
    const seen = new Set([start]);
    const queue = [...direct.dependsOn];
    while (queue.length) {
      const d = queue.shift();
      if (seen.has(d)) continue;
      seen.add(d);
      const e = latestEntry(d);
      if (!e) {
        missing.push(d);
        continue;
      }
      out.push(d);
      if (opts.transitive !== false) queue.push(...e.dependsOn);
    }
    return { ok: true, dependencies: out, missing };
  }

  // Independent re-check of the whole graph (e.g. after a corrupted restore or import).
  function detectCycles() {
    const state = new Map(); // 0 unseen, 1 visiting, 2 done
    const cycles = [];
    function visit(id, path) {
      if (state.get(id) === 2) return;
      if (state.get(id) === 1) {
        cycles.push(path.slice(path.indexOf(id)).concat(id));
        return;
      }
      state.set(id, 1);
      const e = latestEntry(id);
      if (e) for (const d of e.dependsOn) visit(d, path.concat(id));
      state.set(id, 2);
    }
    for (const id of skills.keys()) visit(id, []);
    return cycles;
  }

  // ---------- Evidence, proficiency, experience history ----------

  function recordEvidence(brainId, skillId, item) {
    const b = String(brainId || '').trim();
    const s = String(skillId || '').trim().toLowerCase();
    if (!b || UNSAFE.has(b)) throw fail('INVALID_BRAIN_ID', 'brainId required.');
    if (!skills.has(s)) throw fail('UNKNOWN_SKILL', 'Unknown skill: ' + skillId);
    const score = Number(item && item.score);
    if (!Number.isFinite(score) || score < 0 || score > 1) throw fail('INVALID_EVIDENCE', 'score must be a number from 0 to 1.');
    const source = String((item && item.source) || '');
    if (!ALL_SOURCES.has(source)) throw fail('INVALID_EVIDENCE_SOURCE', `source must be one of: ${[...ALL_SOURCES].join(', ')}`);
    const rec = {
      testId: text(item.testId, 80),
      score,
      passed: item.passed === undefined ? score >= 0.7 : Boolean(item.passed),
      source,
      counted: COUNTED_SOURCES.has(source),
      note: text(item.note, 200),
      at: Date.now(),
    };
    if (!evidence.has(b)) evidence.set(b, new Map());
    const bySkill = evidence.get(b);
    if (!bySkill.has(s)) bySkill.set(s, []);
    const list = bySkill.get(s);
    list.push(rec);
    if (list.length > MAX_EVIDENCE_PER_PAIR) list.splice(0, list.length - MAX_EVIDENCE_PER_PAIR);
    persist();
    Forge.events.emit('brain:skill-evidence', { brainId: b, skillId: s, passed: rec.passed });
    return Object.assign({}, rec);
  }

  function getEvidence(brainId, skillId) {
    const list = (evidence.get(String(brainId || '').trim()) || new Map()).get(String(skillId || '').trim().toLowerCase()) || [];
    return list.map(e => Object.assign({}, e));
  }

  const LEVELS = ['unverified', 'novice', 'competent', 'proficient', 'expert'];

  // Level comes only from counted evidence. Declaring a skill never raises it.
  // Recent results weigh more. "expert" needs at least 3 counted results.
  function computeProficiency(brainId, skillId) {
    const list = getEvidence(brainId, skillId).filter(e => e.counted);
    if (!list.length) return { level: 'unverified', levelIndex: 0, score: null, evidenceCount: 0, passRate: null };
    let wsum = 0;
    let acc = 0;
    list.forEach((e, i) => {
      const w = 1 + i / list.length; // newest weight ~2, oldest ~1
      wsum += w;
      acc += w * e.score;
    });
    const score = acc / wsum;
    const passRate = list.filter(e => e.passed).length / list.length;
    let idx = score >= 0.9 ? 4 : score >= 0.75 ? 3 : score >= 0.5 ? 2 : 1;
    if (idx === 4 && list.length < 3) idx = 3;
    if (idx >= 3 && passRate < 0.6) idx = 2;
    return { level: LEVELS[idx], levelIndex: idx, score: Number(score.toFixed(3)), evidenceCount: list.length, passRate: Number(passRate.toFixed(3)) };
  }

  // ---------- Verification lab ----------
  // A lab test is a prompt plus a check function. The caller supplies `invoke(prompt) -> Promise<string>`.
  // `source` says what invoke really is: 'live-model' (a real model call) or 'fixture' (canned output).
  // Fixture runs are recorded but never counted toward proficiency.

  function defineLabTest(skillId, test) {
    const s = normId(skillId, 'skillId');
    if (!skills.has(s)) throw fail('UNKNOWN_SKILL', 'Unknown skill: ' + skillId);
    if (!test || typeof test.check !== 'function') throw fail('INVALID_LAB_TEST', 'check must be a function (kept in memory only, never persisted).');
    const id = normId(test.id, 'test id');
    if (!labTests.has(s)) labTests.set(s, new Map());
    labTests.get(s).set(id, { id, prompt: text(test.prompt, 4000), check: test.check });
    return { skillId: s, testId: id };
  }

  function listLabTests(skillId) {
    return [...(labTests.get(String(skillId || '').trim().toLowerCase()) || new Map()).values()].map(t => ({ id: t.id, prompt: t.prompt }));
  }

  async function runVerification(brainId, skillId, opts = {}) {
    const s = String(skillId || '').trim().toLowerCase();
    const tests = [...(labTests.get(s) || new Map()).values()];
    if (!tests.length) return { ok: false, error: 'No lab tests defined for skill ' + skillId, results: [] };
    if (typeof opts.invoke !== 'function') return { ok: false, error: 'invoke(prompt) function required', results: [] };
    const source = opts.source || 'live-model';
    if (!ALL_SOURCES.has(source)) return { ok: false, error: 'invalid source', results: [] };
    const results = [];
    for (const t of tests) {
      let score = 0;
      let note = '';
      try {
        const out = await opts.invoke(t.prompt);
        const r = await t.check(String(out == null ? '' : out));
        score = typeof r === 'number' ? Math.max(0, Math.min(1, r)) : r ? 1 : 0;
      } catch (err) {
        note = 'run error: ' + text(err && err.message, 120);
      }
      const ev = recordEvidence(brainId, s, { testId: t.id, score, passed: score >= 0.7, source, note });
      results.push({ testId: t.id, score, passed: ev.passed, counted: ev.counted, note });
    }
    return { ok: true, results, proficiency: computeProficiency(brainId, s) };
  }

  // ---------- Brain-skill mapping and matching ----------

  function mapBrain(brainId, version) {
    const view = Forge.brain.registry.get(brainId, version);
    if (!view) return { ok: false, error: 'Brain not found: ' + brainId };
    const d = view.definition;
    const declared = [...new Set([].concat(d.skills || [], d.supportedLanguages || [], d.frameworks || []).map(x => String(x).trim().toLowerCase()))];
    const rows = declared.map(id => {
      const known = skills.has(id);
      const prof = known ? computeProficiency(brainId, id) : { level: 'unverified', levelIndex: 0, score: null, evidenceCount: 0, passRate: null };
      const deps = known ? getDependencies(id) : { dependencies: [], missing: [] };
      return {
        skillId: id,
        declared: true,
        registered: known,
        verified: prof.levelIndex > 0 && prof.passRate !== null && prof.passRate >= 0.6,
        proficiency: prof,
        missingDependencies: deps.missing,
      };
    });
    return { ok: true, brainId: view.brainId, version: view.version, skills: rows };
  }

  // Rank enabled brains for a request: { skills:[], languages:[], frameworks:[], minLevel:'competent', requireVerified:false }
  function matchBrains(req = {}) {
    const wantSkills = [].concat(req.skills || [], req.languages || [], req.frameworks || []).map(x => String(x).trim().toLowerCase()).filter(Boolean);
    if (!wantSkills.length) return [];
    const minIdx = Math.max(0, LEVELS.indexOf(req.minLevel || 'unverified'));
    const out = [];
    for (const item of Forge.brain.registry.list({ includeDisabled: false })) {
      const m = mapBrain(item.brainId);
      if (!m.ok) continue;
      const bySkill = new Map(m.skills.map(r => [r.skillId, r]));
      let covered = 0;
      let verifiedCount = 0;
      let levelSum = 0;
      let ok = true;
      for (const w of wantSkills) {
        const r = bySkill.get(w);
        if (!r) {
          ok = false;
          continue;
        }
        covered++;
        if (r.verified) verifiedCount++;
        levelSum += r.proficiency.levelIndex;
        if (r.proficiency.levelIndex < minIdx) ok = false;
        if (req.requireVerified && !r.verified) ok = false;
      }
      if (!covered) continue;
      if (!ok && req.strict !== false) continue;
      const score = covered / wantSkills.length * 50 + verifiedCount / wantSkills.length * 30 + levelSum / (wantSkills.length * 4) * 20;
      out.push({
        brainId: item.brainId,
        version: item.version,
        score: Number(score.toFixed(2)),
        covered,
        wanted: wantSkills.length,
        verified: verifiedCount,
        reason: `${covered}/${wantSkills.length} skills declared, ${verifiedCount} verified by measured evidence`,
      });
    }
    return out.sort((a, b) => b.score - a.score || a.brainId.localeCompare(b.brainId));
  }

  // Brain Factory hook: which skills in a definition are not in the registry yet.
  function validateBrainSkills(definition) {
    const d = definition || {};
    const ids = [].concat(d.skills || [], d.supportedLanguages || [], d.frameworks || []).map(x => String(x).trim().toLowerCase()).filter(Boolean);
    const unknown = [...new Set(ids.filter(i => !skills.has(i)))];
    return { ok: unknown.length === 0, unknown };
  }

  // ---------- Skill packages (JSON only, never code) ----------

  function exportPackage(ids) {
    const want = (Array.isArray(ids) && ids.length ? ids : [...skills.keys()]).map(x => String(x).trim().toLowerCase());
    const entries = [];
    for (const id of want) {
      const rec = skills.get(id);
      if (!rec) continue;
      for (const v of [...rec.versions.keys()].sort(compareSemver)) entries.push(JSON.parse(JSON.stringify(rec.versions.get(v))));
    }
    return { schema: 'forge.skillpackage', schemaVersion: 1, exportedAt: Date.now(), skills: entries };
  }

  function importPackage(pkg, opts = {}) {
    const report = { ok: false, dryRun: Boolean(opts.dryRun), accepted: [], rejected: [], conflicts: [] };
    if (!pkg || typeof pkg !== 'object' || pkg.schema !== 'forge.skillpackage' || !Array.isArray(pkg.skills)) {
      report.error = 'Not a forge.skillpackage.';
      return report;
    }
    if (pkg.skills.length > 500) {
      report.error = 'Package too large (max 500 entries).';
      return report;
    }
    const pending = new Map();
    const clean = [];
    for (const raw of pkg.skills) {
      try {
        if (raw && typeof raw === 'object' && Object.values(raw).some(v => typeof v === 'function')) throw fail('PACKAGE_CODE', 'Functions are not allowed in packages.');
        const e = sanitizeEntry(raw);
        const rec = skills.get(e.id);
        if (rec && rec.versions.has(e.version) && JSON.stringify(rec.versions.get(e.version)) !== JSON.stringify(e)) {
          report.conflicts.push(`${e.id}@${e.version}`);
          continue;
        }
        if (rec && rec.kind !== e.kind) {
          report.conflicts.push(`${e.id} kind ${rec.kind} vs ${e.kind}`);
          continue;
        }
        pending.set(e.id, e);
        clean.push(e);
      } catch (err) {
        report.rejected.push({ id: raw && raw.id ? String(raw.id).slice(0, 40) : '?', error: text(err && err.message, 160) });
      }
    }
    const cyclic = clean.filter(e => wouldCycle(e.id, e.dependsOn, pending));
    for (const e of cyclic) {
      report.rejected.push({ id: e.id, error: 'circular dependency' });
      pending.delete(e.id);
    }
    const final = clean.filter(e => pending.has(e.id));
    final.forEach(e => report.accepted.push(`${e.id}@${e.version}`));
    report.ok = report.conflicts.length === 0 && report.rejected.length === 0;
    if (opts.dryRun || !final.length) return report;
    if (!opts.allowPartial && !report.ok) {
      report.error = 'Package has conflicts or rejected entries; nothing imported (set allowPartial to import the valid ones).';
      report.accepted = [];
      return report;
    }
    for (const e of final) registerSkill(e, { skipPersist: true });
    persist();
    return report;
  }

  function restoreFromStorage() {
    if (!Forge.storage || typeof Forge.storage.readJson !== 'function') return;
    const saved = Forge.storage.readJson(STORAGE_KEY, null);
    if (!saved || typeof saved !== 'object' || saved.schemaVersion !== 1) return;
    for (const raw of Array.isArray(saved.skills) ? saved.skills : []) {
      try {
        registerSkill(raw, { skipPersist: true });
      } catch (e) {
        Forge.errors.record(e, 'SKILL_RESTORE_SKIPPED', { id: raw && raw.id });
      }
    }
    for (const row of Array.isArray(saved.evidence) ? saved.evidence : []) {
      try {
        if (!row || !skills.has(String(row.skillId))) continue;
        const b = String(row.brainId || '');
        if (!b || UNSAFE.has(b)) continue;
        for (const e of (Array.isArray(row.list) ? row.list : []).slice(-MAX_EVIDENCE_PER_PAIR)) {
          const score = Number(e.score);
          if (!Number.isFinite(score) || score < 0 || score > 1 || !ALL_SOURCES.has(e.source)) continue;
          if (!evidence.has(b)) evidence.set(b, new Map());
          const bySkill = evidence.get(b);
          if (!bySkill.has(row.skillId)) bySkill.set(row.skillId, []);
          bySkill.get(row.skillId).push({
            testId: text(e.testId, 80),
            score,
            passed: Boolean(e.passed),
            source: e.source,
            counted: COUNTED_SOURCES.has(e.source),
            note: text(e.note, 200),
            at: Number(e.at) || 0,
          });
        }
      } catch (e) {
        Forge.errors.record(e, 'SKILL_EVIDENCE_RESTORE_SKIPPED', {});
      }
    }
  }

  function clearAll() {
    skills.clear();
    evidence.clear();
    labTests.clear();
    persist();
  }

  restoreFromStorage();

  Forge.brain.skills = {
    registerSkill,
    getSkill,
    listSkills,
    getVersions,
    getDependencies,
    detectCycles,
    recordEvidence,
    getEvidence,
    computeProficiency,
    defineLabTest,
    listLabTests,
    runVerification,
    mapBrain,
    matchBrains,
    validateBrainSkills,
    exportPackage,
    importPackage,
    clearAll,
    KINDS: KINDS.slice(),
    LEVELS: LEVELS.slice(),
  };

  Forge.modules.register('brain/skill-registry', {
    layer: 'brain',
    responsibility: 'Language and skill ecosystem: dependency graph, evidence-based proficiency, verification lab, brain-skill matching, JSON skill packages',
    exports: ['Forge.brain.skills'],
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
