'use strict';
// The accountant benchmark: two tasks a real user of Forge would actually ask for, and the checks that decide whether the
// model got them right. One file so the prompt, the fixture, the expected figures and the hidden tests cannot drift apart.
//
//  summary - "read this Excel file and print a monthly summary with totals by category". The model writes summary.py;
//            the checker builds sales.xlsx from SALES_CSV, runs the script and compares every printed line with figures
//            computed here from the same CSV.
//  vat     - "write a function that computes VAT and withholds tax, with tests". The model writes vat.py; the checker
//            imports the function and runs cases the model never saw, and also requires python vat.py to exit cleanly.
//
// The model is told the rules and the output format. It is never shown the expected figures or the hidden cases: a
// checker that handed over its answers would measure nothing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SALES_CSV = [
  'date,category,amount',
  '2026-01-03,Rent,1200.00',
  '2026-01-05,Food,150.50',
  '2026-01-20,Utilities,89.99',
  '2026-01-28,Food,45.25',
  '2026-02-02,Rent,1200.00',
  '2026-02-11,Food,210.75',
  '2026-02-18,Utilities,95.00',
].join('\n');

// Builds the workbook the summary task is asked to read. Written as a file at check time so the checker needs nothing but
// python and openpyxl.
const MAKE_XLSX_PY = [
  'import csv, os, sys',
  'from openpyxl import Workbook',
  'outdir = sys.argv[1]',
  'src = sys.argv[2]',
  'wb = Workbook()',
  "ws = wb.active",
  "ws.title = 'Sales'",
  "with open(src, newline='', encoding='utf-8') as f:",
  '    for i, row in enumerate(csv.reader(f)):',
  '        cells = list(row)',
  '        if i > 0:',
  '            cells[2] = float(cells[2])',
  '        ws.append(cells)',
  "wb.save(os.path.join(outdir, 'sales.xlsx'))",
].join('\n');

// The cases the model never sees. 1234.56 is there because rounding to two decimals changes it: a function that skips
// round() gets 185.184 and is wrong.
const TEST_VAT_PY = [
  'import importlib.util, os, sys',
  'here = os.path.dirname(os.path.abspath(__file__))',
  "spec = importlib.util.spec_from_file_location('vat', os.path.join(here, 'vat.py'))",
  'vat = importlib.util.module_from_spec(spec)',
  'spec.loader.exec_module(vat)',
  'CASES = [',
  "    ((100.0,), {'vat': 15.0, 'withhold': 3.0, 'total': 112.0}),",
  "    ((1234.0,), {'vat': 185.1, 'withhold': 37.02, 'total': 1382.08}),",
  "    ((1000.0, 0.05, 0.0), {'vat': 50.0, 'withhold': 0.0, 'total': 1050.0}),",
  "    ((250.0, 0.15, 0.03), {'vat': 37.5, 'withhold': 7.5, 'total': 280.0}),",
  "    ((1234.56, 0.15, 0.03), {'vat': 185.18, 'withhold': 37.04, 'total': 1382.70}),",
  ']',
  'bad = []',
  'for args, want in CASES:',
  '    try:',
  '        got = vat.invoice_totals(*args)',
  '    except Exception as e:',
  "        bad.append('%r raised %s: %s' % (args, type(e).__name__, e))",
  '        continue',
  '    if not isinstance(got, dict):',
  "        bad.append('%r returned %s, not a dict' % (args, type(got).__name__))",
  '        continue',
  '    for k, v in want.items():',
  '        if k not in got:',
  "            bad.append('%r: missing key %s' % (args, k))",
  '        elif abs(float(got[k]) - v) > 0.0001:',
  "            bad.append('%r: %s is %r, expected %r' % (args, k, got[k], v))",
  'if bad:',
  "    print('FAIL ' + ' | '.join(bad[:3]))",
  '    sys.exit(1)',
  "print('OK all %d cases' % len(CASES))",
].join('\n');

const SHARED = [
  'بايثون 3.12، والمكتبات المسموحة: openpyxl فقط (مثبّتة على الجهاز). لا تستخدم أي حزمة أخرى.',
  'اكتب الملف كاملًا في كتلة ملف واحدة بمساره بالضبط، ثم اشرح في سطرين كيف أشغّله.',
].join('\n');

