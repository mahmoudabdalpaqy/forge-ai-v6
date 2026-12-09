import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

const FAKE_GEMINI_KEY = 'AIzaSyTestKey_NotReal_1234567890';
const FAKE_GROQ_KEY = 'gsk_TestKey_NotReal_abcdef123456';

test('API keys are kept in memory only, never saved to localStorage/IndexedDB, and scrubbed on reload', async () => {
  // Simulate legacy localStorage with a persisted key from an older version
  const legacyCfg = {
    eps: [
      { kind: 'gemini', key: FAKE_GEMINI_KEY, model: 'gemini-3.8-flash' },
      { kind: 'groq', key: FAKE_GROQ_KEY, model: 'llama-3.3-70b-versatile' },
      { kind: 'ollama', model: 'qwen2.5-coder', on: true },
    ],
  };

  const rt = createForgeRuntime({
    localStorage: { 'forge.cfg': JSON.stringify(legacyCfg) },
  });
  try {
    // 1. Legacy key in localStorage must be scrubbed immediately on startup
    const dumpedCfg = rt.localStorage.getItem('forge.cfg');
    assert.equal(dumpedCfg.includes(FAKE_GEMINI_KEY), false);
    assert.equal(dumpedCfg.includes(FAKE_GROQ_KEY), false);
    assert.equal(rt.run('ready(cfg.eps[0])'), false, 'After reload, Gemini must require re-entering key');
    assert.equal(rt.run('ready(cfg.eps[2])'), true, 'Ollama (no key required) remains ready with model intact');
    assert.equal(rt.run('cfg.eps[0].model'), 'gemini-3.8-flash', 'Model selection is preserved');

    // 2. Enter key in memory via Settings/API -> ready() becomes true, localStorage & IndexedDB stay clean
    rt.run(`setApiKey(cfg.eps[0], ${JSON.stringify(FAKE_GEMINI_KEY)})`);
    rt.run(`setApiKey(cfg.eps[1], ${JSON.stringify(FAKE_GROQ_KEY)})`);
    assert.equal(rt.run('ready(cfg.eps[0])'), true);
    assert.equal(rt.run('ready(cfg.eps[1])'), true);
    assert.equal(rt.run("'key' in cfg.eps[0]"), false, 'Raw key property must not sit on cfg.eps objects');

    rt.run("files['index.html'] = '<h1>Hello</h1>'; save();");
    await new Promise(r => setTimeout(r, 450));

    const lsDump = JSON.stringify(rt.localStorage._dump());
    const idbDump = JSON.stringify(rt.indexedDB._dump());
    assert.equal(lsDump.includes(FAKE_GEMINI_KEY), false, 'localStorage must never contain Gemini key');
    assert.equal(lsDump.includes(FAKE_GROQ_KEY), false, 'localStorage must never contain Groq key');
    assert.equal(idbDump.includes(FAKE_GEMINI_KEY), false, 'IndexedDB must never contain Gemini key');
    assert.equal(idbDump.includes(FAKE_GROQ_KEY), false, 'IndexedDB must never contain Groq key');

    // 3. Project export must never contain API keys or cfg
    const exported = rt.run('JSON.stringify(buildProjectExport())');
    assert.equal(exported.includes(FAKE_GEMINI_KEY), false);
    assert.equal(exported.includes(FAKE_GROQ_KEY), false);
    assert.equal(exported.includes('"eps"'), false);

    // 4. Preview assembly never includes API keys
    const assembled = rt.run('assemble(files)');
    assert.equal(assembled.includes(FAKE_GEMINI_KEY), false);
    assert.equal(assembled.includes(FAKE_GROQ_KEY), false);

    // 5. Settings UI masks key and never puts raw key into innerHTML or input.value
    rt.run('settings()');
    const setbox = rt.document.querySelector('#setbox');
    const rawHtmlWrites = JSON.stringify(setbox._rawInnerHTMLWrites);
    assert.equal(rawHtmlWrites.includes(FAKE_GEMINI_KEY), false);
    assert.equal(rawHtmlWrites.includes(FAKE_GROQ_KEY), false);
    const keyInputs = setbox.querySelectorAll('input');
    for (const inp of keyInputs) {
      assert.notEqual(inp.value, FAKE_GEMINI_KEY);
      assert.notEqual(inp.value, FAKE_GROQ_KEY);
    }
    const masked = rt.run(`maskApiKey(${JSON.stringify(FAKE_GEMINI_KEY)})`);
    assert.match(masked, /^AIza••••/);
    assert.equal(masked.includes(FAKE_GEMINI_KEY), false);
  } finally {
    rt.destroy();
  }
});

test('API keys are used in outbound provider requests and redacted from error messages and logs', async () => {
  const calls = [];
  const rt = createForgeRuntime({
    fetch: async (url, init = {}) => {
      calls.push({ url, headers: init.headers || {} });
      return {
        ok: false,
        status: 401,
        headers: new Map(),
        text: async () => `Invalid API key: ${FAKE_GEMINI_KEY} at ${url}`,
        json: async () => ({ error: { message: `Invalid key ${FAKE_GEMINI_KEY}` } }),
      };
    },
  });
  try {
    rt.run(`setApiKey(cfg.eps[0], ${JSON.stringify(FAKE_GEMINI_KEY)})`);
    rt.run(`cfg.eps[0].model = 'gemini-3.8-flash'`);
    rt.run(`setApiKey(cfg.eps[1], ${JSON.stringify(FAKE_GROQ_KEY)})`);
    rt.run(`cfg.eps[1].model = 'llama-3.3-70b-versatile'`);

    // Gemini request uses key and redacts thrown error
    await assert.rejects(
      () => rt.run(`stream(cfg.eps[0], [{role:'system',content:'s'},{role:'user',content:'hi'}], ()=>{})`),
      err => {
        assert.equal(err.message.includes(FAKE_GEMINI_KEY), false, 'Error message must redact Gemini key');
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      }
    );
    // The key is still sent, and it is sent in a header rather than in the URL: a URL is copied into a tab, a log and an error
    // message far more easily than a header is.
    assert.equal(calls[0].url.includes(encodeURIComponent(FAKE_GEMINI_KEY)), false, 'the key is not in the Gemini URL');
    const geminiHeaders = calls[0].headers || {};
    const sentKey = typeof geminiHeaders.get === 'function' ? geminiHeaders.get('x-goog-api-key') : geminiHeaders['x-goog-api-key'];
    assert.equal(sentKey, FAKE_GEMINI_KEY, 'and it is in the x-goog-api-key header');

    // Groq request sends Bearer token and redacts any leakage
    await assert.rejects(
      () => rt.run(`listModels(cfg.eps[1])`),
      err => {
        assert.equal(err.message.includes(FAKE_GEMINI_KEY), false);
        assert.equal(err.message.includes(FAKE_GROQ_KEY), false);
        return true;
      }
    );
    assert.equal(calls[1].headers.Authorization, 'Bearer ' + FAKE_GROQ_KEY);

    // Chat log add() redacts any secret
    rt.run(`add('sys err', 'Failed with key=' + ${JSON.stringify(FAKE_GEMINI_KEY)} + ' and Bearer ' + ${JSON.stringify(FAKE_GROQ_KEY)})`);
    const logText = rt.document.querySelector('#log').textContent;
    assert.equal(logText.includes(FAKE_GEMINI_KEY), false);
    assert.equal(logText.includes(FAKE_GROQ_KEY), false);
    assert.match(logText, /\[REDACTED\]/);
  } finally {
    rt.destroy();
  }
});
