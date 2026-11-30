import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const XSS_IMG = '<img src=x onerror=alert(1)>';
const XSS_SCRIPT = '<script>alert(1)<\/script>';

test('XSS payloads in AI responses and file blocks render strictly as text in chat cards while preserving Copy/Save', () => {
  const rt = createForgeRuntime();
  try {
    const payload = `Here is the file ${XSS_IMG} and ${XSS_SCRIPT}\n\`\`\`file:${XSS_IMG}/bad.js\nconsole.log(${JSON.stringify(XSS_SCRIPT)});\n\`\`\``;
    const msgNode = rt.run(`add('a', '')`);
    rt.ctx.__msgNode = msgNode;
    rt.run(`fill(__msgNode, ${JSON.stringify(payload)})`);

    // Must not write raw HTML to msgNode or its children
    assert.equal(msgNode._rawInnerHTMLWrites.length, 0);
    const card = msgNode.querySelector('.card');
    assert.ok(card, 'Code card must still be created');
    assert.equal(card.querySelector('b').textContent, `${XSS_IMG}/bad.js`);
    assert.ok(card.querySelector('pre').textContent.includes(XSS_SCRIPT));
    assert.ok(msgNode.textContent.includes(XSS_IMG));
    assert.ok(msgNode.textContent.includes(XSS_SCRIPT));

    // Copy and Save buttons remain present and functional
    const buttons = card.querySelectorAll('button').map(b => b.textContent);
    assert.deepEqual(buttons, ['Copy', 'Save', 'Run ▶']);
  } finally {
    rt.destroy();
  }
});

test('XSS payloads in settings (provider label, why, url, model, and remote /models list) never inject HTML', async () => {
  const rt = createForgeRuntime({
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: new Map(),
      json: async () => ({
        data: [
          { id: `</option>${XSS_IMG}` },
          { id: `safe-model${XSS_SCRIPT}` },
        ],
      }),
    }),
  });
  try {
    rt.run(`cfg.eps = [{ kind: 'custom', label: ${JSON.stringify(XSS_IMG)}, url: 'https://api.example/v1" autofocus onfocus="alert(1)', model: ${JSON.stringify(XSS_SCRIPT)}, why: ${JSON.stringify(XSS_IMG)}, until: Date.now() + 60000 }]`);
    rt.run(`setApiKey(cfg.eps[0], 'sk-test-1234567890')`);
    rt.run(`settings()`);

    const setbox = rt.document.querySelector('#setbox');
    const rawHtml = JSON.stringify(setbox._rawInnerHTMLWrites);
    assert.equal(rawHtml.includes(XSS_IMG), false, 'XSS img payload must never appear in innerHTML');
    assert.equal(rawHtml.includes(XSS_SCRIPT), false, 'XSS script payload must never appear in innerHTML');
    assert.equal(rawHtml.includes('onfocus="alert(1)"'), false, 'Attribute breakout must never appear in innerHTML');

    // Text content renders the untrusted strings harmlessly as text
    assert.ok(setbox.textContent.includes(XSS_IMG));

    // Simulate clicking "Load models / test" with malicious /models response
    const lmBtn = setbox.querySelector('.lm');
    lmBtn.click();
    await new Promise(r => setTimeout(r, 20));

    const modelSelect = setbox.querySelector('.m');
    assert.equal(modelSelect._rawInnerHTMLWrites.length, 0, 'Model <select> must never be populated via innerHTML');
    assert.equal(modelSelect.options.length, 2);
    assert.equal(modelSelect.options[0].textContent, `</option>${XSS_IMG}`);
    assert.equal(modelSelect.options[1].textContent, `safe-model${XSS_SCRIPT}`);
  } finally {
    rt.destroy();
  }
});

test('showCode and sanitizeProjectImport neutralize XSS and prototype pollution keys', () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`files = { ${JSON.stringify(XSS_IMG + '.html')}: ${JSON.stringify(XSS_SCRIPT)} }; showCode();`);
    const filesEl = rt.document.querySelector('#files');
    const srcEl = rt.document.querySelector('#src');
    assert.equal(filesEl._rawInnerHTMLWrites.length, 0);
    assert.equal(srcEl._rawInnerHTMLWrites.length, 0);
    assert.equal(filesEl.querySelector('button').textContent, XSS_IMG + '.html');
    assert.equal(srcEl.textContent, XSS_SCRIPT);

    // Prototype pollution check on imported project JSON
    const maliciousJson = JSON.parse(`{"files":{"__proto__":"evil","constructor":"evil","index.html":"${XSS_SCRIPT}"},"hist":[{"role":"user","content":"${XSS_IMG}"}],"mem":"${XSS_SCRIPT}","cfg":{"eps":[{"key":"stolen"}]}}`);
    rt.ctx.__malImport = maliciousJson;
    const sanitized = rt.run(`sanitizeProjectImport(__malImport)`);
    assert.equal(Object.hasOwn(sanitized.files, '__proto__'), false);
    assert.equal(Object.hasOwn(sanitized.files, 'constructor'), false);
    assert.equal(sanitized.files['index.html'], XSS_SCRIPT);
    assert.equal('cfg' in sanitized, false);
  } finally {
    rt.destroy();
  }
});
