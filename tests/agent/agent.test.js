// The agent loop, the stuck handler and the scout policy. Every case uses a fake model and fake tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, parseAction, LIMITS } from '../../scripts/agent/loop.mjs';
import { detectStuck, failureDigest, searchPlan, errorLine } from '../../scripts/agent/stuck.mjs';
import { judgeRepo, judgeFile } from '../../scripts/agent/policy.mjs';

const script = (replies) => { let i = 0; return async () => replies[Math.min(i++, replies.length - 1)]; };
const act = (tool, args = {}) => JSON.stringify({ tool, args });
const base = { system: 's', task: 't', research: async () => [] };

test('agent: it acts, sees the real output, and acts again until done', async () => {
  const seen = [];
  const r = await runAgent({ ...base,
    model: script([act('write_file', { path: 'a' }), act('run_check'), JSON.stringify({ done: true, summary: 'ok' })]),
    tools: { write_file: { run: async () => ({ ok: true, output: 'wrote a' }) }, run_check: { run: async () => { seen.push(1); return { ok: true, output: 'PASS' }; } } } });
  assert.equal(r.stopped, 'done');
  assert.deepEqual(r.steps.map((s) => s.tool), ['write_file', 'run_check', 'done']);
  assert.equal(r.lastCheckOk, true);
  assert.equal(seen.length, 1);
});

test('agent: a reply that is not an action is asked for again, then recorded as a step, not a crash', async () => {
  let calls = 0;
  const model = async () => { calls++; return calls === 1 ? 'I will think' : 'I will think again'; };
  const r = await runAgent({ ...base, model, tools: {} }, { ...LIMITS, maxSteps: 1 });
  assert.equal(calls, 2, 'the step cost one resample, not a bare failure');
  assert.equal(r.steps[0].ok, false);
  assert.match(r.steps[0].observation, /not one JSON action/);
  assert.match(r.steps[0].observation, /I will think again/, 'what the model said is kept, so the cause can be read later');
  assert.equal(r.stopped, 'step limit');
});

test('agent: an unparseable reply that the resample turns into an action costs no step', async () => {
  const replies = ['thinking about it', act('write_file', { path: 'a' }), act('run_check'), JSON.stringify({ done: true, summary: 'ok' })];
  let calls = 0;
  const model = async () => replies[Math.min(calls++, replies.length - 1)];
  const r = await runAgent({ ...base, model, tools: { write_file: { run: async () => ({ ok: true, output: 'wrote a' }) }, run_check: { run: async () => ({ ok: true, output: 'CHECK_RESULT PASS' }) } } });
  assert.deepEqual(r.steps.map((s) => s.tool), ['write_file', 'run_check', 'done']);
  assert.equal(r.steps.every((s) => s.ok), true);
  assert.equal(r.resamples, 1);
  assert.equal(calls, 4);
  assert.equal(r.stopped, 'done');
});

test('agent: the resample is bounded to one per step even when the limit object leaves the field out', async () => {
  let calls = 0;
  const model = async () => { calls++; return 'still prose, no object at all'; };
  model.lastFinish = () => 'MALFORMED_FUNCTION_CALL';
  // The limit object here has no maxResamples, which is how older callers build it: the bound must still hold.
  const r = await runAgent({ ...base, model, tools: {} }, { maxSteps: 1, maxStuckHandlings: 0, maxMs: 60000, obsChars: 200 });
  assert.equal(calls, 2, 'a missing field still means one resample, not an unbounded retry');
  assert.equal(r.resamples, 1);
  assert.match(r.steps[0].observation, /MALFORMED_FUNCTION_CALL/, 'the provider finish reason is in the record');
});

test('agent: a resample bound of zero asks once and records the failure', async () => {
  let calls = 0;
  const model = async () => { calls++; return 'prose with no object'; };
  const r = await runAgent({ ...base, model, tools: {} }, { maxSteps: 1, maxResamples: 0, maxStuckHandlings: 0, maxMs: 60000, obsChars: 200 });
  assert.equal(calls, 1);
  assert.equal(r.resamples, 0);
  assert.equal(r.steps[0].ok, false);
});

