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

const pythonCmd = ['python3', 'python'].find((c) => { try { return spawnSync(c, ['-V']).status === 0; } catch { return false; } });
const hasPython = Boolean(pythonCmd);
const noPython = hasPython ? false : 'no python here';
// Two of these checkers build sales.xlsx with openpyxl. A runner with python but without openpyxl failed this file on
// 2026-12-07 (ci run 47907657447: ModuleNotFoundError: No module named 'openpyxl') and turned the whole gate red for a
// reason that says nothing about the code. ci.yml installs openpyxl so they really run there; this gate keeps a machine
// without it honest instead of red, and says so out loud in the skip reason.
const hasOpenpyxl = hasPython ? (() => { try { return spawnSync(pythonCmd, ['-c', 'import openpyxl']).status === 0; } catch { return false; } })() : false;
const noWorkbook = hasOpenpyxl ? false : 'openpyxl is not installed here, so sales.xlsx cannot be built';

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

const TUNNEL_OK = [
  'import socket, struct, threading',
  '',
  'def pipe(a, b):',
  '    try:',
  '        while True:',
  '            d = a.recv(4096)',
  '            if not d:',
  '                break',
  '            b.sendall(d)',
  '    except OSError:',
  '        pass',
  '    finally:',
  '        try:',
  '            b.shutdown(socket.SHUT_WR)',
  '        except OSError:',
  '            pass',
  '',
  'def handle(c):',
  '    try:',
  '        h = c.recv(2)',
  '        if len(h) < 2 or h[0] != 5:',
  '            return',
  '        c.recv(h[1])',
  '        c.sendall(b"\\x05\\x00")',
  '        r = c.recv(4)',
  '        if len(r) < 4 or r[1] != 1:',
  '            return',
  '        if r[3] == 1:',
  '            host = socket.inet_ntoa(c.recv(4))',
  '        elif r[3] == 3:',
  '            host = c.recv(c.recv(1)[0]).decode()',
  '        else:',
  '            return',
  '        port = struct.unpack("!H", c.recv(2))[0]',
  '        up = socket.create_connection((host, port), timeout=10)',
  '        c.sendall(b"\\x05\\x00\\x00\\x01" + socket.inet_aton("127.0.0.1") + struct.pack("!H", 0))',
  '        threading.Thread(target=pipe, args=(up, c), daemon=True).start()',
  '        pipe(c, up)',
  '    except OSError:',
  '        pass',
  '    finally:',
  '        try:',
  '            c.close()',
  '        except OSError:',
  '            pass',
  '',
  's = socket.socket()',
  's.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
  's.bind(("127.0.0.1", 1080))',
  's.listen(50)',
  'while True:',
  '    c, _ = s.accept()',
  '    threading.Thread(target=handle, args=(c,), daemon=True).start()',
].join('\n');

// Answers the handshake and says CONNECT succeeded, then closes without relaying a byte: the shape that looks like a
// working proxy to a reader and moves no traffic.
const TUNNEL_STUB = [
  'import socket',
  's = socket.socket()',
  's.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
  's.bind(("127.0.0.1", 1080))',
  's.listen(5)',
  'while True:',
  '    c, _ = s.accept()',
  '    try:',
  '        c.recv(2)',
  '        c.recv(255)',
  '        c.sendall(b"\\x05\\x00")',
  '        c.recv(10)',
  '        c.sendall(b"\\x05\\x00\\x00\\x01\\x7f\\x00\\x00\\x01\\x00\\x00")',
  '    except OSError:',
  '        pass',
  '    c.close()',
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

test('the summary checker passes a correct script and fails a wrong one', { skip: noPython || noWorkbook }, () => {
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

test('the workbook the model is given holds the fixture rows', { skip: noPython || noWorkbook }, () => {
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

test('the tunnel checker passes a working SOCKS5 CONNECT relay', { skip: noPython }, () => {
  const r = bench.check('tunnel', { 'socks5.py': TUNNEL_OK });
  assert.strictEqual(r.pass, true, r.reason);
});

test('the tunnel checker fails a proxy that answers the handshake but never relays', { skip: noPython }, () => {
  const r = bench.check('tunnel', { 'socks5.py': TUNNEL_STUB });
  assert.strictEqual(r.pass, false);
  assert.match(r.reason, /VPN_RESULT FAIL/);
});

test('the tunnel checker fails when the model wrote no file', () => {
  const r = bench.check('tunnel', {});
  assert.strictEqual(r.pass, false);
  assert.match(r.reason, /no socks5\.py was written/);
});
