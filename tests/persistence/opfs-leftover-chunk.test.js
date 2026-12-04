// tests/persistence/opfs-leftover-chunk.test.js
// Found by a real full-disk run (tmpfs profile directory, Linux Chromium), not by a unit test: a chunk write that fails leaves an
// EMPTY file under the chunk's name (the entry is created before the bytes are written). The next flush saw "the file exists" and
// skipped it, wrote a manifest naming it, and the reload said "database disk image is malformed". Same bytes, same name, so the
// retry never rewrote it. The fake below mirrors that one behaviour: createWritable() creates the entry at once, a failing write
// leaves it empty. It differs from Chromium everywhere else (no swap files, no locks, no quota beyond the injected failure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeImage, readImage } from '../../packages/persistence/index.js';

function makeOpfs() {
  const files = new Map();
  const state = { failNextWriteOf: null, removeRefused: false };
  const dir = {
    async getFileHandle(name, opts = {}) {
      if (!files.has(name)) {
        if (!opts.create) { const e = new Error('nf'); e.name = 'NotFoundError'; throw e; }
        files.set(name, new Uint8Array(0));
      }
      return {
        async getFile() { const b = files.get(name); return { size: b.length, async arrayBuffer() { return b.slice().buffer; } }; },
        async createWritable() {
          return {
            async write(bytes) {
              if (state.failNextWriteOf === name) { state.failNextWriteOf = null; const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; }
              files.set(name, new Uint8Array(bytes));
            },
            async close() {},
            async abort() {},
          };
        },
      };
    },
    async removeEntry(name) { if (state.removeRefused) throw new Error('refused'); files.delete(name); },
    async *entries() { for (const n of [...files.keys()]) yield [n, {}]; },
  };
  const root = { async getDirectoryHandle() { return dir; } };
  return { files, state, nav: { storage: { getDirectory: async () => root } } };
}

function image(n) { const b = new Uint8Array(n); for (let i = 0; i < n; i += 1) b[i] = (i * 31 + 7) % 251; return b; }

async function scenario(removeRefused) {
  const fake = makeOpfs();
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: fake.nav, configurable: true });
  try {
    const bytes = image(3 * 1024 * 1024 + 123);
    // fail the write of whichever chunk is second in this image
    const orig = fake.state;
    // find the second chunk's name by writing the image once in a scratch fake
    const scratch = makeOpfs();
    Object.defineProperty(globalThis, 'navigator', { value: scratch.nav, configurable: true });
    await writeImage('forge', bytes);
    const chunkNames = [...scratch.files.keys()].filter((n) => n.startsWith('chunk-'));
    Object.defineProperty(globalThis, 'navigator', { value: fake.nav, configurable: true });
    orig.failNextWriteOf = chunkNames[1];
    orig.removeRefused = removeRefused;
    await assert.rejects(() => writeImage('forge', bytes));
    if (removeRefused) assert.equal(fake.files.get(chunkNames[1]).length, 0, 'the fake must reproduce the empty leftover, or this test proves nothing');
    else assert.equal(fake.files.has(chunkNames[1]), false, 'a failed write must not leave its husk behind');
    orig.removeRefused = false;
    await writeImage('forge', bytes);
    const back = await readImage('forge');
    assert.equal(back.length, bytes.length);
    assert.deepEqual(Buffer.from(back), Buffer.from(bytes));
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
  }
}

test('a failed chunk write leaves no husk, and the retry stores every chunk whole', () => scenario(false));
test('a husk that cannot be removed is still rewritten by the retry (size check)', () => scenario(true));
