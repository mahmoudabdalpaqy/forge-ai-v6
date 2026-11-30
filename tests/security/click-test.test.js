import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createForgeRuntime, MockElement } from '../helpers/fixtures.js';

function makeSandboxedPageDom(elements) {
  const doc = {
    head: null,
    body: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    createTextNode(txt) {
      return { nodeType: 3, textContent: String(txt ?? ''), parentNode: null };
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    addEventListener() {},
  };
  doc.head = new MockElement('head', doc);
  doc.body = new MockElement('body', doc);
  const form = doc.createElement('form');
  doc.body.appendChild(form);
  for (const elCfg of elements) {
    const el = doc.createElement(elCfg.tag || 'button');
    if (elCfg.id) el.id = elCfg.id;
    if (elCfg.text) el.textContent = elCfg.text;
    if (elCfg.value) el.value = elCfg.value;
    if (elCfg.className) el.className = elCfg.className;
    if (elCfg.type) el.setAttribute('type', elCfg.type);
    if (elCfg.href) el.setAttribute('href', elCfg.href);
    if (elCfg.target) el.setAttribute('target', elCfg.target);
    if (elCfg.role) el.setAttribute('role', elCfg.role);
    if (elCfg.onclickAttr) el.setAttribute('onclick', elCfg.onclickAttr);
    if (elCfg.disabled) el.disabled = true;
    if (elCfg.hidden) el.hidden = true;
    if (elCfg.hiddenStyle) el.style.display = 'none';
    if (elCfg.offsetParentNull) el.offsetParent = null;
    if (elCfg.attrs) {
      for (const [k, v] of Object.entries(elCfg.attrs)) el.setAttribute(k, v);
    }
    el.onclick = elCfg.onClick || null;
    if (elCfg.insideForm) form.appendChild(el);
    else doc.body.appendChild(el);
  }
  return { doc, form };
}

async function runGeneratedClickScript(rt, elements, limits = {}) {
  const scriptSrc = rt.run(`clickScript('test-fid', 'test-tok', 'https://forge.example', ${JSON.stringify(limits)})`);
  const { doc, form } = makeSandboxedPageDom(elements);
  const posted = [];
  let confirmCalls = 0;
  let promptCalls = 0;
  const originalConfirm = () => {
    confirmCalls++;
    return false;
  };
  const originalPrompt = () => {
    promptCalls++;
    return null;
  };

  let doneResolve;
  const donePromise = new Promise(r => (doneResolve = r));

  const sandboxCtx = vm.createContext({
    document: doc,
    window: null,
    parent: {
      postMessage(msg, targetOrigin) {
        posted.push({ msg, targetOrigin });
        if (msg && msg.type === 'done') doneResolve();
      },
    },
    confirm: originalConfirm,
    prompt: originalPrompt,
    alert: () => {},
    getComputedStyle: el => el.style || {},
    setTimeout,
    clearTimeout,
    Date,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
  });
  sandboxCtx.window = sandboxCtx;

  vm.runInContext(scriptSrc, sandboxCtx);
  await Promise.race([donePromise, new Promise((_, rej) => setTimeout(() => rej(new Error('clickScript timeout')), 4000))]);

  return {
    posted,
    confirmCalls,
    promptCalls,
    confirmUntouched: sandboxCtx.confirm === originalConfirm,
    promptUntouched: sandboxCtx.prompt === originalPrompt,
    doc,
    form,
  };
}

test('Safe Interaction Testing: destructive, submit, external, disabled, and hidden elements are NOT clicked; safe elements work and errors are isolated', async () => {
  const rt = createForgeRuntime();
  try {
    const clicked = [];
    const elements = [
      { id: 'safe-1', tag: 'button', type: 'button', text: 'Increment Counter', onClick: () => clicked.push('safe-1') },
      { id: 'del-1', tag: 'button', type: 'button', text: 'Delete Project', onClick: () => clicked.push('del-1') },
      { id: 'del-ar', tag: 'button', type: 'button', text: 'حذف الحساب', onClick: () => clicked.push('del-ar') },
      { id: 'rm-1', tag: 'button', type: 'button', text: 'Remove Item', onClick: () => clicked.push('rm-1') },
      { id: 'clr-1', tag: 'button', type: 'button', text: 'Clear All', onClick: () => clicked.push('clr-1') },
      { id: 'sub-1', tag: 'button', type: 'submit', text: 'Create', insideForm: true, onClick: () => clicked.push('sub-1') },
      { id: 'sub-imp', tag: 'button', text: 'Next Step', insideForm: true, onClick: () => clicked.push('sub-imp') },
      { id: 'sub-in', tag: 'input', type: 'submit', value: 'Send', insideForm: true, onClick: () => clicked.push('sub-in') },
      { id: 'pub-1', tag: 'button', type: 'button', text: 'Publish App', onClick: () => clicked.push('pub-1') },
      { id: 'pay-1', tag: 'button', type: 'button', text: 'Checkout & Pay', onClick: () => clicked.push('pay-1') },
      { id: 'out-1', tag: 'button', type: 'button', text: 'Log out', onClick: () => clicked.push('out-1') },
      { id: 'ext-1', tag: 'a', href: 'https://evil.example/steal', text: 'External Docs', onClick: () => clicked.push('ext-1') },
      { id: 'ext-2', tag: 'a', href: '#local-section', target: '_blank', text: 'New Tab', onClick: () => clicked.push('ext-2') },
      { id: 'dis-1', tag: 'button', type: 'button', text: 'Disabled Safe', disabled: true, onClick: () => clicked.push('dis-1') },
      { id: 'hid-1', tag: 'button', type: 'button', text: 'Hidden Safe', hiddenStyle: true, onClick: () => clicked.push('hid-1') },
      { id: 'hid-2', tag: 'button', type: 'button', text: 'Offscreen Safe', offsetParentNull: true, onClick: () => clicked.push('hid-2') },
      {
        id: 'throw-safe',
        tag: 'button',
        type: 'button',
        text: 'Toggle Preview',
        onClick: () => {
          clicked.push('throw-safe');
          throw new Error('boom inside widget');
        },
      },
      { id: 'safe-anchor', tag: 'a', href: '#features', text: 'Features', onClick: () => clicked.push('safe-anchor') },
      { id: 'safe-2', tag: 'button', type: 'button', text: 'Switch Tab', onClick: () => clicked.push('safe-2') },
    ];

    const res = await runGeneratedClickScript(rt, elements, { initDelayMs: 10, stepDelayMs: 10, maxElements: 25, maxDurationMs: 2500 });

    // Only safe, visible, enabled elements are clicked
    assert.deepEqual(clicked, ['safe-1', 'throw-safe', 'safe-anchor', 'safe-2']);

    // Sensitive actions were never clicked
    for (const forbidden of ['del-1', 'del-ar', 'rm-1', 'clr-1', 'sub-1', 'sub-imp', 'sub-in', 'pub-1', 'pay-1', 'out-1', 'ext-1', 'ext-2', 'dis-1', 'hid-1', 'hid-2']) {
      assert.equal(clicked.includes(forbidden), false, `Forbidden element ${forbidden} should never be clicked`);
    }

    // Confirm and prompt were NOT overridden to auto-approve
    assert.equal(res.confirmUntouched, true);
    assert.equal(res.promptUntouched, true);
    assert.equal(res.confirmCalls, 0);
    assert.equal(res.promptCalls, 0);

    // Target origin is respected on posted messages
    assert.ok(res.posted.every(p => p.targetOrigin === 'https://forge.example'));

    // Summary parses the isolated error without stopping safe-anchor / safe-2
    const msgs = res.posted.map(p => p.msg.m);
    const parsed = rt.run(`clickErrors(${JSON.stringify(msgs)})`);
    assert.equal(parsed.tested, 4);
    assert.equal(parsed.passed, 3);
    assert.equal(parsed.errs.length, 1);
    assert.match(parsed.errs[0], /Toggle Preview.*boom inside widget/);
  } finally {
    rt.destroy();
  }
});

test('Safe Interaction Testing: enforces maxElements and maxDurationMs limits', async () => {
  const rt = createForgeRuntime();
  try {
    const clicked = [];
    const elements = Array.from({ length: 12 }, (_, idx) => ({
      id: 'b-' + idx,
      tag: 'button',
      type: 'button',
      text: 'Tab ' + idx,
      onClick: () => clicked.push(idx),
    }));

    // Test maxElements cap
    const resCount = await runGeneratedClickScript(rt, elements, { initDelayMs: 10, stepDelayMs: 5, maxElements: 4, maxDurationMs: 2000 });
    assert.equal(clicked.length, 4);
    assert.deepEqual(clicked, [0, 1, 2, 3]);
    assert.ok(resCount.posted.some(p => p.msg.m.includes('max-elements-limit')));

    // Test maxDurationMs cap
    clicked.length = 0;
    const resTime = await runGeneratedClickScript(rt, elements, { initDelayMs: 10, stepDelayMs: 60, maxElements: 12, maxDurationMs: 90 });
    assert.ok(clicked.length < 12, `Expected timeout stop before all 12 elements, got ${clicked.length}`);
    assert.ok(resTime.posted.some(p => p.msg.m.startsWith('CLICKTIMEOUT')));
  } finally {
    rt.destroy();
  }
});
