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
    // The kill switch also takes the empty tab away: no nav button that opens a blank page (review minor).
    assert.equal(rt.document.querySelector('#nav button[data-t="plan"]'), null);
    assert.equal(rt.document.querySelector('#t-plan'), null);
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


test('P3 planning panel: ids come from stored state, so the first add after a reload is not a duplicate (review UI-1)', () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`document.querySelector('#plan-req').value = 'first requirement'`);
    rt.run(`document.querySelector('#plan-add-req').click()`);
    const saved = rt.localStorage._dump();
    const rt2 = createForgeRuntime({ localStorage: saved });
    try {
      const c2 = rt2.run('Forge.v6Planning.controller');
      rt2.run(`document.querySelector('#plan-req').value = 'second requirement'`);
      rt2.run(`document.querySelector('#plan-add-req').click()`);
      const v = c2.view();
      assert.deepEqual(JSON.parse(JSON.stringify(v.spec.requirements.map((r) => r.id))), ['r1', 'r2']);
      assert.equal(v.notice, '', 'no duplicate-id refusal after a reload');
      assert.equal(rt2.document.querySelector('#plan-req').value, '', 'the box clears because the add landed');
    } finally { rt2.destroy(); }
  } finally {
    rt.destroy();
  }
});

test('P3 planning panel: a bad draft is refused as it is added and can always be removed or cleared (review UI-2)', () => {
  const rt = createForgeRuntime();
  try {
    const c = rt.run('Forge.v6Planning.controller');
    // An unknown dependency is refused at add time instead of sitting in storage and bricking Build plan.
    rt.run(`document.querySelector('#plan-task-id').value = 't1'`);
    rt.run(`document.querySelector('#plan-task-deps').value = 'nope'`);
    rt.run(`document.querySelector('#plan-add-task').click()`);
    assert.equal(c.view().drafts.length, 0);
    assert.match(rt.document.querySelector('#plan-notice').textContent, /unknown task nope/);

    rt.run(`document.querySelector('#plan-task-id').value = 't1'`);
    rt.run(`document.querySelector('#plan-task-deps').value = ''`);
    rt.run(`document.querySelector('#plan-add-task').click()`);
    assert.equal(c.view().drafts.length, 1);

    // Remove takes one draft back out; Clear drafts empties them all.
    rt.run(`document.querySelector('#plan-remove-t1').click()`);
    assert.equal(c.view().drafts.length, 0);
    for (const id of ['t1', 't2']) {
      rt.run(`document.querySelector('#plan-task-id').value = '${id}'`);
      rt.run(`document.querySelector('#plan-add-task').click()`);
    }
    assert.equal(c.view().drafts.length, 2);
    rt.run(`document.querySelector('#plan-clear-drafts').click()`);
    assert.equal(c.view().drafts.length, 0);
    assert.equal(rt.document.querySelector('#plan-remove-t1'), null, 'no remove control without a draft');
  } finally {
    rt.destroy();
  }
});

test('P3 planning panel: an unreadable stored shape falls back to a clean plan instead of killing the panel (review UI-3)', () => {
  const bad = [
    '{"spec":null}',
    '{"spec":[]}',
    '{"spec":{"title":"x"}}',
    '{"drafts":"nope"}',
    '{"journal":{"a":1}}',
    '"just a string"',
  ];
  for (const raw of bad) {
    const rt = createForgeRuntime({ localStorage: { 'forge.v6.planning': raw } });
    try {
      assert.equal(rt.run('typeof Forge.v6Planning === "object"'), true, `panel mounts for ${raw}`);
      assert.equal(rt.run('Forge.v6PlanningError === undefined'), true, `no mount error for ${raw}`);
      const v = rt.run('Forge.v6Planning.controller').view();
      assert.equal(v.spec.title, 'Untitled project');
      assert.equal(v.drafts.length, 0);
      assert.match(rt.document.querySelector('#plan-notice').textContent, /unreadable/);
      // Still usable: a requirement can be added after the fallback.
      rt.run(`document.querySelector('#plan-req').value = 'after fallback'`);
      rt.run(`document.querySelector('#plan-add-req').click()`);
      assert.equal(rt.run('Forge.v6Planning.controller').view().spec.requirements.length, 1);
    } finally { rt.destroy(); }
  }
});