test('agent: parseAction takes the first JSON action out of prose and fences', () => {
  assert.deepEqual(parseAction('sure\n```json\n{"tool":"run","args":{"cmd":"ls {x}"}}\n```'), { tool: 'run', args: { cmd: 'ls {x}' } });
  assert.equal(parseAction('no json here'), null);
  assert.equal(parseAction('{"other":1}'), null);
});

test('agent: the same failure twice is stuck, and the handler searches for the actual error text', async () => {
  const queries = [];
  const failing = { run: async () => ({ ok: false, output: 'VPN_CAUSE your program raised ValueError: not enough values to unpack (expected 2, got 1) at socks5.py:12' }) };
  const r = await runAgent({ ...base,
    research: async (q) => { queries.push(q); return [{ title: 'unpack bytes', url: 'https://example.test/q', snippet: 'indexing bytes gives int' }]; },
    model: script([act('run_check'), act('run_check'), JSON.stringify({ done: true, summary: 'x' })]),
    tools: { run_check: failing } });
  assert.ok(r.stuckHandled >= 1);
  assert.ok(queries.length >= 1);
  assert.ok(queries.some((q) => /not enough values to unpack/.test(q.query)));
  assert.ok(r.searched[0].results[0].includes('https://example.test/q'));
});

test('agent: the stuck handler is bounded and the report names the wall', async () => {
  const r = await runAgent({ ...base, model: script([act('run_check')]),
    tools: { run_check: { run: async () => ({ ok: false, output: 'Error: boom 1' }) } } }, { ...LIMITS, maxSteps: 40, maxStuckHandlings: 2 });
  assert.equal(r.stopped, 'stuck, out of attempts');
  assert.match(r.detail, /boom/);
  assert.equal(r.stuckHandled, 2);
});

test('agent: it cannot loop forever, a step limit and a time limit stop it', async () => {
  const r = await runAgent({ ...base, model: script([act('noop')]), tools: { noop: { run: async () => ({ ok: true, output: 'fine' }) } } }, { ...LIMITS, maxSteps: 3 });
  assert.equal(r.stopped, 'step limit');
  let t = 0;
  const r2 = await runAgent({ ...base, now: () => (t += 1000), model: script([act('noop')]), tools: { noop: { run: async () => ({ ok: true, output: 'fine' }) } } }, { ...LIMITS, maxMs: 2500 });
  assert.equal(r2.stopped, 'time limit');
});

test('agent: an unknown tool is told what exists and does not run anything', async () => {
  const r = await runAgent({ ...base, model: script([act('rm_everything'), JSON.stringify({ done: true })]), tools: {} });
  assert.equal(r.steps[0].ok, false);
  assert.match(r.steps[0].observation, /no such tool/);
});

test('stuck: an empty step, a tool error and a missing dependency are each stuck', () => {
  assert.equal(detectStuck([{ ok: true, observation: '  ' }]).stuck, true);
  assert.equal(detectStuck([{ ok: false, toolError: true, observation: 'EACCES' }]).stuck, true);
  assert.equal(detectStuck([{ ok: false, observation: "ModuleNotFoundError: No module named 'curio'" }]).stuck, true);
  assert.equal(detectStuck([{ ok: true, observation: 'all good' }]).stuck, false);
});

test('stuck: a changed line number is still the same failure', () => {
  assert.equal(failureDigest('Error at socks5.py:12 in /tmp/a/x'), failureDigest('Error at socks5.py:48 in /work/b/x'));
  assert.equal(detectStuck([{ ok: false, tool: 'run_check', observation: 'Error line 12' }, { ok: false, tool: 'run_check', observation: 'Error line 40' }]).stuck, true);
});

