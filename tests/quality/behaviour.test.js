// Wiring the probe into the gate, without a helper: the decisions and the sentences are testable, the helper is injected.
//
// Runs 47652633806/47652639003/47654663970 are the reason for the two hard rules here: a probe that did not run is never a
// pass and the line names what was missing, and a probe that failed still lets the file be written, marked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { behaviourCheck, behaviourLine, SCRATCH } from '../../packages/quality/behaviour.js';

const SOCKS = { 'vpn/socks5.py': "import socket\n# socks\ns=socket.socket()\ns.bind(('127.0.0.1', 1080))\ns.listen(5)\n" };
const PASS = 'PROBE_ORIGIN 127.0.0.1:5555\nPROBE_SERVER_UP true\nPROBE_CONNECT_1 ok 190 bytes through the tunnel\nPROBE_RESULT PASS 3 of 3 tunneled requests came back\n';

function harness(over = {}) {
  const seen = { writes: [], runs: [], undos: [] };
  const deps = {
    helper: 'connected',
    python: true,
    writeFile: async (path, content) => { seen.writes.push([path, content.length]); return { undoId: 'u' + seen.writes.length }; },
    run: async (argv, cwd) => { seen.runs.push([argv, cwd]); return { output: PASS, exitCode: 0 }; },
    undo: async (id) => { seen.undos.push(id); },
    ...over,
  };
  return { deps, seen };
}

test('a passing probe is the only thing that produces a pass', async () => {
  const { deps, seen } = harness();
  const r = await behaviourCheck(SOCKS, deps);
  assert.equal(r.state, 'pass');
  assert.equal(seen.writes[0][0], `${SCRATCH}/forge-probe-socks5.cjs`);
  assert.deepEqual(seen.runs[0][0].slice(0, 2), ['node', 'forge-probe-socks5.cjs']);
  assert.equal(seen.runs[0][1], SCRATCH, 'the probe runs with the scratch folder as its cwd');
  assert.deepEqual(seen.undos, ['u1'], 'the scratch file is removed afterwards');
  assert.match(behaviourLine(r), /came back through it/);
});

test('a failing probe is a fail with the probe reason, and the scratch is still cleaned up', async () => {
  const { deps, seen } = harness({ run: async () => ({ output: 'PROBE_CONNECT_1 error=the proxy refused the no-auth method: 0501\nPROBE_RESULT FAIL 3 of 3 tunneled requests did not come back: the proxy refused the no-auth method: 0501\n', exitCode: 1 }) });
  const r = await behaviourCheck(SOCKS, deps);
  assert.equal(r.state, 'fail');
  assert.match(r.reason, /0501/);
  assert.deepEqual(seen.undos, ['u1']);
  const line = behaviourLine(r);
  assert.match(line, /did not do what you asked/);
  assert.match(line, /0501/);
  assert.match(line, /marked as failing/);
});

test('no helper, no python, or no probe: a stated reason, no run, and no pass', async () => {
  const noHelper = harness({ helper: 'absent' });
  const a = await behaviourCheck(SOCKS, noHelper.deps);
  assert.equal(a.state, 'none');
  assert.equal(noHelper.seen.runs.length, 0);
  assert.match(a.reason, /computer helper is not connected/);
  assert.match(behaviourLine(a), /could not test whether this program works/);

  const noPy = harness({ python: false });
  const b = await behaviourCheck(SOCKS, noPy.deps);
  assert.equal(b.state, 'none');
  assert.equal(noPy.seen.runs.length, 0);
  assert.match(b.reason, /no Python was found/);

  const noProbe = harness();
  const c = await behaviourCheck({ 'index.html': '<html></html>' }, noProbe.deps);
  assert.equal(c.state, 'none');
  assert.match(c.reason, /no program file/);
  assert.equal(noProbe.seen.runs.length, 0);
});

test('a helper that throws is not a program failure and not a pass', async () => {
  const { deps, seen } = harness({ run: async () => { throw new Error('E_USER_DENIED: the command was not approved'); } });
  const r = await behaviourCheck(SOCKS, deps);
  assert.equal(r.state, 'none');
  assert.match(r.reason, /could not run the probe: E_USER_DENIED/);
  assert.deepEqual(seen.undos, ['u1'], 'the scratch file is removed even when the run throws');
});

test('the probe printing nothing is not a pass', async () => {
  const { deps } = harness({ run: async () => ({ output: '', exitCode: 0 }) });
  const r = await behaviourCheck(SOCKS, deps);
  assert.equal(r.state, 'none');
  assert.match(behaviourLine(r), /Nothing here says it works/);
});

test('a timed-out probe is an error that says so', async () => {
  const { deps } = harness({ run: async () => ({ output: '', exitCode: null, timedOut: true }) });
  const r = await behaviourCheck(SOCKS, deps);
  assert.equal(r.state, 'error');
  assert.match(r.reason, /timed out/);
  assert.match(behaviourLine(r), /could not test this program/);
});

test('a JavaScript program is probed without asking about Python', async () => {
  const { deps, seen } = harness({ python: false });
  const js = { 'vpn/socks5.js': "const net=require('node:net');\n// socks\nnet.createServer().listen(1080);\n" };
  const r = await behaviourCheck(js, deps);
  assert.equal(r.state, 'pass');
  assert.equal(seen.runs.length, 1);
});