test('P3 planning controller: a full storage never throws out of a click and says the change is memory-only (review UI-4)', async () => {
  const { createPlanningController } = await import('../../packages/planning-ui/controller.js');
  const { sha256 } = await import('../../packages/planning-ui/sha256.js');
  const full = { getItem: () => null, setItem: () => { const e = new Error('QuotaExceededError: storage is full'); e.name = 'QuotaExceededError'; throw e; } };
  const c = createPlanningController({ storage: full, hash: sha256 });
  assert.doesNotThrow(() => c.addRequirement({ id: 'r1', text: 'kept in memory' }));
  const v = c.view();
  assert.equal(v.spec.requirements.length, 1);
  assert.match(v.storageWarning, /not accepting writes/);
  assert.match(v.storageWarning, /memory only/);
  // The journal append path is the one that used to throw uncaught: start a run and step it under a full storage.
  c.addTask({ id: 't1', writes: ['src/a.js'] });
  c.buildPlan();
  c.startRun();
  assert.doesNotThrow(() => c.step());
  assert.equal(c.view().tasks[0].status, 'running');
  assert.match(c.view().storageWarning, /not accepting writes/);
});

test('P3 planning panel: a half-typed clarification answer survives a refresh (review UI-5)', () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`document.querySelector('#plan-clar').value = 'Which currency?'`);
    rt.run(`document.querySelector('#plan-ask-clar').click()`);
    const input = rt.document.querySelector('#plan-answer-c1');
    input.value = 'half typed answer';
    // What typing does in a real page: the input event is what the panel listens to.
    input.listeners.get('input')[0]({ type: 'input' });
    rt.run('Forge.v6Planning.panel.refresh()');
    assert.equal(rt.document.querySelector('#plan-answer-c1').value, 'half typed answer');
    // Answering consumes the draft, so a later refresh does not resurrect stale text.
    rt.run(`document.querySelector('#plan-send-answer-c1').click()`);
    assert.equal(rt.run('Forge.v6Planning.controller').view().spec.clarifications[0].status, 'answered');
    assert.match(rt.document.querySelector('#plan-clarifications').textContent, /answered: half typed answer/);
  } finally {
    rt.destroy();
  }
});

test('P3 planning panel: changing drafts after Build plan invalidates the plan, so Start run cannot launch a stale one', () => {
  const rt = createForgeRuntime();
  try {
    const c = rt.run('Forge.v6Planning.controller');
    rt.run(`document.querySelector('#plan-req').value = 'ship it'`);
    rt.run(`document.querySelector('#plan-add-req').click()`);
    rt.run(`document.querySelector('#plan-task-id').value = 't1'`);
    rt.run(`document.querySelector('#plan-task-writes').value = 'src/a.js'`);
    rt.run(`document.querySelector('#plan-add-task').click()`);
    rt.run(`document.querySelector('#plan-build').click()`);
    assert.equal(c.view().tasks.length, 1, 'the plan is built');
    // Clear drafts used to leave the built plan live: task rows then answered E_CONFLICT and Start run launched it.
    rt.run(`document.querySelector('#plan-clear-drafts').click()`);
    const v = c.view();
    assert.equal(v.drafts.length, 0);
    assert.equal(v.tasks.length, 0, 'no stale plan survives a draft change');
    assert.match(rt.document.querySelector('#plan-tasks').textContent, /no tasks yet/);
    rt.run(`document.querySelector('#plan-start').click()`);
    assert.match(rt.document.querySelector('#plan-notice').textContent, /build the plan first/);
    assert.equal(c.view().hasRun, false);
    // Same for Remove: rebuilding is required after any draft change.
    rt.run(`document.querySelector('#plan-task-id').value = 't1'`);
    rt.run(`document.querySelector('#plan-add-task').click()`);
    rt.run(`document.querySelector('#plan-build').click()`);
    assert.equal(c.view().tasks.length, 1);
    rt.run(`document.querySelector('#plan-remove-t1').click()`);
    assert.equal(c.view().tasks.length, 0);
    rt.run(`document.querySelector('#plan-start').click()`);
    assert.match(rt.document.querySelector('#plan-notice').textContent, /build the plan first/);
  } finally {
    rt.destroy();
  }
});