test('stuck: the search is built from the real error, with paths removed', () => {
  assert.equal(errorLine('x\nTypeError: a bytes-like object is required, not int (/tmp/q/socks5.py)'), 'TypeError: a bytes-like object is required, not int ()');
  const p = searchPlan('ValueError: not enough values to unpack', 'python');
  assert.equal(p[0].source, 'github-issues');
  assert.ok(p.some((x) => x.source === 'stackoverflow'));
  assert.deepEqual(searchPlan(''), []);
});

const repo = (o = {}) => ({ license: { spdx_id: 'MIT' }, archived: false, fork: false, pushed_at: '2026-06-01T00:00:00Z', size: 100, ...o });
const NOW = Date.parse('2026-12-09T00:00:00Z');

test('policy: only a licence that permits use passes; none and NOASSERTION and GPL are refused', () => {
  assert.equal(judgeRepo(repo(), NOW).ok, true);
  for (const l of [null, 'NOASSERTION', 'GPL-3.0', 'AGPL-3.0', 'LGPL-2.1']) {
    const r = judgeRepo(repo({ license: l === null ? null : { spdx_id: l } }), NOW);
    assert.equal(r.ok, false, String(l));
    assert.match(r.reasons[0], /licence/);
  }
});

test('policy: archived, forked, stale and oversized repos are each refused with their own reason', () => {
  assert.match(judgeRepo(repo({ archived: true }), NOW).reasons.join(), /archived/);
  assert.match(judgeRepo(repo({ fork: true }), NOW).reasons.join(), /fork/);
  assert.match(judgeRepo(repo({ pushed_at: '2023-01-01T00:00:00Z' }), NOW).reasons.join(), /no push in/);
  assert.match(judgeRepo(repo({ size: 99999 }), NOW).reasons.join(), /KB/);
  assert.equal(judgeFile({ size: 100000 }).ok, false);
  assert.equal(judgeFile({ size: 5000 }).ok, true);
});

import { pickFiles, upsert, scout } from '../../scripts/agent/scout.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('scout: it picks small, shallow source files and leaves tests and oversized files', () => {
  const cap = { filePattern: '\\.py$' };
  const tree = [
    { path: 'srv.py', type: 'blob', size: 4000 }, { path: 'tests/test_srv.py', type: 'blob', size: 4000 }, { path: 'setup.py', type: 'blob', size: 900 },
    { path: 'big.py', type: 'blob', size: 900000 }, { path: 'a/b/deep.py', type: 'blob', size: 2000 }, { path: 'README.md', type: 'blob', size: 3000 }, { path: 'tiny.py', type: 'blob', size: 100 },
  ];
  assert.deepEqual(pickFiles(tree, cap).map((t) => t.path), ['srv.py', 'a/b/deep.py']);
});

test('scout: upsert replaces the same repo and file instead of listing it twice', () => {
  const m = { tools: [] };
  upsert(m, { repo_url: 'u', file: 'a.py', wired: false });
  upsert(m, { repo_url: 'u', file: 'a.py', wired: true });
  assert.equal(m.tools.length, 1);
  assert.equal(m.tools[0].wired, true);
});

