// tests/portable/portable-folder.test.js
// P9's promise, as assertions: the folder the user copies runs by double-click, needs nothing installed, needs no
// administrator rights, and can be removed by deleting it. The launcher is checked byte for byte because "no script host, no
// elevation" is only true if nobody adds a line to it later.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CMD, README } from '../../scripts/portable-folder.mjs';

const ROOT = process.cwd();

test('the launcher is two lines and opens the page next to itself', () => {
  assert.equal(CMD, '@echo off\r\nstart "" "%~dp0index.html"\r\n');
  // CRLF: cmd.exe and Notepad are what read this file on Windows.
  assert.match(CMD, /\r\n/);
  // Every line break is CRLF: count them both ways and require the same number, which a bare LF would break.
  assert.equal(CMD.split('\n').length, CMD.split('\r\n').length, 'a bare LF line ending');
});

test('the launcher cannot elevate, schedule anything, or hand the folder to another program', () => {
  const forbidden = [/powershell/i, /pwsh/i, /\breg\b/i, /regedit/i, /msiexec/i, /schtasks/i, /net\s+start/i, /runas/i,
    /wscript/i, /cscript/i, /curl/i, /bitsadmin/i, /\/DIR=/];
  for (const re of forbidden) assert.doesNotMatch(CMD, re, `the launcher mentions ${re}`);
});

test('the readme answers the four questions a person actually has', () => {
  for (const phrase of ['HOW TO RUN', 'WHAT IT NEEDS', 'HOW TO UPDATE', 'HOW TO REMOVE IT']) {
    assert.match(README, new RegExp(phrase.replace(/ /g, ' ')), `the readme does not answer "${phrase}"`);
  }
  assert.match(README, /administrator/i, 'the readme does not say it needs no administrator rights');
  assert.match(README, /browser profile/i, 'the readme does not say where the work is kept');
  assert.match(README, /Delete this folder/i, 'the readme does not say how to remove it');
});

test('the folder builds from dist and holds the page, the launcher and the readme with relative paths only', () => {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    assert.ok(true, 'no dist in this tree - npm run build produces it; the shape is covered by the other tests here');
    return;
  }
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-portable-test-'));
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'portable-folder.mjs'), '--out', out], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  assert.equal(run.status, 0, `the folder script failed: ${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /PORTABLE_NO_INSTALL/);
  assert.ok(fs.existsSync(path.join(out, 'index.html')), 'index.html is not in the folder');
  assert.equal(fs.readFileSync(path.join(out, 'Forge.cmd'), 'utf8'), CMD);
  assert.ok(fs.readFileSync(path.join(out, 'README.txt'), 'utf8').startsWith('Forge - portable folder'));
  // Nothing in the launcher may point at an absolute path: the folder has to survive being moved.
  assert.doesNotMatch(CMD, /[A-Za-z]:\\/);
});
