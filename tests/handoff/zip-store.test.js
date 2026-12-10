// D2's handover: the zip the card hands over is a real archive, written without a CDN. These tests read the bytes back the way a
// reader does - signatures, offsets, CRCs - because "it produced a file" is not the same as "it produced a zip".
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildZipStore, crc32 } from '../../packages/handoff/zip-store.js';

const read16 = (b, at) => b[at] | (b[at + 1] << 8);
const read32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

function entries(zip) {
  const endAt = zip.length - 22;
  assert.equal(read32(zip, endAt), 0x06054b50, 'the archive ends with its end-of-central-directory record');
  const count = read16(zip, endAt + 10);
  const cdSize = read32(zip, endAt + 12);
  const cdAt = read32(zip, endAt + 16);
  assert.equal(cdAt + cdSize, endAt, 'the central directory sits exactly where the record says');
  const out = [];
  let at = cdAt;
  for (let i = 0; i < count; i += 1) {
    assert.equal(read32(zip, at), 0x02014b50, 'each entry starts with its signature');
    const crc = read32(zip, at + 16);
    const size = read32(zip, at + 20);
    const nameLen = read16(zip, at + 28);
    const localAt = read32(zip, at + 42);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    assert.equal(read32(zip, localAt), 0x04034b50, 'the local header it points at is there');
    const localNameLen = read16(zip, localAt + 26);
    const body = zip.subarray(localAt + 30 + localNameLen, localAt + 30 + localNameLen + size);
    out.push({ name, crc, size, body: new TextDecoder().decode(body), storedCrc: crc32(body) });
    at += 46 + nameLen;
  }
  return out;
}

test('zip: every file is in the archive, with its own bytes and its own CRC', () => {
  const files = { 'index.html': '<!doctype html><title>Bakery</title>', 'app.js': 'window.ok = 1;', 'styles.css': 'body{color:#333}' };
  const zip = buildZipStore(files);
  const got = entries(zip);
  assert.deepEqual(got.map((e) => e.name), ['app.js', 'index.html', 'styles.css'], 'every file is there, in path order');
  for (const e of got) {
    assert.equal(e.body, files[e.name], `${e.name} carries its own text`);
    assert.equal(e.crc, e.storedCrc, `${e.name} carries the CRC of its own bytes`);
    assert.equal(e.size, files[e.name].length, `${e.name} carries its own size`);
  }
});

test('zip: the same project always produces the same bytes, and a path cannot escape the archive', () => {
  const a = buildZipStore({ 'b.js': '1', 'a.js': '2' });
  const b = buildZipStore({ 'a.js': '2', 'b.js': '1' });
  assert.deepEqual(Array.from(a), Array.from(b), 'the order the map was written in does not change the archive');
  const zip = buildZipStore({ '../outside.js': 'x', '/rooted.js': 'y', 'ok/./file.js': 'z' });
  assert.deepEqual(entries(zip).map((e) => e.name), ['ok/file.js', 'outside.js', 'rooted.js'], 'no entry walks up or starts at the root');
});

test('zip: a non-ASCII path and text survive the round trip', () => {
  const files = { 'صفحة.html': 'مرحبا' };
  const [e] = entries(buildZipStore(files));
  assert.equal(e.name, 'صفحة.html');
  assert.equal(e.body, 'مرحبا');
});

test('zip: an empty project is still a valid archive with no entries', () => {
  const zip = buildZipStore({});
  assert.equal(read32(zip, zip.length - 22), 0x06054b50);
  assert.equal(read16(zip, zip.length - 22 + 10), 0);
  assert.deepEqual(entries(zip), []);
});
