// The snapshot database was moved to a newer version (a fold that kept it): opening it at the app's version fails with a VersionError.
// That used to come back as null ("copies are not available in this browser") or an error with no code. It now has its own code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSnapshotDb } from '../../packages/snapshots/idb.js';
import { MESSAGES } from '../../packages/tool-runtime/strings.js';

function versionErrorFactory() {
  return { open() { const req = {}; setTimeout(() => { req.error = Object.assign(new Error('The requested version is less than the existing version'), { name: 'VersionError' }); req.onerror && req.onerror(); }, 0); return req; } };
}
function otherErrorFactory() {
  return { open() { const req = {}; setTimeout(() => { req.error = Object.assign(new Error('x'), { name: 'UnknownError' }); req.onerror && req.onerror(); }, 0); return req; } };
}

test('a VersionError on open gives a store whose every call fails with code "kept" (never undefined)', async () => {
  const db = await openSnapshotDb({ indexedDB: versionErrorFactory() });
  assert.ok(db, 'not null: the page can tell it apart from "no storage"');
  for (const [m, args] of [['get', ['blobs', 'a']], ['put', ['blobs', { id: 'a' }]], ['del', ['blobs', 'a']], ['all', ['blobs']], ['sealed', []], ['seal', []], ['unseal', []]]) {
    await assert.rejects(() => db[m](...args), (e) => e.code === 'kept', `${m} has code kept`);
  }
  db.close();
});
test('any other refused open is still null (no storage), unchanged', async () => {
  assert.equal(await openSnapshotDb({ indexedDB: otherErrorFactory() }), null);
});
test('the kept code has a sentence in both languages that says what is true', () => {
  for (const lang of ['ar', 'en']) assert.ok(MESSAGES[lang]['snap.kept'] && MESSAGES[lang]['snap.kept'].length > 20);
});
