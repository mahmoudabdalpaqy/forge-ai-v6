// Runs 47652633806 and 47652639003: the app said "Gate passed: the change ran clean on a temporary copy before being
// written" for a vpn/socks5.py that the gate had not run at all. The V5 runtime check knows only an index.html (page error
// check) and a root main.py (Pyodide run); a nested .py file matched neither, runCheck returned null, and the gate reported
// a pass. Both programs then failed their own probe 3 of 3. These tests hold the gate line to what the gate actually did.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gateLine } from '../../packages/quality/gate-line.js';
import { v5GateToResult } from '../../packages/quality/gate.js';

const APP9 = new URL('../../app9.js', import.meta.url);
const OLD = /ran clean on a temporary copy/;

test('nothing runnable: the line says syntax only, never that something ran', () => {
  const line = gateLine({ errs: [], ran: 'none' });
  assert.match(line, /syntax checked only/);
  assert.match(line, /nothing here says it works/);
  assert.doesNotMatch(line, OLD);
  assert.doesNotMatch(line, /ran (?:on a temporary copy|clean)/);
});

test('an unknown run state is treated as nothing run, never as a run', () => {
  assert.equal(gateLine({ errs: [] }), gateLine({ errs: [], ran: 'none' }));
  assert.equal(gateLine(undefined), gateLine({ errs: [], ran: 'none' }));
});

test('a runtime check that reported no error is not called a proof that it works', () => {
  const line = gateLine({ errs: [], ran: 'runtime' });
  assert.match(line, /ran on a temporary copy/);
  assert.match(line, /not a check that it does what you asked/);
  assert.doesNotMatch(line, OLD);
});

test('a failure before anything ran is not described as failing on a temporary copy', () => {
  const line = gateLine({ errs: ['vpn/x.json: invalid JSON (x)'], ran: 'none' });
  assert.match(line, /error before anything was written/);
  assert.doesNotMatch(line, /temporary copy/);
});

test('a failure of a runtime check does name the temporary copy', () => {
  const line = gateLine({ errs: ['ERROR: ReferenceError: x is not defined'], ran: 'runtime' });
  assert.match(line, /fails on a temporary copy/);
});

test('the gate result says which of the two it was, and a syntax-only pass is capped', () => {
  const only = v5GateToResult({ errs: [], ran: 'none' });
  assert.equal(only.state, 'inconclusive', 'a gate that executed nothing cannot report a pass');
  assert.equal(only.cap, 'syntax-only');
  assert.doesNotMatch(only.reason, /ran the change on a temporary copy/);
  assert.match(only.reason, /checked syntax only/);
  assert.equal(only.findings[0].kind, 'gate-syntax-only');

  const ran = v5GateToResult({ errs: [], ran: 'runtime' });
  assert.equal(ran.state, 'pass');
  assert.equal(ran.cap, undefined);
  assert.match(ran.reason, /ran the change on a temporary copy/);
  assert.doesNotMatch(ran.reason, /found no problem/);
});

test('an outcome with no run state is capped too: the old result must not claim a run it cannot prove', () => {
  const r = v5GateToResult({ errs: [] });
  assert.equal(r.cap, 'syntax-only');
  assert.equal(r.state, 'inconclusive');
});

test('the app never contains the old sentence again, and asks the module for the line', () => {
  const src = fs.readFileSync(APP9, 'utf8');
  assert.doesNotMatch(src, OLD);
  assert.match(src, /gateLine/);
  assert.match(src, /syntax checked only/, 'the fallback when the tools bundle is absent must be true on its own');
});
