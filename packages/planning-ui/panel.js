// @ts-check
// Forge V6 planning UI - panel renderer (P3 UI slice). Additive: it renders one project's spec, task drafts, plan and
// durable run inside its own tab and never touches V5 markup or V5 state.
// Safe DOM only: every node is created with createElement and filled with textContent; no innerHTML, no eval, no
// string-built markup. tests/planning-ui/panel.test.js asserts zero raw innerHTML writes on the panel root.
// This is a console for a manager, not an executor: nothing here runs models, tools or files.

/**
 * @param {{ doc: any, controller: any }} deps
 */
export function createPlanningPanel({ doc, controller }) {
  if (!doc || typeof doc.createElement !== 'function') throw new Error('planning panel: a document is required');
  if (!controller || typeof controller.view !== 'function') throw new Error('planning panel: a controller is required');

  const root = doc.createElement('div');
  root.id = 'plan-root';
  root.className = 'pad';

  // Scoped look for this panel only (every selector starts at #plan-root), injected once. The V5 background art is
  // position:fixed at z-index 0 behind #app, so it shows through any transparent tab and its widgets read as
  // overlapping this panel's rows; a surface of its own fixes that, and the width/margins keep the console from
  // stretching into a mostly empty page. No V5 rule is touched.
  const CSS = [
    '#plan-root{max-width:960px;margin:10px auto 24px;background:#0d1219;border:1px solid #2a3040;border-radius:14px;padding:14px 16px 18px;box-shadow:0 10px 34px rgba(0,0,0,.38)}',
    '#plan-root h3{margin:0 0 10px;font-size:16px}',
    '#plan-root .row{margin:12px 0 4px;font-weight:600;color:#cfe0ff}',
    '#plan-root ul{margin:4px 0 8px;padding-left:18px}',
    '#plan-root li{margin:3px 0;line-height:1.4}',
    '#plan-root input{max-width:100%;margin:2px 6px 2px 0}',
    '#plan-root button{margin:2px 6px 2px 0}',
    '#plan-root .small{color:#9fb0cc}',
    '@media (max-width:560px){#plan-root{margin:8px 6px 16px;padding:10px 10px 14px;border-radius:10px}#plan-root input{width:100%;margin:2px 0 6px}#plan-root button{margin:2px 4px 6px 0}}',
  ].join('\n');
  try {
    const hasStyle = typeof doc.getElementById === 'function' && doc.getElementById('plan-style');
    if (doc.head && typeof doc.head.appendChild === 'function' && !hasStyle) {
      const style = doc.createElement('style');
      style.id = 'plan-style';
      style.textContent = CSS;
      doc.head.appendChild(style);
    }
  } catch { /* a document without a usable head still gets the panel, just unstyled */ }

  /** @param {string} tag @param {Record<string, any>} [props] @param {string} [text] */
  const el = (tag, props, text) => {
    const n = doc.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v === undefined || v === null) continue;
        if (k === 'id' || k === 'className' || k === 'value' || k === 'placeholder' || k === 'title') n[k] = v;
        else n.setAttribute(k, v);
      }
    }
    if (text !== undefined) n.textContent = String(text);
    return n;
  };
  /** @param {string} id @param {string} label @param {() => void} act */
  const button = (id, label, act) => {
    const b = el('button', { id }, label);
    b.addEventListener('click', () => { act(); refresh(); });
    return b;
  };
  /** @param {any} node @param {string} tag @param {string} title @param {any[]} kids */
  const block = (node, tag, title, kids) => {
    node.appendChild(el(tag, null, title));
    for (const k of kids) node.appendChild(k);
    return node;
  };
  const list = (id) => el('ul', { id });

  // ---- static skeleton (built once, so typed text survives every refresh) ----
  const notice = el('div', { id: 'plan-notice', className: 'small' });
  const titleInput = el('input', { id: 'plan-title', placeholder: 'Project title' });
  titleInput.value = String(controller.view().spec.title);
  const reqInput = el('input', { id: 'plan-req', placeholder: 'Requirement text' });
  const asmInput = el('input', { id: 'plan-asm', placeholder: 'Assumption text' });
  const clarInput = el('input', { id: 'plan-clar', placeholder: 'Open question' });
  const taskIdInput = el('input', { id: 'plan-task-id', placeholder: 'task id' });
  const taskDepsInput = el('input', { id: 'plan-task-deps', placeholder: 'deps (a,b)' });
  const taskWritesInput = el('input', { id: 'plan-task-writes', placeholder: 'writes (src/x.js)' });
  const readiness = el('div', { id: 'plan-readiness' });
  const runState = el('div', { id: 'plan-run-state' });
  const reqList = list('plan-requirements');
  const asmList = list('plan-assumptions');
  const clarList = list('plan-clarifications');
  const taskList = list('plan-tasks');
  const timeline = list('plan-timeline');

  // Ids are derived from what already exists, never from a counter: after a reload the counter would restart at 1 and
  // the first add would be refused as a duplicate (review UI-1).
  /** @param {string} prefix @param {string[]} ids */
  const nextId = (prefix, ids) => {
    let max = 0;
    for (const id of ids) {
      const m = /^([a-z]+)(\d+)$/.exec(String(id));
      if (m && m[1] === prefix) max = Math.max(max, Number(m[2]));
    }
    return `${prefix}${max + 1}`;
  };
  // Half-typed clarification answers survive a refresh, because the list is rebuilt on every render (review UI-5).
  /** @type {Map<string, string>} */
  const answerDrafts = new Map();

  const node = el('div');
  block(node, 'h3', 'Plan (V6 P3)', [
    notice,
    el('div', { className: 'row' }, 'Spec'),
    titleInput,
    button('plan-save-title', 'Save title', () => controller.setTitle(titleInput.value)),
    el('div', { className: 'row' }, 'Requirements'),
    reqInput,
    button('plan-add-req', 'Add requirement', () => {
      const text = String(reqInput.value || '').trim();
      if (!text) return;
      const before = controller.view().spec.requirements.length;
      controller.addRequirement({ id: nextId('r', controller.view().spec.requirements.map((/** @type {any} */ r) => r.id)), text });
      // Only clear the box when the requirement actually landed, so a refusal never eats what was typed.
      if (controller.view().spec.requirements.length > before) reqInput.value = '';
    }),
    reqList,
    el('div', { className: 'row' }, 'Assumptions'),
    asmInput,
    button('plan-add-asm', 'Add assumption', () => {
      const text = String(asmInput.value || '').trim();
      if (!text) return;
      const before = controller.view().spec.assumptions.length;
      controller.addAssumption({ id: nextId('a', controller.view().spec.assumptions.map((/** @type {any} */ a) => a.id)), text });
      if (controller.view().spec.assumptions.length > before) asmInput.value = '';
    }),
    asmList,
    el('div', { className: 'row' }, 'Clarifications'),
    clarInput,
    button('plan-ask-clar', 'Ask question', () => {
      const q = String(clarInput.value || '').trim();
      if (!q) return;
      const before = controller.view().spec.clarifications.length;
      controller.askClarification({ id: nextId('c', controller.view().spec.clarifications.map((/** @type {any} */ c) => c.id)), question: q });
      if (controller.view().spec.clarifications.length > before) clarInput.value = '';
    }),
    clarList,
    button('plan-commit', 'Commit spec version', () => controller.commitSpecVersion()),
    el('div', { className: 'row' }, 'Readiness'),
    readiness,
    el('div', { className: 'row' }, 'Tasks'),
    taskIdInput,
    taskDepsInput,
    taskWritesInput,
    button('plan-add-task', 'Add task', () => {
      const id = String(taskIdInput.value || '').trim();
      if (!id) return;
      const csv = (/** @type {string} */ s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
      controller.addTask({ id, deps: csv(taskDepsInput.value), writes: csv(taskWritesInput.value) });
      taskIdInput.value = '';
      taskDepsInput.value = '';
      taskWritesInput.value = '';
    }),
    taskList,
    button('plan-clear-drafts', 'Clear drafts', () => controller.clearDrafts()),
    button('plan-build', 'Build plan', () => controller.buildPlan()),
    el('div', { className: 'row' }, 'Run'),
    button('plan-start', 'Start run', () => controller.startRun()),
    button('plan-step', 'Start ready tasks', () => controller.step()),
    button('plan-cancel', 'Cancel run', () => controller.cancel()),
    button('plan-resume', 'Resume from journal', () => controller.resume()),
    button('plan-reset', 'Reset run', () => controller.resetRun()),
    runState,
    el('div', { className: 'row' }, 'Timeline'),
    timeline,
  ]);
  root.appendChild(node);

  /** @param {any} container */
  const clear = (container) => { container.textContent = ''; };

  function refresh() {
    const v = controller.view();
    notice.textContent = [v.notice, v.storageWarning].filter(Boolean).map(String).join(' - ');
    // The title field is built once so typing survives a refresh; follow the spec when it changes elsewhere (a
    // reload from storage, or a caller driving the controller) unless the field is the one being typed in.
    if (doc.activeElement !== titleInput && titleInput.value !== String(v.spec.title)) titleInput.value = String(v.spec.title);
    readiness.textContent = v.readiness.ready ? 'ready to plan' : `blocked: ${v.readiness.blockers.join('; ')}`;

    clear(reqList);
    for (const r of v.spec.requirements) reqList.appendChild(el('li', null, `${r.id} [${r.priority}] ${r.text}`));

    clear(asmList);
    for (const a of v.spec.assumptions) {
      const li = el('li', null, `${a.id}: ${a.text} - ${a.status}`);
      if (a.status === 'open') {
        li.appendChild(button(`plan-confirm-${a.id}`, 'Confirm', () => controller.resolveAssumption(a.id, 'confirmed')));
        li.appendChild(button(`plan-reject-${a.id}`, 'Reject', () => controller.resolveAssumption(a.id, 'rejected')));
      }
      asmList.appendChild(li);
    }

    clear(clarList);
    for (const c of v.spec.clarifications) {
      const li = el('li', null, `${c.id}: ${c.question} - ${c.status}${c.answer ? `: ${c.answer}` : ''}`);
      if (c.status === 'open') {
        const answer = el('input', { id: `plan-answer-${c.id}`, placeholder: 'answer' });
        answer.value = answerDrafts.get(c.id) || '';
        answer.addEventListener('input', () => answerDrafts.set(c.id, String(answer.value || '')));
        li.appendChild(answer);
        li.appendChild(button(`plan-send-answer-${c.id}`, 'Answer', () => {
          const text = String(answer.value || '').trim();
          if (!text) return;
          answerDrafts.delete(c.id);
          controller.answerClarification(c.id, text);
          refresh();
        }));
      }
      clarList.appendChild(li);
    }

    clear(taskList);
    // Drafts are shown before a plan exists, so a bad draft is visible and removable instead of invisible (review UI-2).
    const rows = v.tasks.length ? v.tasks : v.drafts.map((/** @type {any} */ d) => ({ id: d.id, title: d.title, status: 'draft', attempts: 0, lastError: undefined }));
    for (const t of rows) {
      const li = el('li', null, `${t.id} ${t.title} - ${t.status}${t.attempts ? ` (attempts ${t.attempts})` : ''}${t.lastError ? ` - ${t.lastError}` : ''}`);
      if (t.status === 'running') {
        li.appendChild(button(`plan-done-${t.id}`, 'Done', () => controller.complete(t.id)));
        li.appendChild(button(`plan-fail-${t.id}`, 'Fail', () => controller.fail(t.id)));
      }
      if (t.status === 'conflict') li.appendChild(button(`plan-resolve-${t.id}`, 'Resolve conflict', () => controller.resolveConflict(t.id)));
      // While there is no run, a draft can always be taken back out: a bad draft must never be a dead end (review UI-2).
      if (!v.hasRun) li.appendChild(button(`plan-remove-${t.id}`, 'Remove', () => controller.removeDraft(t.id)));
      taskList.appendChild(li);
    }
    if (!rows.length) taskList.appendChild(el('li', null, v.validation.valid ? 'plan valid, not built' : 'no tasks yet'));

    runState.textContent = `${v.hasRun ? 'run open' : 'no run'}${v.cancelled ? ', cancelled' : ''}${v.finished ? ', finished' : ''}; journal ${v.journalOk ? 'verified' : 'CORRUPT'}`;

    clear(timeline);
    for (const r of v.timeline) timeline.appendChild(el('li', null, `${r.seq}. ${r.summary}`));
    if (!v.timeline.length) timeline.appendChild(el('li', null, 'empty'));
    return v;
  }

  return {
    root,
    /** @param {any} parent */
    mount(parent) {
      if (!parent || typeof parent.appendChild !== 'function') throw new Error('planning panel: mount target required');
      parent.appendChild(root);
      refresh();
      return root;
    },
    render: refresh,
    refresh,
    view: () => controller.view(),
  };
}