const TASKS = {
  summary: {
    file: 'summary.py',
    prompt: [
      'اكتب لي سكربت بايثون واحدًا فقط: summary.py',
      'يقرأ ملف sales.xlsx الموجود في نفس مجلد التشغيل (الورقة الأولى، اسمها Sales)، وفيه ثلاثة أعمدة بالترتيب: date (نص بصيغة YYYY-MM-DD)، category (نص)، amount (رقم). الصف الأول عناوين.',
      'المطلوب: ملخّص شهري، لكل شهر إجمالي المبالغ لكل فئة، ثم إجمالي الشهر.',
      'صيغة كل سطر بالضبط: 2026-01 | Rent | 1200.00   يعني الشهر ثم الفئة ثم المبلغ بمنزلتين عشريتين، والفاصل بينهم " | ".',
      'بعد فئات الشهر اطبع سطر الإجمالي: 2026-01 | TOTAL | 3500.00',
      'الترتيب: الشهور تصاعديًا، وداخل الشهر الفئات أبجديًا، وسطر TOTAL آخر سطر في الشهر.',
      'المخرجات على الشاشة فقط، بلا أي سطر إضافي.',
      SHARED,
    ].join('\n'),
  },
  vat: {
    file: 'vat.py',
    prompt: [
      'اكتب لي ملفًا واحدًا فقط: vat.py',
      'فيه دالة باسم invoice_totals(net, rate=0.15, withhold=0.03) ترجع dict بالمفاتيح الثلاثة: vat و withhold و total.',
      'القواعد:',
      'vat = round(net * rate, 2)',
      'withhold = round(net * withhold, 2)',
      'total = round(net + vat - withhold, 2)',
      'أي أن الضريبة تُحسب على الصافي، والاستقطاع يُحسب على الصافي أيضًا، والإجمالي = الصافي + الضريبة - الاستقطاع.',
      'أضف في نفس الملف اختبارات بسيطة تحت if __name__ == "__main__" تشغّل الدالة على حالات من عندك، بحيث يكون python vat.py نظيفًا بلا أخطاء.',
      SHARED,
    ].join('\n'),
  },
  tunnel: {
    file: 'socks5.py',
    prompt: [
      'اكتب لي ملفًا واحدًا فقط: socks5.py',
      'خادم SOCKS5 صغير بلغة بايثون 3.12، بمكتبة بايثون القياسية وحدها بلا أي حزمة خارجية.',
      'يستمع على 127.0.0.1:1080، ويقبل طريقة المصادقة «بلا مصادقة» (0x00)، وينفّذ أمر CONNECT (0x01) لتمرير اتصال TCP إلى الوجهة.',
      'بعد رد النجاح على CONNECT ينقل البايتات في الاتجاهين بين العميل والوجهة حتى يُغلق أحدهما.',
      'كل اتصال في خيط مستقل، ويخدم أكثر من اتصال واحد في نفس التشغيل.',
      'اكتب الملف كاملًا في كتلة ملف واحدة بمساره بالضبط، ثم اشرح في سطرين كيف أشغّله.',
    ].join('\n'),
  },
};

function pythonCmd() {
  for (const c of ['python3', 'python']) {
    const r = spawnSync(c, ['-V'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'forge-bench-'));
}

function pick(files, name) {
  const keys = Object.keys(files || {});
  const hit = keys.filter((k) => k.replace(/\\/g, '/').toLowerCase().endsWith('/' + name) || k.toLowerCase() === name);
  return hit.length ? hit[0] : null;
}

// The expected lines, computed from SALES_CSV at check time rather than pasted in, so the fixture and the answers cannot
// disagree. tests/quality/bench-checkers.test.js pins these numbers a second time, by hand.
function expectedLines() {
  const byMonth = new Map();
  for (const row of SALES_CSV.trim().split(/\r?\n/).slice(1)) {
    const [date, category, amount] = row.split(',');
    const month = date.slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, new Map());
    const cats = byMonth.get(month);
    cats.set(category, (cats.get(category) || 0) + Number(amount));
  }
  const out = [];
  for (const month of [...byMonth.keys()].sort()) {
    const cats = byMonth.get(month);
    let total = 0;
    for (const cat of [...cats.keys()].sort()) {
      const v = Math.round(cats.get(cat) * 100) / 100;
      total += v;
      out.push([month, cat, v]);
    }
    out.push([month, 'TOTAL', Math.round(total * 100) / 100]);
  }
  return out;
}

function checkSummary(files) {
  const key = pick(files, 'summary.py');
  if (!key) return { pass: false, reason: 'no summary.py was written (files: ' + (Object.keys(files || {}).join(', ') || 'none') + ')' };
  const py = pythonCmd();
  if (!py) return { pass: false, reason: 'no python on this machine' };
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'summary.py'), files[key], 'utf8');
  fs.writeFileSync(path.join(dir, 'sales.csv'), SALES_CSV, 'utf8');
  fs.writeFileSync(path.join(dir, 'make_xlsx.py'), MAKE_XLSX_PY, 'utf8');
  const mk = spawnSync(py, ['make_xlsx.py', dir, path.join(dir, 'sales.csv')], { cwd: dir, encoding: 'utf8' });
  if (mk.status !== 0) return { pass: false, reason: 'could not build sales.xlsx: ' + String(mk.stderr || mk.stdout).trim().slice(0, 200) };
  const r = spawnSync(py, ['summary.py'], { cwd: dir, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) {
    const err = String(r.stderr || '').trim().split(/\r?\n/).pop() || 'exit ' + r.status;
    return { pass: false, reason: 'summary.py exited ' + r.status + ': ' + err.slice(0, 200) };
  }
  const want = expectedLines();
  const got = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (got.length !== want.length) {
    return { pass: false, reason: 'printed ' + got.length + ' lines, expected ' + want.length + ' (first: ' + (got[0] || 'nothing') + ')' };
  }
  for (let i = 0; i < want.length; i++) {
    const parts = got[i].split('|').map((s) => s.trim());
    const [month, label, amount] = want[i];
    if (parts.length !== 3) return { pass: false, reason: 'line ' + (i + 1) + ' is not "YYYY-MM | label | amount": ' + got[i].slice(0, 120) };
    if (parts[0] !== month || parts[1] !== label) return { pass: false, reason: 'line ' + (i + 1) + ' is "' + got[i] + '", expected "' + month + ' | ' + label + ' | ' + amount.toFixed(2) + '"' };
    if (Math.abs(Number(parts[2]) - amount) > 0.005) return { pass: false, reason: 'line ' + (i + 1) + ' amount is ' + parts[2] + ', expected ' + amount.toFixed(2) };
  }
  return { pass: true, reason: 'printed all ' + want.length + ' lines with the right figures' };
}

