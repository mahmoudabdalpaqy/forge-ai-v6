import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

test('gateCheck does NOT mutate global files before, during, or after failed/passing checks', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`files = { 'index.html': '<h1>Original</h1>', 'app.js': 'const ok = 1;' }`);
    const originalSnapshot = JSON.stringify(rt.run('files'));

    // 1. Failing static syntax check leaves global files untouched
    const staticErrs = await rt.run(`gateCheck([{ path: 'app.js', content: 'function broken( {' }])`);
    assert.ok(staticErrs.length > 0);
    assert.equal(JSON.stringify(rt.run('files')), originalSnapshot);

    // 2. During async runtime check, global files still holds the original project, NOT the temporary patch
    let observedGlobalDuringCheck = null;
    let observedCandidateArg = null;
    rt.ctx.__probeCheck = async candidate => {
      observedGlobalDuringCheck = JSON.stringify(rt.run('files'));
      observedCandidateArg = JSON.stringify(candidate);
      await new Promise(r => setTimeout(r, 20));
      return ['ERROR runtime boom'];
    };

    const runtimeErrs = await rt.run(`gateCheck([{ path: 'index.html', content: '<h1>Patched</h1>' }], files, __probeCheck)`);
    assert.deepEqual(runtimeErrs, ['ERROR runtime boom']);
    assert.equal(observedGlobalDuringCheck, originalSnapshot, 'Global files must remain unchanged during async gateCheck');
    assert.ok(observedCandidateArg.includes('Patched'), 'Check function receives the isolated candidate snapshot');
    assert.equal(JSON.stringify(rt.run('files')), originalSnapshot, 'Global files remain unchanged after failed gateCheck');
  } finally {
    rt.destroy();
  }
});

test('Concurrent gateCheck calls are completely isolated and never interfere with each other', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`files = { 'index.html': '<h1>Base</h1>', 'data.json': '{"v":1}' }`);
    const baseSnapshot = JSON.stringify(rt.run('files'));

    rt.ctx.__staggeredCheck = async candidate => {
      const html = candidate['index.html'];
      if (html.includes('SLOW_FAIL')) {
        await new Promise(r => setTimeout(r, 60));
        // Even after fast call finishes, this candidate must still be SLOW_FAIL
        assert.equal(candidate['index.html'], '<h1>SLOW_FAIL</h1>');
        return ['ERROR slow failure'];
      }
      if (html.includes('FAST_PASS')) {
        await new Promise(r => setTimeout(r, 10));
        assert.equal(candidate['index.html'], '<h1>FAST_PASS</h1>');
        return [];
      }
      return ['ERROR unexpected'];
    };

    const [slowRes, fastRes] = await Promise.all([
      rt.run(`gateCheck([{ path: 'index.html', content: '<h1>SLOW_FAIL</h1>' }], files, __staggeredCheck)`),
      rt.run(`gateCheck([{ path: 'index.html', content: '<h1>FAST_PASS</h1>' }], files, __staggeredCheck)`),
    ]);

    assert.deepEqual(slowRes, ['ERROR slow failure']);
    assert.deepEqual(fastRes, []);
    assert.equal(JSON.stringify(rt.run('files')), baseSnapshot, 'Global files untouched after concurrent gateChecks');
  } finally {
    rt.destroy();
  }
});

test('Gate flow: passing patch passes; failing patch becomes heldPatch without modifying files; Rollback restores state', async () => {
  const rt = createForgeRuntime();
  try {
    rt.run(`files = { 'index.html': '<h1>V1</h1>' }`);
    rt.run(`setApiKey(cfg.eps[0], 'AIzaSyFakeKey_ForMockTest_123456')`);
    rt.run(`cfg.eps[0].model = 'gemini-3.8-flash'`);

    // Passing build change via ask() wrapper
    rt.ctx.runCheck = async fm => (fm['index.html'].includes('BAD') ? ['ERROR bad build'] : []);
    rt.ctx.stream = async (_e, _msgs, onTok) => {
      onTok('Here is V2:\n```file:index.html\n<h1>V2</h1>\n```');
    };

    rt.run(`add('a', '...')`);
    rt.run(`$('#mode').value = 'build'`);
    rt.run(`ctl = new AbortController()`);
    const passReply = await rt.run(`ask([{role:'system',content:SYS},{role:'user',content:'update to v2'}], document.querySelector('#log').children[0])`);
    assert.equal(passReply.ok, true);
    assert.ok(passReply.out.includes('<h1>V2</h1>'));
    assert.equal(rt.run('CPS.length'), 1, 'Checkpoint taken before passing build change');

    // Apply V2 as send() does
    rt.run(`files['index.html'] = '<h1>V2</h1>'`);

    // Failing build change (initial + 1 repair attempt both fail) -> heldPatch, files stay V2
    rt.ctx.stream = async (_e, _msgs, onTok) => {
      onTok('Broken update:\n```file:index.html\n<h1>BAD</h1>\n```');
    };
    const failReply = await rt.run(`ask([{role:'system',content:SYS},{role:'user',content:'break it'}], document.querySelector('#log').children[0])`);
    assert.equal(failReply.ok, true);
    assert.equal(rt.run('parseFiles(' + JSON.stringify(failReply.out) + ').length'), 0, 'Failed files must be stripped from output so send() does not write them');
    assert.match(failReply.out, /\[held, not written: index\.html\]/);
    assert.equal(rt.run(`files['index.html']`), '<h1>V2</h1>', 'Project files remain unchanged when Gate holds patch');
    assert.equal(rt.run(`heldPatch && heldPatch[0].content`), '<h1>BAD</h1>');

    // Rollback to V1 checkpoint restores V1
    const cpId = rt.run('CPS[0].id');
    const reverted = rt.run(`cpRevert(${JSON.stringify(cpId)})`);
    assert.equal(reverted, true);
    assert.equal(rt.run(`files['index.html']`), '<h1>V1</h1>');
  } finally {
    rt.destroy();
  }
});
