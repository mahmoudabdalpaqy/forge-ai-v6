import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from './helpers/fixtures.js';

test('Compatibility: Discuss, Architect, Build, and Spec modes work without console/runtime errors', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`setApiKey(cfg.eps[0], 'AIzaSyTestCompatKey_1234567890')`);
    rt.run(`cfg.eps[0].model = 'gemini-3.8-flash'`);
    rt.run(`cfg.review = false`);

    // 1. Discuss mode
    rt.ctx.stream = async (_e, msgs, onTok) => {
      assert.match(msgs[msgs.length - 1].content, /\[MODE: DISCUSS/);
      onTok('Let us plan your app step by step. What features do you want?');
    };
    rt.run(`$('#mode').value = 'discuss'; $('#inp').value = 'Build a todo app';`);
    await rt.run(`send()`);
    assert.equal(rt.run('hist.length'), 2);

    // 2. Architect mode
    rt.ctx.stream = async (_e, msgs, onTok) => {
      assert.match(msgs[msgs.length - 1].content, /\[MODE: ARCHITECT/);
      onTok('Stage 1 CLARIFY: Who are the users?');
    };
    rt.run(`$('#mode').value = 'architect'; $('#inp').value = 'Design a billing system';`);
    await rt.run(`send()`);
    assert.equal(rt.run('hist.length'), 4);

    // 3. Build mode + Preview assembly + Save/Restore
    rt.ctx.runCheck = async () => [];
    rt.ctx.stream = async (_e, _msgs, onTok) => {
      onTok('Built it:\n```file:index.html\n<link rel="stylesheet" href="app.css"><script src="main.js"></script><p>App</p>\n```\n```file:app.css\nbody{color:#fff}\n```\n```file:main.js\nconsole.log(1);\n```');
    };
    rt.run(`$('#mode').value = 'build'; $('#inp').value = 'Create app';`);
    await rt.run(`send()`);
    assert.equal(rt.run("Boolean(files['index.html'] && files['app.css'] && files['main.js'])"), true);
    const assembled = rt.run('assemble(files)');
    assert.match(assembled, /<style>body\{color:#fff\}<\/style>/);
    assert.match(assembled, /<script\s*>console\.log\(1\);<\/script>/);

    // 4. Spec mode
    assert.equal(rt.run("specStage('/spec build a note app')"), 'spec');
    assert.equal(rt.run("specStage('/review')"), 'review');
  } finally {
    rt.destroy();
  }
});

test('Compatibility: runPy writes only passed fileMap without mutating global files, and Ollama works without an API key', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`files = { 'main.py': 'print("global")' }`);
    const written = [];
    rt.ctx.__onPyWrite = (p, c) => written.push({ p, c });
    rt.run(`pyo = {
      setStdout() {},
      setStderr() {},
      FS: {
        mkdirTree() {},
        writeFile(p, c) { __onPyWrite(p, c); }
      },
      async runPythonAsync(code) {
        if (code !== 'print("isolated")') throw new Error('unexpected code: ' + code);
      }
    }`);
    const r = await rt.run(`runPy('print("isolated")', { 'main.py': 'print("isolated")', 'helper.py': 'x = 1' })`);
    assert.equal(r.ok, true);
    assert.deepEqual(written.map(w => w.p), ['main.py', 'helper.py']);
    assert.equal(rt.run("files['main.py']"), 'print("global")');

    // Local Ollama provider works without an API key
    rt.run(`cfg.eps.push({ kind: 'ollama', model: 'qwen2.5-coder:7b', on: true })`);
    assert.equal(rt.run('ready(cfg.eps[cfg.eps.length - 1])'), true);
  } finally {
    rt.destroy();
  }
});
