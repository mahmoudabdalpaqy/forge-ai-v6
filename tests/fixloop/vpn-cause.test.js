// The benchmark check names what the candidate program did, not what the client saw.
// Red first: scripts/vpn-cause.mjs does not exist until these pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { behaviour, lastTraceback, explainFailure } from '../../scripts/vpn-cause.mjs';

const TB = [
  'Exception in thread Thread-3 (handle):',
  'Traceback (most recent call last):',
  '  File "/usr/lib/python3.10/threading.py", line 1016, in _bootstrap_inner',
  '    self.run()',
  '  File "/work/check-1/vpn/socks5.py", line 12, in handle',
  '    version, num_methods = conn.recv(2)',
  'ValueError: not enough values to unpack (expected 2, got 1)',
  '',
].join('\n');

test('vpn-cause: a refused method is reported as the bytes the program answered, with what a correct reply is', () => {
  const s = behaviour('the proxy refused the no-auth method: 05ff');
  assert.match(s, /answered the SOCKS5 greeting with 0x05 0xff/);
  assert.match(s, /not 0x05 0x00/);
});

test('vpn-cause: 0x0504 names the program, not the client', () => {
  assert.match(behaviour('the proxy refused the no-auth method: 0504'), /0x05 0x04/);
});

test('vpn-cause: closed during greeting says the program sent nothing, and what the check had sent', () => {
  const s = behaviour('the proxy closed during greeting');
  assert.match(s, /closed the connection without sending any reply/);
  assert.match(s, /05 01 00/);
  assert.doesNotMatch(s, /^the proxy/);
});

test('vpn-cause: the last traceback gives the exception, the file and line, and the source line', () => {
  const tb = lastTraceback(TB);
  assert.equal(tb.exception, 'ValueError: not enough values to unpack (expected 2, got 1)');
  assert.equal(tb.where, 'socks5.py:12 in handle');
  assert.equal(tb.source, 'version, num_methods = conn.recv(2)');
});

test('vpn-cause: no traceback is null, not an invented one', () => {
  assert.equal(lastTraceback('listening on 1080\n'), null);
  assert.equal(lastTraceback(''), null);
});

test('vpn-cause: three identical errors are one sentence with a count, and the traceback is joined on', () => {
  const e = 'the proxy closed during greeting';
  const out = explainFailure({ errors: [e, e, e], serverOut: TB });
  assert.match(out, /^VPN_CAUSE 3 of 3 connections: your program closed the connection without sending any reply/);
  assert.match(out, /the program raised ValueError: not enough values to unpack/);
  assert.match(out, /at socks5\.py:12 in handle \(version, num_methods = conn\.recv\(2\)\)/);
  assert.equal(out.split('\n').length, 1);
});

test('vpn-cause: mixed errors are listed separately', () => {
  const out = explainFailure({ errors: ['the proxy refused the no-auth method: 05ff', 'the proxy closed during greeting', 'the proxy closed during greeting'] });
  assert.match(out, /1 of 3 connections: your program answered the SOCKS5 greeting with 0x05 0xff/);
  assert.match(out, /2 of 3 connections: your program closed the connection/);
});

test('vpn-cause: nothing known says nothing, so the check never invents a cause', () => {
  assert.equal(explainFailure({ errors: [], serverOut: '' }), '');
});

test('vpn-cause: a program that exited before listening is said to have exited', () => {
  assert.match(explainFailure({ errors: [], serverOut: '', exited: 1 }), /exited with code 1 before it listened/);
});

test('vpn-cause: an unrecognised error keeps its own text rather than being hidden', () => {
  assert.match(behaviour('something odd'), /something odd/);
});
