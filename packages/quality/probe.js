// Does this change contain a program Forge can actually exercise, and if so, with what?
//
// The gate in the page cannot open a socket, so a behavioural check has to run natively. This module decides WHICH probe
// applies and what to run, and reads the verdict back; it never runs anything itself (the caller runs it through the
// computer helper). Keeping the decision here and pure is what makes "Forge has no probe for this" a stated answer rather
// than a silent pass.
//
// Scope is deliberately narrow: a socket server whose text says SOCKS. Runs 47648982162, 47652633806, 47652639003 and
// 47654663970 all wrote something socket-shaped and got the protocol wrong, and the probe that catches all four is the
// SOCKS5 CONNECT one. Anything else is "untested", which is honest and is not a pass.
import { SOCKS5_PROBE_SOURCE } from './probes/socks5-probe-source.js';

export const PROBE_KINDS = Object.freeze(['socks5']);
export const PROBE_FILE = 'forge-probe-socks5.cjs';
export const DEFAULT_SOCKS_PORT = 1080;

const SOCKET_HINT = /(?:socket\.socket|\.bind\s*\(|\.listen\s*\(|createServer|listen\s*\()/;
const SOCKS_HINT = /socks/i;
const SOURCE = /\.(?:py|js|cjs|mjs)$/i;
const NOT_A_PROGRAM = /(?:^|[\\/])(?:tests?|__tests__|spec)[\\/]|\.(?:test|spec)\./i;
const BIND_PORT = /\.bind\s*\(\s*\(\s*['"][^'"]*['"]\s*,\s*(\d{2,5})\s*\)/;
const LISTEN_PORT = /\.listen\s*\(\s*(\d{2,5})\s*[,)]/;
const HOST_ANY = /\.bind\s*\(\s*\(\s*['"]([^'"]+)['"]\s*,/;

/**
 * @param {Record<string, string>|undefined} files the candidate file map (path -> content)
 * @returns {{probe: string|null, entry: string|null, port: number|null, portSource: 'declared'|'default'|null, reason: string}}
 */
export function pickProbe(files) {
  const entries = Object.entries(files && typeof files === 'object' ? files : {}).filter(([p, c]) => SOURCE.test(String(p)) && !NOT_A_PROGRAM.test(String(p)) && typeof c === 'string');
  const socketed = entries.filter(([, c]) => SOCKET_HINT.test(c));
  if (!entries.length) return { probe: null, entry: null, port: null, portSource: null, reason: 'the change has no program file (.py/.js) to run' };
  if (!socketed.length) return { probe: null, entry: null, port: null, portSource: null, reason: 'nothing in this change opens a socket, and Forge has no behavioural probe for anything else yet' };
  const socks = socketed.filter(([p, c]) => SOCKS_HINT.test(String(p)) || SOCKS_HINT.test(c));
  if (!socks.length) return { probe: null, entry: null, port: null, portSource: null, reason: 'this change opens a socket but nothing in it says which protocol, so Forge has no probe for it' };
  const [entry, content] = socks[0];
  const host = HOST_ANY.exec(content);
  if (host && !/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0|::1|::)$/i.test(host[1])) {
    return { probe: null, entry, port: null, portSource: null, reason: `the program binds ${host[1]}, not a local address, and Forge does not open the network to test a program` };
  }
  const declared = BIND_PORT.exec(content) || LISTEN_PORT.exec(content);
  return { probe: 'socks5', entry, port: declared ? Number(declared[1]) : DEFAULT_SOCKS_PORT, portSource: declared ? 'declared' : 'default', reason: `the program is a socket server and says SOCKS, so Forge can drive a real SOCKS5 CONNECT through it on 127.0.0.1:${declared ? declared[1] : DEFAULT_SOCKS_PORT}` };
}

/**
 * What to write and what to run. The caller writes `files` into a scratch folder, runs `argv` with that folder as the cwd,
 * and removes it afterwards.
 * @param {{entry: string, port: number, timeoutMs?: number}} plan
 * @returns {{files: {path: string, content: string}[], argv: string[]}}
 */
export function probeCommand(plan) {
  const extra = plan.timeoutMs ? ['--timeout-ms', String(plan.timeoutMs)] : [];
  return {
    files: [{ path: PROBE_FILE, content: SOCKS5_PROBE_SOURCE }],
    argv: ['node', PROBE_FILE, '--entry', String(plan.entry), '--port', String(plan.port), ...extra],
  };
}

/**
 * Read the probe's verdict. The probe prints one PROBE_RESULT line and exits 0 (pass), 1 (the program failed) or 2 (the
 * test could not run). A missing verdict is never a pass.
 * @param {unknown} text the probe's merged output
 * @param {number|null} exitCode
 * @returns {{state: 'pass'|'fail'|'error'|'none', reason: string}}
 */
export function parseProbeResult(text, exitCode) {
  const body = String(text == null ? '' : text);
  const pass = /^PROBE_RESULT PASS (.+)$/m.exec(body);
  if (pass) return exitCode === 0 || exitCode === null ? { state: 'pass', reason: pass[1].trim() } : { state: 'none', reason: 'the probe printed PASS but exited ' + exitCode };
  const fail = /^PROBE_RESULT FAIL (.+)$/m.exec(body);
  if (fail) return { state: 'fail', reason: fail[1].trim() };
  const err = /^PROBE_RESULT ERROR (.+)$/m.exec(body);
  if (err) return { state: 'error', reason: err[1].trim() };
  const connects = body.split('\n').filter((l) => /^PROBE_CONNECT_\d/.test(l)).slice(0, 3);
  return { state: 'none', reason: 'the probe printed no verdict' + (connects.length ? ' (it got as far as: ' + connects.join('; ').slice(0, 200) + ')' : '') };
}

/**
 * One call for the caller: what applies, what to run, and what to say if nothing applies.
 * @param {Record<string, string>|undefined} files
 * @returns {{applies: boolean, reason: string, files: {path: string, content: string}[], argv: string[], entry: string|null, port: number|null}}
 */
export function probePlan(files) {
  const pick = pickProbe(files);
  if (!pick.probe || !pick.entry || !pick.port) return { applies: false, reason: pick.reason, files: [], argv: [], entry: pick.entry, port: pick.port };
  const cmd = probeCommand({ entry: pick.entry, port: pick.port });
  // The candidate has to exist on disk for the probe to run it: the page keeps project files in memory, so every file in
  // the change is written next to the probe (a program that imports a sibling needs it there). Paths that could escape the
  // scratch folder are dropped rather than resolved.
  const changed = Object.entries(files && typeof files === 'object' ? files : {})
    .filter(([p, c]) => typeof c === 'string' && !/^[\\/]/.test(String(p)) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(String(p)))
    .map(([p, c]) => ({ path: String(p), content: c }));
  return { applies: true, reason: pick.reason, files: [...cmd.files, ...changed], argv: cmd.argv, entry: pick.entry, port: pick.port };
}
