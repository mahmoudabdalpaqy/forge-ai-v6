#!/usr/bin/env node
// tests/browser/quota-probe.playwright.mjs
// The file:// quota, measured instead of assumed (ADR-P8-08 §4). The design's primary mode is a page opened from disk, and the
// storage limit there is not the http limit, so the 2x headroom rule needs a number from the mode that ships.
//
// Method: open the harness from file://, ask navigator.storage.estimate() for the reported quota, then write images of growing
// size into the same IndexedDB database the persistence layer uses until a write is refused. The number reported is the largest
// image that landed, which is the practical ceiling, not the browser's advertised one.
//
// Exits 2 when no browser is available. Prints one JSON line so the phase report can quote it.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const WIDTH = 380;
const HEIGHT = 800;
const MAX_MB = 512;

let chromium = null;
let executablePath = null;
try {
  const pw = await import('playwright-core');
  chromium = pw.chromium;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (fs.existsSync(p)) { executablePath = p; break; }
} catch { /* no browser library */ }
if (!chromium || !executablePath) {
  console.log('QUOTA_PROBE: PENDING (no browser library or no chrome binary in this environment)');
  process.exit(2);
}

const harness = path.join(ROOT, 'tests/browser/harness/db-reload.html');
const url = 'file://' + harness;

const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load' });

  const estimate = await page.evaluate(async () => {
    try {
      if (!navigator.storage || !navigator.storage.estimate) return { available: false };
      const e = await navigator.storage.estimate();
      return { available: true, quota: e.quota, usage: e.usage };
    } catch (err) { return { available: false, error: String(err && err.message) }; }
  });

  // The practical ceiling: write an image of N MB into the same database, doubling until a write is refused.
  const result = await page.evaluate(async (maxMb) => {
    const openDb = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('forge-p8', 1);
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains('images')) db.createObjectStore('images'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('open failed: ' + (req.error && req.error.message)));
      req.onblocked = () => reject(new Error('open blocked'));
    });
    const write = (db, bytes) => new Promise((resolve, reject) => {
      const tx = db.transaction('images', 'readwrite');
      tx.objectStore('images').put(bytes, 'quota-probe');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error('aborted: ' + (tx.error && tx.error.name)));
      tx.onerror = () => reject(new Error('error: ' + (tx.error && tx.error.name)));
    });
    let db;
    try { db = await openDb(); } catch (e) { return { error: String(e.message) }; }
    let lastOk = 0;
    let failedAt = null;
    let failure = null;
    for (let mb = 1; mb <= maxMb; mb *= 2) {
      const bytes = new Uint8Array(mb * 1024 * 1024);
      try {
        await write(db, bytes);
        lastOk = mb;
      } catch (e) {
        failedAt = mb;
        failure = String(e.message);
        break;
      }
    }
    // Clean up what the probe wrote, so it does not occupy the quota it is measuring next run.
    try { await new Promise((res) => { const tx = db.transaction('images', 'readwrite'); tx.objectStore('images').delete('quota-probe'); tx.oncomplete = () => res(); tx.onabort = () => res(); }); } catch { /* nothing to clean */ }
    db.close();
    return { lastOkMb: lastOk, failedAtMb: failedAt, failure };
  }, MAX_MB);

  // The second question, and the one that decides the write shape: is the 128 MB refusal a per-put limit or the storage limit?
  // Write 1 MB chunks into their own store until one is refused, and count the total that landed.
  const chunked = await page.evaluate(async () => {
    const openDb = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('forge-p8', 1);
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains('images')) db.createObjectStore('images'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('open failed: ' + (req.error && req.error.message)));
    });
    let db;
    try { db = await openDb(); } catch (e) { return { error: String(e.message) }; }
    const chunk = new Uint8Array(1024 * 1024);
    let total = 0;
    let failure = null;
    const started = Date.now();
    for (let i = 0; i < 512; i += 1) {
      const ok = await new Promise((resolve) => {
        const tx = db.transaction('images', 'readwrite');
        tx.objectStore('images').put(chunk, 'chunk-' + i);
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => { failure = (tx.error && tx.error.name) || 'aborted'; resolve(false); };
        tx.onerror = () => { failure = (tx.error && tx.error.name) || 'error'; resolve(false); };
      });
      if (!ok) break;
      total += 1;
      if (Date.now() - started > 25000) { failure = 'stopped at 25 s'; break; }
    }
    try { await new Promise((res) => { const tx = db.transaction('images', 'readwrite'); tx.objectStore('images').clear(); tx.oncomplete = () => res(); tx.onabort = () => res(); }); } catch { /* nothing to clean */ }
    db.close();
    return { chunkMbLanded: total, failure };
  });

  const line = { origin: 'file://', estimate, practical: result, chunked };
  console.log('QUOTA_PROBE: ' + JSON.stringify(line));
} finally {
  await browser.close();
}
