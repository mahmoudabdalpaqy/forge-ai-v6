import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const clone = v => JSON.parse(JSON.stringify(v));

function openSkills(rt) {
  rt.run(`document.querySelector('nav button[data-t="skills"]').click()`);
  return rt.document.querySelector('#skills-root');
}

test('Skills UI: browse, register (cancel + confirm), detail, no innerHTML', async () => {
  const rt = createForgeRuntime({ confirms: [false, true] });
  try {
    const rootEl = openSkills(rt);
    const snap = clone(rt.run('Forge.brain.skillsUi.getStateSnapshot()'));
    assert.equal(snap.mounted, true);
    assert.equal(snap.activeSubTab, 'browse');
    assert.match(rootEl.textContent, /Nothing registered yet/);

    // Register tab: cancel first (confirm -> false)
    rt.run(`Forge.brain.skillsUi.setSubTab('register')`);
    rt.run(`document.querySelector('[data-skills-field="id"]').value = 'python'`);
    rt.run(`document.querySelector('[data-skills-field="label"]').value = 'Python'`);
    rt.run(`document.querySelector('[data-skills-field="description"]').value = 'Python language work'`);
    rt.run(`document.querySelector('#skills-register-btn').click()`);
    assert.equal(rt.run(`Forge.brain.skills.getSkill('python')`), null);
    assert.match(rootEl.textContent, /cancelled/i);

    // Confirm (confirm -> true)
    rt.run(`document.querySelector('[data-skills-field="id"]').value = 'python'`);
    rt.run(`document.querySelector('#skills-register-btn').click()`);
    assert.ok(rt.run(`Forge.brain.skills.getSkill('python')`));
    const snap2 = clone(rt.run('Forge.brain.skillsUi.getStateSnapshot()'));
    assert.equal(snap2.activeSubTab, 'browse');
    assert.equal(snap2.selectedSkillId, 'python');
    assert.match(rootEl.textContent, /python@1\.0\.0/);
    assert.match(rootEl.textContent, /unverified/);

    // detail card visible with versions and deps
    assert.match(rootEl.textContent, /Versions: 1\.0\.0/);
    assert.equal(rootEl._rawInnerHTMLWrites.length, 0);
  } finally { rt.destroy(); }
});

test('Skills UI: dependency cycle is refused in the UI', async () => {
  const rt = createForgeRuntime({ confirms: [true, true] });
  try {
    const rootEl = openSkills(rt);
    rt.run(`Forge.brain.skills.registerSkill({ id: 'aaa', kind: 'skill', version: '1.0.0', dependsOn: ['bbb'] })`);
    rt.run(`Forge.brain.skillsUi.setSubTab('register')`);
    rt.run(`document.querySelector('[data-skills-field="id"]').value = 'bbb'`);
    rt.run(`document.querySelector('[data-skills-field="dependsOn"]').value = 'aaa'`);
    rt.run(`document.querySelector('#skills-register-btn').click()`);
    assert.equal(rt.run(`Forge.brain.skills.getSkill('bbb')`), null);
    assert.match(rootEl.textContent, /circular/i);
  } finally { rt.destroy(); }
});

