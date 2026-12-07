// The accountant benchmark is only worth its verdicts if its checkers can tell a right answer from a wrong one. These
// tests feed the checkers known-good and known-bad solutions and require the verdict to go the right way, and they pin the
// expected summary to figures written out by hand, so a later edit to the fixture cannot quietly move the answers with it.
import test from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bench = require('../../bench/accountant.cjs');

const hasPython = ['python3', 'python'].some((c) => { try { return spawnSync(c, ['-V']).status === 0; } catch { return false; } });
const noPython = hasPython ? false : 'no python here';

const SUMMARY_OK = [
  'import openpyxl',
  'from collections import defaultdict',
  "wb = openpyxl.load_workbook('sales.xlsx')",
  "ws = wb['Sales']",
  'rows = list(ws.iter_rows(values_only=True))[1:]',
  'by = defaultdict(lambda: defaultdict(float))',
  'for date, cat, amt in rows:',
  '    by[str(date)[:7]][cat] += float(amt)',
  'for month in sorted(by):',
  '    total = 0.0',
  '    for cat in sorted(by[month]):',
  '        v = round(by[month][cat], 2)',
  '        total += v',
  '        print(f"{month} | {cat} | {v:.2f}")',
  '    print(f"{month} | TOTAL | {total:.2f}")',
].join('\n');

const SUMMARY_WRONG = [
  'import openpyxl',
  "wb = openpyxl.load_workbook('sales.xlsx')",
  'total = sum(float(r[2]) for r in list(wb["Sales"].iter_rows(values_only=True))[1:])',
  'print(f"TOTAL | {total:.2f}")',
].join('\n');

const VAT_OK = [
  'def invoice_totals(net, rate=0.15, withhold=0.03):',
  '    vat = round(net * rate, 2)',
  '    wh = round(net * withhold, 2)',
  "    return {'vat': vat, 'withhold': wh, 'total': round(net + vat - wh, 2)}",
  '',
  "if __name__ == '__main__':",
  "    assert invoice_totals(100.0)['total'] == 112.0",
  "    print('ok')",
].join('\n');

const VAT_UNROUNDED = [
  'def invoice_totals(net, rate=0.15, withhold=0.03):',
  "    return {'vat': net * rate, 'withhold': net * withhold, 'total': net + net * rate - net * withhold}",
  '',
  "if __name__ == '__main__':",
  "    print('ok')",
].join('\n');

test('the expected summary is the hand-worked one', () => {
  assert.deepStrictEqual(bench.expectedLines(), [
    ['2026-01', 'Food', 195.75],
    ['2026-01', 'Rent', 1200],
    ['2026-01', 'Utilities', 89.99],
    ['2026-01', 'TOTAL', 1485.74],
    ['2026-02', 'Food', 210.75],
    ['2026-02', 'Rent', 1200],
    ['2026-02', 'Utilities', 95],
    ['2026-02', 'TOTAL', 1505.75],
  ]);
});

test('the summary checker passes a correct script and fails a wrong one', { skip: noPython }, () => {
  const good = bench.checkSummary({ 'summary.py': SUMMARY_OK });
  assert.strictEqual(good.pass, true, good.reason);
  const bad = bench.checkSummary({ 'summary.py': SUMMARY_WRONG });
  assert.strictEqual(bad.pass, false, 'a one-line total must not pass as a monthly summary');
  assert.match(bad.reason, /expected 8/);
  const missing = bench.checkSummary({});
  assert.strictEqual(missing.pass, false);
  assert.match(missing.reason, /no summary\.py/);
});

test('the vat checker passes a correct function and fails one that never rounds', { skip: noPython }, () => {
  const good = bench.checkVat({ 'vat.py': VAT_OK });
  assert.strictEqual(good.pass, true, good.reason);
  const bad = bench.checkVat({ 'vat.py': VAT_UNROUNDED });
  assert.strictEqual(bad.pass, false, 'unrounded arithmetic must not pass the rounding rules');
  assert.match(bad.reason, /expected 185\.18/);
});

test('a file in a subfolder is still found by name', { skip: noPython }, () => {
  const r = bench.checkVat({ 'invoices/vat.py': VAT_OK });
  assert.strictEqual(r.pass, true, r.reason);
});

test('an unknown task is a fail, never a silent pass', () => {
  const r = bench.check('nope', { 'x.py': '' });
  assert.strictEqual(r.pass, false);
  assert.match(r.reason, /unknown task/);
});

test('the workbook the model is given holds the fixture rows', { skip: noPython }, () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-wb-'));
  const w = bench.writeWorkbook(dir);
  assert.strictEqual(w.ok, true, w.reason);
  const py = ['python3', 'python'].find((c) => { try { return spawnSync(c, ['-V']).status === 0; } catch { return false; } });
  const r = spawnSync(py, ['-c', 'import openpyxl,sys;wb=openpyxl.load_workbook(sys.argv[1]);ws=wb["Sales"];print(len(list(ws.iter_rows())));print(ws.title)', path.join(dir, 'sales.xlsx')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^8\r?\nSales/m);
});
