// Turns what the check saw into what the candidate program DID, in the program's own terms.
//
// The check used to report the client's symptom ("read ECONNRESET", "the proxy closed during greeting"). That is true and
// useless to a repairer: it says nothing about which line of the program caused it. This reads the same evidence the check
// already has (the per-connection errors and the program's own stderr) and says what the program did. It adds no new
// requirement and judges nothing: pass and fail are still decided by the tunnel check alone.

const GREETING = 'the check sends 05 01 00 (SOCKS version 5, one method, no authentication)';
const CONNECT = 'the check then sends CONNECT with address type 0x01 (an IPv4 address) and a port';

// One sentence for one connection error, about the program and not about the socket.
export function behaviour(error) {
  const e = String(error || '');
  let m = e.match(/refused the no-auth method: ([0-9a-f]{4})/i);
  if (m) {
    const hex = m[1].toLowerCase();
    return 'your program answered the SOCKS5 greeting with 0x' + hex.slice(0, 2) + ' 0x' + hex.slice(2)
      + ', not 0x05 0x00; ' + GREETING;
  }
  if (/closed during greeting/.test(e)) return 'your program closed the connection without sending any reply to the greeting; ' + GREETING;
  if (/closed during reply/.test(e)) return 'your program answered the greeting and then closed the connection before sending the CONNECT reply; ' + CONNECT;
  m = e.match(/CONNECT was refused, reply code (\d+)/);
  if (m) return 'your program answered CONNECT with reply code ' + m[1] + ' (0 means success); ' + CONNECT;
  m = e.match(/unknown address type in the reply: (\d+)/);
  if (m) return 'your program\'s CONNECT reply carried address type ' + m[1] + ', which is not 1, 3 or 4';
  m = e.match(/timeout in stage (\w+)/);
  if (m) return 'your program stopped answering during the ' + m[1] + ' step and the check gave up after 15 seconds';
  if (/ECONNRESET/.test(e)) return 'your program reset the connection instead of closing it cleanly';
  if (/EPIPE/.test(e)) return 'your program closed its end while the check was still writing';
  return 'the connection failed with: ' + e.slice(0, 120);
}

// The last Python traceback the program printed: its final exception line, and where it was raised.
export function lastTraceback(serverOut) {
  const lines = String(serverOut || '').split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (/^Traceback \(most recent call last\):/.test(lines[i])) start = i;
  if (start < 0) return null;
  let frame = null;
  let src = '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    const f = l.match(/^\s+File "(.*?)", line (\d+), in (.+)$/);
    if (f) { frame = { file: f[1].split(/[\\/]/).pop(), line: f[2], fn: f[3] }; src = ''; continue; }
    if (/^\s/.test(l)) { if (frame && !src && l.trim() && !/^\s*[~^]+\s*$/.test(l)) src = l.trim(); continue; }
    if (l.trim()) { end = i; break; }
  }
  const exception = (lines[end] || '').trim();
  if (!exception) return null;
  return { exception: exception.slice(0, 160), where: frame ? frame.file + ':' + frame.line + ' in ' + frame.fn : '', source: src.slice(0, 160) };
}

// The one line the check prints after its per-connection results.
export function explainFailure({ errors = [], serverOut = '', exited = null } = {}) {
  const parts = [];
  const seen = new Map();
  for (const e of errors) {
    const b = behaviour(e);
    seen.set(b, (seen.get(b) || 0) + 1);
  }
  for (const [b, n] of seen) parts.push((errors.length > 1 ? n + ' of ' + errors.length + ' connections: ' : '') + b);
  const tb = lastTraceback(serverOut);
  if (tb) parts.push('the program raised ' + tb.exception + (tb.where ? ' at ' + tb.where : '') + (tb.source ? ' (' + tb.source + ')' : ''));
  else if (exited !== null && exited !== 0 && !errors.length) parts.push('the program exited with code ' + exited + ' before it listened');
  if (!parts.length) return '';
  return 'VPN_CAUSE ' + parts.join(' | ');
}