test('Skills UI: lab test runs against a connected adapter and counts evidence', async () => {
  const rt = createForgeRuntime();
  try {
    const rootEl = openSkills(rt);
    rt.run(`Forge.brain.skills.registerSkill({ id: 'python', kind: 'language', version: '1.0.0' })`);
    // connect a fake local model adapter
    rt.run(`Forge.models.registerAdapter({ providerId: 'ollama', adapterType: 'local', displayName: 'Fake',
      healthCheck: async () => ({ available: true, models: ['fake'] }),
      invoke: async req => ({ content: 'here is print hello world output', provider: 'fake-local' }) })`);

    await rt.run(`Forge.models.checkHealth('ollama')`);
    rt.run(`Forge.brain.skillsUi.selectSkill('python')`);
    rt.run(`Forge.brain.skillsUi.setSubTab('lab')`);
    // run is disabled before a test exists
    assert.equal(rt.run(`document.querySelector('#skills-run-btn').disabled`), true);
    rt.run(`document.querySelector('[data-skills-field="testid"]').value = 'smoke-1'`);
    rt.run(`document.querySelector('[data-skills-field="testprompt"]').value = 'Say: hello world'`);
    rt.run(`document.querySelector('[data-skills-field="testmust"]').value = 'hello world'`);
    rt.run(`document.querySelector('#skills-addtest-btn').click()`);
    assert.match(rootEl.textContent, /smoke-1/);

    rt.run(`document.querySelector('[data-skills-field="labbrain"]').value = 'core.coder'`);
    await rt.run(`document.querySelector('#skills-run-btn').click()`);
    await new Promise(r => setTimeout(r, 300));
    const prof = clone(rt.run(`Forge.brain.skills.computeProficiency('core.coder', 'python')`));
    assert.equal(prof.evidenceCount, 1);
    assert.ok(prof.levelIndex >= 1);
    assert.match(rootEl.textContent, /smoke-1: score 1 PASS \(counted\)/);
    assert.equal(rootEl._rawInnerHTMLWrites.length, 0);
  } finally { rt.destroy(); }
});

test('Skills UI: lab refuses to run without a connected model and records nothing', async () => {
  const rt = createForgeRuntime();
  try {
    const rootEl = openSkills(rt);
    rt.run(`Forge.brain.skills.registerSkill({ id: 'python', kind: 'language', version: '1.0.0' })`);
    rt.run(`Forge.brain.skills.defineLabTest('python', { id: 't1', prompt: 'x', check: () => true })`);
    rt.run(`Forge.brain.skillsUi.selectSkill('python')`);
    rt.run(`Forge.brain.skillsUi.setSubTab('lab')`);
    rt.run(`document.querySelector('[data-skills-field="labbrain"]').value = 'core.coder'`);
    await rt.run(`document.querySelector('#skills-run-btn').click()`);
    await new Promise(r => setTimeout(r, 200));
    assert.match(rootEl.textContent, /No model connected yet/);
    assert.equal(rt.run(`Forge.brain.skills.getEvidence('core.coder', 'python').length`), 0);
  } finally { rt.destroy(); }
});

test('Skills UI: export then import review then confirm; kill switch hides the tab', async () => {
  const rt = createForgeRuntime({ confirms: [true] });
  try {
    const rootEl = openSkills(rt);
    rt.run(`Forge.brain.skills.registerSkill({ id: 'rust', kind: 'language', version: '1.0.0' })`);
    rt.run(`Forge.brain.skillsUi.setSubTab('package')`);
    rt.run(`document.querySelector('#skills-export-btn').click()`);
    const json = rt.run(`document.querySelector('[data-skills-field="package"]').value`);
    assert.match(json, /forge\.skillpackage/);
    assert.match(json, /"rust"/);

    // clear registry in-memory, then import the package back through the UI
    rt.run(`Forge.brain.skills.clearAll()`);
    assert.equal(rt.run(`Forge.brain.skills.getSkill('rust')`), null);
    rt.run(`document.querySelector('#skills-import-btn').click()`);
    assert.match(rootEl.textContent, /Import review/);
    assert.match(rootEl.textContent, /accept: rust@1\.0\.0/);
    assert.equal(rt.run(`Forge.brain.skills.getSkill('rust')`), null); // dry run imported nothing
    rt.run(`document.querySelector('#skills-import-confirm-btn').click()`);
    assert.ok(rt.run(`Forge.brain.skills.getSkill('rust')`));
    assert.equal(rootEl._rawInnerHTMLWrites.length, 0);
  } finally { rt.destroy(); }

  const rt2 = createForgeRuntime({ localStorage: { 'forge.skillsui': 'off' } });
  try {
    const btn = rt2.run(`document.querySelector('nav button[data-t="skills"]')`);
    assert.equal(btn.style.display, 'none');
  } finally { rt2.destroy(); }
});
