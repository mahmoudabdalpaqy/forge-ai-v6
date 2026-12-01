import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprint, RECORD } from '../../scripts/bundle-fingerprint.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');

test('the committed bundles were built from the current sources (a source edit without a rebuild fails here)', () => {
  const recordPath = path.join(ROOT, RECORD);
  assert.ok(fs.existsSync(recordPath), `${RECORD} is missing - run node scripts/build-v6-core.mjs`);
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  const bundles = record.bundles || {};
  const names = Object.keys(bundles);
  assert.ok(names.length > 0, 'the record names at least one bundle');
  for (const outfile of names) {
    const entry = bundles[outfile];
    assert.ok(fs.existsSync(path.join(ROOT, outfile)), `${outfile} is missing - run node scripts/build-v6-core.mjs`);
    const current = fingerprint(entry.roots);
    assert.equal(
      current,
      entry.sha256,
      `${outfile} is stale: its sources changed since it was built. Run node scripts/build-v6-core.mjs (the app loads the bundle, so a stale bundle means the tests would pass against code the app never runs).`,
    );
  }
});
