import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

test('P3 planning panel: mounted additively in its own tab, safe DOM only, spec -> plan -> durable run end to end', () => {
  const rt = createForgeRuntime();
  try {
    // The panel is loaded by index.html (bundle + loader) and mounts into #plan-host.
    assert.equal(rt.run('typeof Forge.v6Planning === "object" && typeof Forge.v6Planning.controller === "object"'), true);
    assert.equal(rt.run('Forge.v6PlanningError === undefined'), true);
    const root = rt.document.querySelector('#plan-root');
    assert.ok(root, 'panel root mounted');
    const c = rt.run('Forge.v6Planning.controller');

    // Real nav click switches to the Plan tab and leaves the V5 tab handler intact.
    rt.run(`document.querySelector('nav button[data-t="plan"]').click()`);
    assert.equal(rt.run('Forge.state.ui.activeTab'), 'plan');
    assert.equal(rt.document.querySelector('#t-plan').classList.contains('on'), true);
    assert.equal(rt.document.querySelector('#t-chat').classList.contains('on'), false);

    // V5 state is untouched by any of this.
    assert.equal(rt.run('Object.keys(Forge.state.files).length'), 0);
    assert.equal(rt.run('Forge.state.hist.length'), 0);

    // Spec work through the panel's own buttons.
    rt.run(`document.querySelector('#plan-title').value = 'Ship the ledger'`);
    rt.run(`document.querySelector('#plan-save-title').click()`);
    assert.equal(c.view().spec.title, 'Ship the ledger');

    rt.run(`document.querySelector('#plan-req').value = 'Record every entry'`);
    rt.run(`document.querySelector('#plan-add-req').click()`);
    assert.equal(c.view().spec.requirements.length, 1);
    assert.match(root.textContent, /r1 \[should\] Record every entry/);

    rt.run(`document.querySelector('#plan-asm').value = 'Single currency'`);
    rt.run(`document.querySelector('#plan-add-asm').click()`);
    assert.match(root.textContent, /a1: Single currency - open/);
    rt.run(`document.querySelector('#plan-confirm-a1').click()`);
    assert.equal(c.view().spec.assumptions[0].status, 'confirmed');
    assert.match(root.textContent, /a1: Single currency - confirmed/);

    rt.run(`document.querySelector('#plan-clar').value = 'Which currency?'`);
    rt.run(`document.querySelector('#plan-ask-clar').click()`);
    assert.equal(c.view().readiness.ready, true);
    rt.run(`document.querySelector('#plan-answer-c1').value = 'EGP'`);
    rt.run(`document.querySelector('#plan-send-answer-c1').click()`);
    assert.equal(c.view().spec.clarifications[0].status, 'answered');

    // Spec versions: the first commit lands, the second is refused (nothing changed) and says so in the notice.
    rt.run(`document.querySelector('#plan-commit').click()`);
    assert.equal(c.view().spec.versions.length, 1);
    rt.run(`document.querySelector('#plan-commit').click()`);
    assert.equal(c.view().spec.versions.length, 1);
    assert.match(root.textContent, /nothing changed since the last version/);

    // Tasks, plan, run: t2 depends on t1.
    rt.run(`document.querySelector('#plan-task-id').value = 't1'`);
    rt.run(`document.querySelector('#plan-task-writes').value = 'src/a.js'`);
    rt.run(`document.querySelector('#plan-add-task').click()`);
    rt.run(`document.querySelector('#plan-task-id').value = 't2'`);
    rt.run(`document.querySelector('#plan-task-deps').value = 't1'`);
    rt.run(`document.querySelector('#plan-task-writes').value = 'src/b.js'`);
    rt.run(`document.querySelector('#plan-add-task').click()`);
    assert.equal(c.view().drafts.length, 2);

    rt.run(`document.querySelector('#plan-build').click()`);
    assert.equal(c.view().tasks.length, 2);
    // vm-realm arrays: compare through JSON so the assertion is about values, not prototypes.
    assert.deepEqual(JSON.parse(JSON.stringify(c.view().levels)), [['t1'], ['t2']]);

    rt.run(`document.querySelector('#plan-start').click()`);
    assert.equal(c.view().hasRun, true);
    rt.run(`document.querySelector('#plan-step').click()`);
    assert.equal(c.view().tasks.find((t) => t.id === 't1').status, 'running');
    assert.equal(c.view().tasks.find((t) => t.id === 't2').status, 'pending');
    rt.run(`document.querySelector('#plan-done-t1').click()`);
    rt.run(`document.querySelector('#plan-step').click()`);
    rt.run(`document.querySelector('#plan-done-t2').click()`);
    const done = c.view();
    assert.equal(done.finished, true);
    assert.equal(done.journalOk, true);
    assert.ok(done.timeline.length >= 4, 'journal recorded the run');
    assert.match(root.textContent, /run open, finished; journal verified/);

    // Additive proof: nothing the panel did touched V5 state, and it never wrote raw HTML.
    assert.equal(rt.run('Object.keys(Forge.state.files).length'), 0);
    assert.equal(rt.run('Forge.state.hist.length'), 0);
    assert.equal(root._rawInnerHTMLWrites.length, 0);
    assert.equal(rt.document.querySelector('#plan-host')._rawInnerHTMLWrites.length, 0);

    // Crash / reload: a fresh app instance replays the journal it saved and keeps the run's history.
    const saved = rt.localStorage._dump();
    const rt2 = createForgeRuntime({ localStorage: saved });
    try {
      const c2 = rt2.run('Forge.v6Planning.controller');
      const v2 = c2.view();
      assert.equal(v2.hasRun, true);
      assert.equal(v2.journalOk, true);
      assert.ok(v2.timeline.length >= 4, 'journal survived the reload');
      assert.equal(v2.tasks.find((t) => t.id === 't1').status, 'done');
      assert.match(rt2.document.querySelector('#plan-root').textContent, /t1 t1 - done/);
    } finally { rt2.destroy(); }
  } finally {
    rt.destroy();
  }
});

