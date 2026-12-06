// What the app is allowed to say after the second-opinion reviewer read the files and asked for no changes.
//
// Run 47648982162 is why this exists. The reviewer model answered "NO ISSUES FOUND" for a program that never implemented the
// task - an echo server with no SOCKS5 handshake and no destination socket - and that crashed on its first connection
// because `threading` was never imported. The app then told the user "✓ Specialist review (Ollama · qwen2.5-coder:7b)
// found no issues." A sentence like that reads as a verdict the system had verified. Nothing had: the reviewer is a
// language model reading text, and no check ran the program against what was asked of it. The line now says only what is
// true - the reviewer read the files and asked for no changes - and says plainly that this is not a test.

/**
 * @param {unknown} who the reviewer's label, e.g. "Ollama · qwen2.5-coder:7b"
 * @returns {string} the sentence the app may show, true in every state that produces it
 */
export function reviewNoChangeLine(who) {
  const name = typeof who === 'string' && who.trim() ? who.trim() : 'the reviewer model';
  return 'ℹ️ Review by ' + name + ": read the files and asked for no changes. That is the reviewer model's opinion, not a "
    + 'test - nothing here checked that the program does what you asked. Run it and see for yourself.';
}