test('scout: a candidate is wired only if its probe passed, and a refused licence is never fetched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-t-'));
  const manifestPath = path.join(dir, 'm.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ tools: [] }));
  const body = 'import socket\n# socks server\n' + 'x = 1\n'.repeat(200);
  const repos = { 'o/good': { license: { spdx_id: 'MIT' } }, 'o/gpl': { license: { spdx_id: 'GPL-3.0' } }, 'o/bad': { license: { spdx_id: 'MIT' } } };
  const fetched = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    const j = (o) => ({ ok: true, status: 200, json: async () => o });
    if (u.includes('/search/repositories')) return j({ items: Object.keys(repos).map((n) => ({ full_name: n, name: n.split('/')[1], html_url: 'https://github.com/' + n, default_branch: 'main', archived: false, fork: false, pushed_at: new Date().toISOString(), size: 10, stargazers_count: 5, ...repos[n] })) });
    const m = u.match(/\/repos\/(o\/\w+)(\/.*)?$/);
    if (m && !m[2]) return j({ full_name: m[1], name: m[1].split('/')[1], html_url: 'https://github.com/' + m[1], default_branch: 'main', archived: false, fork: false, pushed_at: new Date().toISOString(), size: 10, ...repos[m[1]] });
    if (u.includes('/commits/')) return j({ sha: 'b'.repeat(40) });
    if (u.includes('/git/trees/')) return j({ tree: [{ path: 'srv.py', type: 'blob', size: body.length }] });
    if (u.startsWith('https://raw.githubusercontent.com/')) { fetched.push(u); return { ok: true, status: 200, text: async () => body }; }
    return { ok: false, status: 404 };
  };
  // the probe passes for the first candidate it is given and fails the next, so the wiring follows the probe, not the search
  // order. The probe now runs three times per candidate (the median of the runs is the number a swap is decided on), so the
  // verdict is keyed by the candidate's own directory rather than by call count.
  const verdict = new Map();
  const probes = { p: (d) => {
    if (!verdict.has(d)) verdict.set(d, verdict.size === 0);
    return { passed: verdict.get(d) && fs.readFileSync(path.join(d, 'vpn/socks5.py'), 'utf8').includes('socket'), note: 'fake' };
  } };
  const cap = { id: 'c', need: 'n', queries: ['q'], filePattern: '\\.py$', contentMustHave: ['socket'], contentAnyOf: ['socks'], dest: 'vpn/socks5.py', probe: 'p', maxTrials: 5 };
  const m = await scout({ manifestPath, capabilities: [cap], probes, log: () => {} });
  assert.equal(fetched.length, 2, 'the GPL repo was never fetched');
  assert.deepEqual(m.tools.map((t) => [t.repo_url.split('/').pop(), t.wired]).sort(), [['bad', false], ['good', true]].sort());
  for (const t of m.tools) assert.equal(t.probe.ran, true);
  assert.ok(m.tools.every((t) => t.licence === 'MIT' && /^https:\/\/github\.com\//.test(t.repo_url)));
});

test('policy: a candidate that needs a package installed is not usable on a free runner', async () => {
  const { stdlibOnly } = await import('../../scripts/agent/policy.mjs');
  assert.equal(stdlibOnly('import socket\nimport struct\nfrom socketserver import TCPServer\n').ok, true);
  const r = stdlibOnly('import socket\nimport curio\nfrom asysocks.common import x\n');
  assert.equal(r.ok, false);
  assert.equal(r.reasons.length, 2);
});

test('stuck: an import failure of a file the agent just fetched is searched as the tool, not as the error', async () => {
  const { selfInflicted } = await import('../../scripts/agent/stuck.mjs');
  const steps = [{ tool: 'github_fetch', observation: 'vendored benita1024/SOCKS5-Proxy-Server/socks5proxy.py (MIT, 9365 bytes, commit a8c3643094) to vendor/socks5proxy.py' }];
  const own = selfInflicted("VPN_CAUSE the program raised ModuleNotFoundError: No module named 'vendor' at socks5.py:6", steps);
  assert.ok(own);
  assert.equal(own.repo, 'benita1024/SOCKS5-Proxy-Server');
  assert.ok(own.plan.every((q) => q.query.includes('benita1024/SOCKS5-Proxy-Server')));
  assert.equal(selfInflicted('TypeError: not enough values to unpack', steps), null);
  assert.equal(selfInflicted("No module named 'vendor'", []), null);
});

