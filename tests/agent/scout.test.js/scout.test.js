// The bot may not downgrade what Forge already uses. Every candidate is measured on the same check as the current holder,
// and only an equal or better number replaces it. A newer commit wins nothing by being newer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideWiring, decideRollback, median, capabilityIdOf } from '../../scripts/agent/scout.mjs';

const holderWith = (ms) => ({ name: 'current', wired: true, holder: { ms } });

test('median of repeated runs, odd and even counts', () => {
  assert.equal(median([900, 700, 800]), 800);
  assert.equal(median([900, 700]), 800);
  assert.equal(median([]), null);
});

test('a faster candidate replaces the current holder', () => {
  assert.equal(decideWiring({ passed: true, ms: 700, holder: holderWith(900) }).wired, true);
});

test('an equal candidate is allowed to replace it', () => {
  assert.equal(decideWiring({ passed: true, ms: 900, holder: holderWith(900) }).wired, true);
});

test('a slower candidate is not wired and says why', () => {
  const d = decideWiring({ passed: true, ms: 1200, holder: holderWith(900) });
  assert.equal(d.wired, false);
  assert.match(d.reason, /slower or worse than current/);
});

test('with no measurement for the current holder nothing replaces it', () => {
  const d = decideWiring({ passed: true, ms: 100, holder: { name: 'current', wired: true } });
  assert.equal(d.wired, false);
  assert.match(d.reason, /no measurement for the current holder/);
});

test('a candidate that fails the check is not wired whatever its time', () => {
  assert.equal(decideWiring({ passed: false, ms: 10, holder: null }).wired, false);
});

test('the first measured tool for a capability is wired', () => {
  assert.equal(decideWiring({ passed: true, ms: 100, holder: null }).wired, true);
});

test('a capability id is read from the entry, old shape or new', () => {
  assert.equal(capabilityIdOf({ capability_id: 'vpn-check' }), 'vpn-check');
  assert.equal(capabilityIdOf({ capability: 'vpn-check: a socks5 tunnel' }), 'vpn-check');
});

// Rollback: a wired entry is a claim that Forge is at least as good as it was, and the bot keeps proving it.
const wired = (prevMs, nowMs, passed = true) => ({ name: 'current', wired: true, previous: { name: 'older', repo_url: 'https://github.com/o/r', file: 's.py', commit: 'abc', sha256: 'x', ms: prevMs }, holder: { ms: prevMs } });

test('a wired tool that later measures slower is rolled back', () => {
  const d = decideRollback({ now: { passed: true, ms: 1500 }, holder: wired(900, 1500) });
  assert.equal(d.rollback, true);
  assert.match(d.reason, /slower or worse than the previous holder/);
});

test('a wired tool that still measures equal or better stays', () => {
  assert.equal(decideRollback({ now: { passed: true, ms: 900 }, holder: wired(900) }).rollback, false);
  assert.equal(decideRollback({ now: { passed: true, ms: 800 }, holder: wired(900) }).rollback, false);
});

test('a wired tool that now fails the check is rolled back', () => {
  const d = decideRollback({ now: { passed: false, ms: 400 }, holder: wired(900) });
  assert.equal(d.rollback, true);
  assert.match(d.reason, /fails the check now/);
});

test('nothing is rolled back when there is no previous holder or no fresh measurement', () => {
  assert.equal(decideRollback({ now: { passed: true, ms: 100 }, holder: { name: 'c', wired: true } }).rollback, false);
  assert.equal(decideRollback({ now: null, holder: wired(900) }).rollback, false);
});