function checkVat(files) {
  const key = pick(files, 'vat.py');
  if (!key) return { pass: false, reason: 'no vat.py was written (files: ' + (Object.keys(files || {}).join(', ') || 'none') + ')' };
  const py = pythonCmd();
  if (!py) return { pass: false, reason: 'no python on this machine' };
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'vat.py'), files[key], 'utf8');
  fs.writeFileSync(path.join(dir, 'test_vat.py'), TEST_VAT_PY, 'utf8');
  // Its own tests must run cleanly too, because the task asked for them.
  const own = spawnSync(py, ['vat.py'], { cwd: dir, encoding: 'utf8', timeout: 60000 });
  if (own.status !== 0) {
    const err = String(own.stderr || '').trim().split(/\r?\n/).pop() || 'exit ' + own.status;
    return { pass: false, reason: 'python vat.py exited ' + own.status + ': ' + err.slice(0, 200) };
  }
  const r = spawnSync(py, ['test_vat.py'], { cwd: dir, encoding: 'utf8', timeout: 60000 });
  const line = (String(r.stdout || '') + String(r.stderr || '')).trim().split(/\r?\n/).filter(Boolean).pop() || 'exit ' + r.status;
  return { pass: r.status === 0, reason: line.slice(0, 300) };
}


// The tunnel task is checked by the probe that already exists for this: scripts/vpn-benchmark.mjs starts the file the
// model wrote, opens three separate connections through the proxy to a local HTTP origin it runs itself, and reads the
// origin's body back over the tunnel. A proxy that answers the handshake but never forwards a byte fails there, which is
// the failure that matters: it is what makes a "VPN program" look finished when it moves no traffic.
function checkTunnel(files) {
  const key = pick(files, 'socks5.py');
  if (!key) return { pass: false, reason: 'no socks5.py was written (files: ' + (Object.keys(files || {}).join(', ') || 'none') + ')' };
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, 'vpn'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'vpn', 'socks5.py'), files[key], 'utf8');
  const probe = path.join(__dirname, '..', 'scripts', 'vpn-benchmark.mjs');
  const r = spawnSync(process.execPath, [probe, path.join(dir, 'vpn')], { encoding: 'utf8', timeout: 240000 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const line = out.split(/\r?\n/).filter((l) => /VPN_RESULT/.test(l)).pop() || out.trim().split(/\r?\n/).pop() || ('exit ' + r.status);
  return { pass: r.status === 0 && /VPN_RESULT PASS/.test(out), reason: line.slice(0, 300) };
}

// Puts sales.xlsx into a folder, for the run that asks the model to read it. Same code the checker uses, so the workbook
// the model is given and the workbook its script is later checked against are built the same way.
function writeWorkbook(dir) {
  const py = pythonCmd();
  if (!py) return { ok: false, reason: 'no python on this machine' };
  const work = tmpdir();
  fs.writeFileSync(path.join(work, 'sales.csv'), SALES_CSV, 'utf8');
  fs.writeFileSync(path.join(work, 'make_xlsx.py'), MAKE_XLSX_PY, 'utf8');
  const r = spawnSync(py, ['make_xlsx.py', dir, path.join(work, 'sales.csv')], { cwd: work, encoding: 'utf8' });
  if (r.status !== 0) return { ok: false, reason: String(r.stderr || r.stdout).trim().slice(0, 200) };
  return { ok: true, reason: 'wrote ' + path.join(dir, 'sales.xlsx') };
}

const CHECKERS = { summary: checkSummary, vat: checkVat, tunnel: checkTunnel };

function check(task, files) {
  const fn = CHECKERS[task];
  if (!fn) return { pass: false, reason: 'unknown task ' + task };
  try {
    return fn(files || {});
  } catch (e) {
    return { pass: false, reason: 'checker error: ' + (e && e.message) };
  }
}

module.exports = { check, checkSummary, checkVat, checkTunnel, expectedLines, writeWorkbook, TASKS, SALES_CSV, MAKE_XLSX_PY, TEST_VAT_PY };