test('agent: the stuck handler searches the fetched tool when the error is the agent own import', async () => {
  const queries = [];
  const fetchStep = { run: async () => ({ ok: true, output: 'vendored o/r/srv.py (MIT, 900 bytes, commit abc) to vendor/srv.py' }) };
  const r = await runAgent({ ...base,
    research: async (q) => { queries.push(q.query); return []; },
    model: script([act('github_fetch', { repo: 'o/r', file: 'srv.py', dest: 'vendor/srv.py' }), act('run_check'), act('run_check'), JSON.stringify({ done: true })]),
    tools: { github_fetch: fetchStep, run_check: { run: async () => ({ ok: false, output: "VPN_CAUSE the program raised ModuleNotFoundError: No module named 'vendor'" }) } } });
  assert.ok(queries.some((q) => q.includes('o/r')), queries.join(' | '));
  assert.ok(r.stuckHandled >= 1);
});

test('done: a completion claim with nothing on disk and no check run is not accepted', async () => {
  const { acceptDone } = await import('../../scripts/agent/loop.mjs');
  assert.equal(acceptDone([]).ok, false);
  assert.match(acceptDone([]).reason, /no work on disk/);
  assert.equal(acceptDone([{ tool: 'run_check', ok: false }]).ok, false);
  assert.equal(acceptDone([{ tool: 'write_file', ok: true }, { tool: 'run_check', ok: false }]).ok, true);
  assert.equal(acceptDone([{ tool: 'copy_file', ok: true }, { tool: 'run_check', ok: true }]).ok, true);
  assert.equal(acceptDone([{ tool: 'write_file', ok: true }]).ok, false, 'a write with no check is still not a result');
});

test('escalation: a stall with nothing on disk hands the row to the cloud model, and the report keeps both halves', async () => {
  const { runAgent, shouldEscalate } = await import('../../scripts/agent/loop.mjs');
  assert.equal(shouldEscalate({ why: 'stuck, out of attempts' }, []), true);
  assert.equal(shouldEscalate({ why: 'done', detail: 'all good' }, []), false);
  assert.equal(shouldEscalate({ why: 'done', detail: 'x (rejected: no work on disk)' }, []), true);
  const tools = { write_file: { run: async () => ({ ok: true, output: 'wrote game/index.html' }) }, run_check: { run: async () => ({ ok: true, output: 'GAME_RESULT PASS' }) } };
  const local = async () => '{"done":true,"summary":"I think it is fine"}';
  const cloud = async (msgs) => {
    const last = msgs[msgs.length - 1].content;
    if (/Not done/.test(last)) return '{"tool":"write_file","args":{"path":"game/index.html","content":"x"}}';
    if (/Result of write_file/.test(last)) return '{"tool":"run_check","args":{}}';
    return '{"done":true,"summary":"wrote it and the check passed"}';
  };
  const r = await runAgent({ system: 's', task: 't', tools, research: async () => [], model: local, escalate: { model: cloud } }, { maxSteps: 8, maxStuckHandlings: 2, maxDoneRejections: 1, maxMs: 60000, obsChars: 500 });
  assert.equal(r.escalated, true, 'the row was handed to the cloud model');
  assert.equal(r.escalatedFrom.stopped, 'done');
  assert.equal(r.stopped, 'done');
  assert.ok(r.steps.some((s) => s.tool === 'write_file' && s.ok), 'the cloud model did the work');
  assert.ok(r.steps.some((s) => s.tool === 'run_check'), 'and ran the check');
});

test('agent: a tool that throws hands the model a named refusal, and the record keeps the argument names it used', async () => {
  const { runAgent } = await import('../../scripts/agent/loop.mjs');
  const tools = { write_file: { run: async () => { throw new Error('a path is required as a string, got nothing'); } } };
  const seq = ['{"tool":"write_file","args":{"file":"vpn/socks5.py","content":"x"}}', '{"done":true,"summary":"stop"}'];
  let i = 0;
  const model = async () => seq[Math.min(i++, seq.length - 1)];
  const r = await runAgent({ system: 's', task: 't', tools, research: async () => [], model }, { maxSteps: 4, maxStuckHandlings: 1, maxDoneRejections: 0, maxMs: 60000, obsChars: 800 });
  const step = r.steps[0];
  assert.match(step.observation, /refused: write_file was called with arguments \[file, content\]/, 'the refusal names the tool and the keys it was given');
  assert.match(step.observation, /a path is required as a string/, 'and keeps the reason');
  assert.deepEqual(Object.keys(step.args), ['file', 'content'], 'the record keeps the argument names the model used');
});