test('P3 planning panel: FORGE_V6_DISABLE keeps the panel out and leaves V5 running', () => {
  const rt = createForgeRuntime({ globals: { FORGE_V6_DISABLE: true } });
  try {
    assert.equal(rt.run('Forge.v6Planning'), undefined);
    assert.equal(rt.run('Forge.v6PlanningDisabled'), true);
    assert.equal(rt.document.querySelector('#plan-root'), null);
    rt.run(`document.querySelector('nav button[data-t="code"]').click()`);
    assert.equal(rt.run('Forge.state.ui.activeTab'), 'code');
    assert.equal(rt.run('typeof Forge.ai.ask === "function"'), true);
  } finally {
    rt.destroy();
  }
});

test('P3 planning panel: the title field follows the spec when it changes outside the field (a reload or a caller)', () => {
  const rt = createForgeRuntime();
  try {
    const c = rt.run('Forge.v6Planning.controller');
    // A refresh never overwrites the field the person is typing in.
    rt.run(`document.querySelector('#plan-title').focus()`);
    rt.run(`document.querySelector('#plan-title').value = 'half typed'`);
    rt.run(`Forge.v6Planning.panel.refresh()`);
    assert.equal(rt.run(`document.querySelector('#plan-title').value`), 'half typed');
    // A change made elsewhere (what a reload from storage does) shows up in the field.
    rt.run(`document.querySelector('#plan-title').blur()`);
    c.setTitle('Reloaded project');
    rt.run(`Forge.v6Planning.panel.refresh()`);
    assert.equal(rt.run(`document.querySelector('#plan-title').value`), 'Reloaded project');
    assert.equal(c.view().spec.title, 'Reloaded project');
  } finally {
    rt.destroy();
  }
});

test('P3 planning panel: its look is one scoped style, every selector rooted at #plan-root, injected once', () => {
  const rt = createForgeRuntime();
  try {
    const styles = rt.document.head.children.filter((c) => c.tagName === 'STYLE' && c.id === 'plan-style');
    assert.equal(styles.length, 1, 'exactly one plan style element');
    const css = styles[0].textContent;
    // Nothing here may reach a V5 element: every rule selector is rooted at the panel's own id.
    const selectors = css.split('}').map((chunk) => chunk.split('{')[0].trim()).filter(Boolean)
      .flatMap((chunk) => chunk.split(',').map((x) => x.trim()))
      .filter((sel) => !sel.startsWith('@'));
    assert.ok(selectors.length > 0, 'the style has rules');
    for (const sel of selectors) assert.match(sel, /^#plan-root\b/, `selector is scoped: ${sel}`);
    // The panel owns a surface, which is what stops the fixed V5 background art reading as an overlap.
    assert.match(css, /#plan-root\{[^}]*background:/);
    // Re-mounting does not stack a second copy.
    rt.run(`Forge.v6Planning.panel.mount(document.querySelector('#plan-host'))`);
    assert.equal(rt.document.head.children.filter((c) => c.id === 'plan-style').length, 1);
  } finally {
    rt.destroy();
  }
});
