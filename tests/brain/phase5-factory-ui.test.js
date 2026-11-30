import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const clone = v => JSON.parse(JSON.stringify(v));

test('Phase 5 Factory UI: full safe-DOM creation, edit, cancel, approve, registry sync, templates, and IDE non-regression', async () => {
  // Confirmations: [false (cancel? no, button directly cancels), true (approve register)]
  const rt = createForgeRuntime({ confirms: [true, true] });
  try {
    // 1. Open Factory tab via real nav click
    rt.run(`document.querySelector('nav button[data-t="factory"]').click()`);
    const snap1 = clone(rt.run('Forge.brain.factoryUi.getStateSnapshot()'));
    assert.equal(snap1.mounted, true);

    const factoryRoot = rt.document.querySelector('#factory-root');
    assert.equal(factoryRoot._rawInnerHTMLWrites.length, 0);

    // 2. Write NL description & generate preview
    rt.run(`Forge.brain.factoryUi.setPrompt('Create a database and PostgreSQL query optimization brain')`);
    await rt.run('Forge.brain.factoryUi.generateDraft()');
    const snap2 = clone(rt.run('Forge.brain.factoryUi.getStateSnapshot()'));
    assert.equal(snap2.hasActivePreview, true);
    assert.match(factoryRoot.textContent, /Contract: VALID/);
    assert.match(factoryRoot.textContent, /Security: PASSED/);

    // 3. Edit fields in UI and re-validate
    rt.run(`document.querySelector('[data-factory-field="brainId"]').value = 'custom.pg-dba'`);
    rt.run(`document.querySelector('[data-factory-field="displayName"]').value = 'PostgreSQL DBA Brain'`);
    await rt.run(`document.querySelector('#factory-update-btn').onclick()`);
    assert.match(factoryRoot.textContent, /custom\.pg-dba/);

    // 4. Cancel registration -> must NOT register brain
    rt.run(`document.querySelector('#factory-cancel-btn').click()`);
    assert.equal(rt.run('Forge.brain.registry.get("custom.pg-dba")'), null);

    // 5. Re-generate, set deterministic brainId, and Approve & Register
    rt.run(`Forge.brain.factoryUi.setPrompt('Create a PostgreSQL optimization brain')`);
    await rt.run('Forge.brain.factoryUi.generateDraft()');
    rt.run(`document.querySelector('[data-factory-field="brainId"]').value = 'custom.pg-dba'`);
    await rt.run(`document.querySelector('#factory-update-btn').onclick()`);
    await rt.run(`document.querySelector('#factory-approve-btn').onclick()`);

    assert.ok(rt.run('Forge.brain.registry.get("custom.pg-dba")'));
    assert.equal(factoryRoot._rawInnerHTMLWrites.length, 0);

    // 6. Verify new brain appears inside Brains tab (#t-brains)
    rt.run(`document.querySelector('nav button[data-t="brains"]').click()`);
    const brainsText = rt.document.querySelector('#brains-root').textContent;
    assert.match(brainsText, /custom\.pg-dba/);

    // 7. Open Manage & Versions sub-tab, create version 1.0.1 via Factory API & verify UI renders version ledger + export
    await rt.run(`Forge.brain.factory.createBrainVersion('custom.pg-dba', { version: '1.0.1', description: 'PostgreSQL index & vacuum specialist' }, { confirmFn: () => true, skipModelProbe: true })`);
    rt.run(`Forge.brain.factoryUi.setSubTab('manage')`);
    const manageSelectBtn = rt.document.querySelector('[data-manage-brain="custom.pg-dba"]');
    assert.ok(manageSelectBtn);
    manageSelectBtn.click();
    assert.match(factoryRoot.textContent, /1\.0\.0, 1\.0\.1/);

    // 8. Save custom template via Factory API, register unseen metadata (Zig / solidjs), and confirm Templates tab renders cleanly
    rt.run(`Forge.brain.factory.saveTemplate({ templateId: 'template.dba', name: 'DBA Template', brainType: 'domain', defaultCapabilities: ['database.design', 'code.review'] })`);
    rt.run(`Forge.brain.capabilities.registerMetadata('languages', 'zig')`);
    rt.run(`Forge.brain.factoryUi.setSubTab('templates')`);
    assert.match(factoryRoot.textContent, /DBA Template/);
    assert.ok(clone(rt.run(`Forge.brain.capabilities.listMetadata('languages')`)).some(m => m.id === 'zig'));
    assert.match(factoryRoot.textContent, /Languages: [1-9]\d*/);

    // 9. Existing IDE & Preview tabs remain intact
    rt.run(`Forge.state.replaceFiles({ 'index.html': '<h2>OK</h2>' }, 'p5-ui-check')`);
    rt.run(`document.querySelector('nav button[data-t="code"]').click()`);
    assert.ok(rt.document.querySelector('#ide-shell'));
    rt.run(`document.querySelector('nav button[data-t="prev"]').click()`);
    assert.match(rt.document.querySelector('#frame').srcdoc, /<h2>OK<\/h2>/);
  } finally {
    rt.destroy();
  }
});