test('escalation: a row that did the work and passed is never escalated', async () => {
  const { runAgent } = await import('../../scripts/agent/loop.mjs');
  const tools = { write_file: { run: async () => ({ ok: true, output: 'wrote' }) }, run_check: { run: async () => ({ ok: true, output: 'PASS' }) } };
  const seq = ['{"tool":"write_file","args":{"path":"a"}}', '{"tool":"run_check","args":{}}', '{"done":true,"summary":"done"}'];
  let i = 0;
  const local = async () => seq[Math.min(i++, seq.length - 1)];
  let cloudCalls = 0;
  const cloud = async () => { cloudCalls++; return '{"done":true,"summary":"never"}'; };
  const r = await runAgent({ system: 's', task: 't', tools, research: async () => [], model: local, escalate: { model: cloud } }, { maxSteps: 8, maxStuckHandlings: 2, maxDoneRejections: 1, maxMs: 60000, obsChars: 500 });
  assert.equal(r.escalated, undefined);
  assert.equal(cloudCalls, 0);
});


test('agent: a stalled run hands over to the second model once, and the hand-off names what was tried', async () => {
  const cloudSaw = [];
  const local = async () => '{"tool":"probe","args":{}}';
  const cloud = async (messages) => { cloudSaw.push(messages); return '{"done":true,"summary":"finished"}'; };
  const tools = { probe: { run: async () => ({ ok: false, output: 'refused: the probe never works' }) } };
  const report = await runAgent({ model: local, tools, research: async () => [], system: 's', task: 't', escalate: { model: cloud } },
    { maxSteps: 8, maxStuckHandlings: 1, maxDoneRejections: 0, maxMs: 60000, obsChars: 1800 });
  assert.equal(report.escalated, true, 'the stalled run is handed over');
  assert.equal(cloudSaw.length, 1, 'the second model is called, once');
  const taskTurn = cloudSaw[0].find((m) => m.role === 'user').content;
  assert.match(taskTurn, /smaller local model worked on this/);
  assert.match(taskTurn, /probe\(failed\)/, 'the hand-off names the steps that were tried');
  assert.equal(report.escalatedFrom.stopped, 'stuck, out of attempts');
  assert.ok(Array.isArray(report.escalatedFrom.trace), 'the primary half keeps its own step trace, not only a count');
  assert.equal(report.escalatedFrom.trace.length, report.escalatedFrom.steps, 'the trace and the count describe the same steps');
  assert.ok(report.escalatedFrom.trace.some((s) => s.tool === 'probe'), 'the trace is what the primary actually ran, not the take-over\'s steps');
});

test('agent: a run that finishes is not handed over, so the second model costs nothing', async () => {
  let cloudCalls = 0;
  let n = 0;
  const script = ['{"tool":"write_file","args":{"path":"a.txt","content":"x"}}', '{"tool":"run_check","args":{}}', '{"done":true,"summary":"written and checked"}'];
  const local = async () => script[Math.min(n++, script.length - 1)];
  const cloud = async () => { cloudCalls++; return '{"done":true,"summary":"x"}'; };
  const tools = {
    write_file: { run: async () => ({ ok: true, output: 'wrote a.txt' }) },
    run_check: { run: async () => ({ ok: true, output: 'CHECK PASS' }) },
  };
  const report = await runAgent({ model: local, tools, research: async () => [], system: 's', task: 't', escalate: { model: cloud } },
    { maxSteps: 4, maxStuckHandlings: 1, maxDoneRejections: 0, maxMs: 60000, obsChars: 1800 });
  assert.equal(report.escalated, undefined);
  assert.equal(cloudCalls, 0);
});
