import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const R = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const T = R + '/packages/model/online-transport.js';
const A = R + '/packages/model/online-adapters.js';
const N = R + '/packages/model/notice.js';
const orig = { [T]: fs.readFileSync(T, 'utf8'), [A]: fs.readFileSync(A, 'utf8'), [N]: fs.readFileSync(N, 'utf8') };
const restore = () => { for (const k of Object.keys(orig)) { try { fs.writeFileSync(k, orig[k]); } catch {} } };
process.on('exit', restore);
// A killed table must not leave the tree mutated: the same restore runs on the signals a timeout or a closed terminal sends.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { restore(); } catch {} process.exit(130); });
const TESTS = ['tests/model/online-path.test.js', 'tests/model/fallback.test.js', 'tests/model/explain.test.js', 'tests/model/contract.test.js'];
const M = [
  ['transport: the host set is widened', T, "export const ONLINE_PROVIDER_HOSTS = Object.freeze(['generativelanguage.googleapis.com']);", "export const ONLINE_PROVIDER_HOSTS = Object.freeze(['generativelanguage.googleapis.com', 'example.com']);"],
  ['transport: a suffix match passes the host rule', T, "  if (!hosts.includes(host)) {", "  if (!hosts.some((h) => host.endsWith(h))) {"],
  ['transport: the https rule is dropped', T, "  if (url.protocol !== 'https:') return { ok: false, code: 'E_BAD_URL', reason: `scheme ${url.protocol} is not https; the online path is https only` };", ""],
  ['transport: userinfo is allowed', T, "  if (url.username || url.password) return { ok: false, code: 'E_BAD_URL', reason: 'userinfo is not allowed in an online endpoint' };", ""],
  ['transport: any port is allowed', T, "  if (url.port !== '' && url.port !== '443') return { ok: false, code: 'E_BAD_URL', reason: `port ${url.port} is not the https port` };", ""],
  ['transport: a redirect is treated as an answer', T, "      if (status >= 300 && status < 400) {", "      if (false) {"],
  ['transport: the deny-all allows', T, "      return { ok: false, code: 'E_EGRESS_DENIED', reason: 'the online deny-all transport refuses every request', url };", "      return { ok: true, status: 200, body: '{}', url };"],
  ['adapter: the key rides the URL instead of the header', A, "        url: `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`,\n        method: 'POST',\n        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },", "        url: `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,\n        method: 'POST',\n        headers: { 'content-type': 'application/json' },"],
  ['adapter: no key still sends a request', A, "      if (!apiKey) {", "      if (false) {"],
  ['adapter: a 429 is a refusal rather than unavailable', A, "        if (status === 429) {\n          return unavailable('E_ONLINE_UNAVAILABLE',", "        if (status === 429) {\n          return refused('E_ONLINE_UNAVAILABLE',"],
  ['adapter: a nameless answer is served under the requested id', A, "      if (typeof parsed.modelVersion !== 'string' || parsed.modelVersion.trim() === '') {\n        return unverified('E_NO_MODEL_ID', 'the online provider answered without naming a model, so the runtime cannot tell which model answered', { provider: 'gemini' });\n      }", ""],
  ['adapter: an empty answer is served', A, "      if (content.trim() === '') {", "      if (false) {"],
  ['notice: the sent line drops file contents and paths', N, "export const NOTICE_SENT = 'What is sent: the whole conversation so far - including the contents and paths of any files this task has read - and this request.';", "export const NOTICE_SENT = 'What is sent: this request.';"],
  ['notice: the badge drops the model', N, "  return model ? `answered online - ${provider}/${model}` : `answered online - ${provider}`;", "  return `answered online - ${provider}`;"],
];
const out = [];
for (const [name, file, find, replace] of M) {
  if (!orig[file].includes(find)) { out.push([name, 'STALE']); continue; }
  fs.writeFileSync(file, orig[file].replace(find, replace));
  let st = 'SURVIVED';
  try { execFileSync(process.execPath, ['--test', ...TESTS], { cwd: R, stdio: 'pipe', timeout: 40000 }); } catch { st = 'killed'; }
  restore();
  out.push([name, st]);
}
restore();
const k = out.filter((o) => o[1] === 'killed').length;
console.log(`mutations: ${out.length} run, ${k} killed, ${out.length - k} survived`);
for (const [n, s] of out) if (s !== 'killed') console.log(`  ${s}: ${n}`);
