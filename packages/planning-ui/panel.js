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

  let reqSeq = 0;
  let asmSeq = 0;
  let clarSeq = 0;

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
      reqSeq += 1;
      controller.addRequirement({ id: `r${reqSeq}`, text });
      reqInput.value = '';
    }),
    reqList,
    el('div', { className: 'row' }, 'Assumptions'),
    asmInput,
    button('plan-add-asm', 'Add assumption', () => {
      const text = String(asmInput.value || '').trim();
      if (!text) return;
      asmSeq += 1;
      controller.addAssumption({ id: `a${asmSeq}`, text });
      asmInput.value = '';
    }),
    asmList,
    el('div', { className: 'row' }, 'Clarifications'),
    clarInput,
    button('plan-ask-clar', 'Ask question', () => {
      const q = String(clarInput.value || '').trim();
      if (!q) return;
      clarSeq += 1;
      controller.askClarification({ id: `c${clarSeq}`, question: q });
      clarInput.value = '';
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
    notice.textContent = v.notice ? String(v.notice) : '';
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
        li.appendChild(answer);
        li.appendChild(button(`plan-send-answer-${c.id}`, 'Answer', () => controller.answerClarification(c.id, String(answer.value || ''))));
      }
      clarList.appendChild(li);
    }

    clear(taskList);
    for (const t of v.tasks) {
      const li = el('li', null, `${t.id} ${t.title} - ${t.status}${t.attempts ? ` (attempts ${t.attempts})` : ''}${t.lastError ? ` - ${t.lastError}` : ''}`);
      if (t.status === 'running') {
        li.appendChild(button(`plan-done-${t.id}`, 'Done', () => controller.complete(t.id)));
        li.appendChild(button(`plan-fail-${t.id}`, 'Fail', () => controller.fail(t.id)));
      }
      if (t.status === 'conflict') li.appendChild(button(`plan-resolve-${t.id}`, 'Resolve conflict', () => controller.resolveConflict(t.id)));
      taskList.appendChild(li);
    }
    if (!v.tasks.length) taskList.appendChild(el('li', null, v.validation.valid ? 'plan valid, not built' : 'no tasks yet'));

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
