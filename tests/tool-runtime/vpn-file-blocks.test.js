// The parser that turns a model's answer into files, tested against the shapes a real answer actually takes.
// The point of the safe-path cases: the text being parsed is model output, so it must not be able to choose
// where a write lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFiles, safeRelPath, answerBubbles, answerFromBodies } from '../../scripts/vpn-file-blocks.mjs';

test('a fence whose info line is "language path" gives that path', () => {
  const files = parseFiles(['Here you go.', '```python vpn/socks5.py', 'print(1)', '```', 'Done.'].join('\n'));
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'vpn/socks5.py');
  assert.equal(files[0].content, 'print(1)');
});

// Run 47644061054: the model wrote the app's own file-block form, a fence whose info line is "file:vpn/socks5.py", and the
// parser's pattern rejected it because of the colon. The file was in the answer and the probe threw it away.
test('the app file-block form "file:path" is a file', () => {
  const files = parseFiles(['```file:vpn/socks5.py', 'print(1)', '```'].join('\n'));
  assert.deepEqual(files.map((f) => f.path), ['vpn/socks5.py']);
  assert.equal(files[0].content, 'print(1)');
  assert.equal(files[0].closed, true);
  const upper = parseFiles(['```FILE: vpn/socks5.py', 'print(2)', '```'].join('\n'));
  assert.deepEqual(upper.map((f) => f.path), ['vpn/socks5.py'], 'the prefix is matched without case');
  assert.equal(parseFiles(['```file:', 'print(3)', '```'].join('\n')).length, 0, 'a prefix with no path is not a file');
});

test('a fence whose info line is only a path works too', () => {
  const files = parseFiles(['```vpn/socks5.py', 'x = 1', '```'].join('\n'));
  assert.deepEqual(files.map((f) => f.path), ['vpn/socks5.py']);
  assert.equal(files[0].content, 'x = 1');
});

test('a heading directly above a bare fence names the file', () => {
  const files = parseFiles(['### vpn/socks5.py', '```', 'y = 2', '```'].join('\n'));
  assert.deepEqual(files.map((f) => f.path), ['vpn/socks5.py']);
  assert.equal(files[0].content, 'y = 2');
});

// Run 47930709023 (vpn-benchmark-linux #4, qwen2.5-coder:3b): the model named the file on the line ABOVE the fence and
// then opened a plain ```python fence. The head of that answer, verbatim: "file:vpn/socks5.py\n```python\nimport socket".
// The parser only looked for the path in the fence's own info line or in a markdown heading, so it reported files=0 on an
// answer that had a complete file in it. The path line is unambiguous, so it counts, and only a real path does.
test('a path line directly above a language fence names the file', () => {
  const head = ['file:vpn/socks5.py', '```python', 'import socket', 'print(1)', '```'].join('\n');
  assert.deepEqual(parseFiles(head).map((f) => f.path), ['vpn/socks5.py']);
  assert.equal(parseFiles(head)[0].content, 'import socket\nprint(1)');
  const bare = ['vpn/socks5.py', '```python', 'x = 1', '```'].join('\n');
  assert.deepEqual(parseFiles(bare).map((f) => f.path), ['vpn/socks5.py']);
  assert.equal(parseFiles(['Here is the program:', '```python', 'y = 2', '```'].join('\n')).length, 0);
  assert.equal(parseFiles(['I wrote it for you', '```python', 'z = 3', '```'].join('\n')).length, 0);
});

// Run 47941066002 (vpn-benchmark-linux #5, qwen2.5-coder:1.5b): the model put the path in a heading above a LANGUAGE
// fence, "### الملف: vpn/socks5.py" then "```python", and the parser only used a heading when the fence had no language.
// The same answer also had a "### Install required packages" heading above a bare fence, which the parser DID turn into a
// file called "Install required packages" - a name with no extension, which is not a file anyone can run. Both are wrong:
// a path-like token in the heading counts, and a heading that is not a path does not.
test('a heading above a language fence names the file, and a heading that is not a path is not a file', () => {
  const arabicHeading = ['### الملف: vpn/socks5.py', '', '```python', 'import socket', '```'].join('\n');
  assert.deepEqual(parseFiles(arabicHeading).map((f) => f.path), ['vpn/socks5.py']);
  assert.equal(parseFiles(arabicHeading)[0].content, 'import socket');
  const notAPath = ['### Install required packages', '```', 'pip install requests', '```'].join('\n');
  assert.equal(parseFiles(notAPath).length, 0, 'a heading without a path is not a file');
  const anAddress = ['It listens on 127.0.0.1:1080', '```python', 'x = 1', '```'].join('\n');
  assert.equal(parseFiles(anAddress).length, 0, 'an address above a fence is not a filename');
});

test('several files come back in order, and a repeated path is kept once', () => {
  const text = ['```python a/one.py', '1', '```', 'text', '```python b/two.py', '2', '```', '```python a/one.py', 'dup', '```'].join('\n');
  const files = parseFiles(text);
  assert.deepEqual(files.map((f) => f.path), ['a/one.py', 'b/two.py']);
  assert.equal(files[0].content, '1');
});

test('a fence with no path at all is not a file', () => {
  assert.equal(parseFiles(['```python', 'print(2)', '```'].join('\n')).length, 0);
  assert.equal(parseFiles(['```', 'print(2)', '```'].join('\n')).length, 0);
});

test('model output cannot choose a path outside the output folder', () => {
  for (const bad of ['../evil.py', '/etc/passwd', 'C:/Windows/x.py', 'a/../../b.py', './']) {
    assert.equal(safeRelPath(bad), null, bad);
  }
  assert.equal(safeRelPath('.\\vpn\\socks5.py'), 'vpn/socks5.py');
  const files = parseFiles(['```python ../../evil.py', 'boom', '```'].join('\n'));
  assert.equal(files.length, 0);
});

// Run 47639634452: the answer was cut off by the app's output cap, so the fence never closed and the file was a fragment.
// The parser still returns it (a fragment that runs is a result), but it says so, so the log names the cut instead of
// leaving a checker failure to explain it.
test('a file block that never closes is marked as cut off, a closed one is not', () => {
  const cut = parseFiles(['```python vpn/socks5.py', 'print(3)'].join('\n'));
  assert.equal(cut.length, 1);
  assert.equal(cut[0].closed, false, 'the block was never closed, so the answer was cut');
  const whole = parseFiles(['```python vpn/socks5.py', 'print(3)', '```'].join('\n'));
  assert.equal(whole[0].closed, true, 'a closed block is whole');
  const headed = parseFiles(['### vpn/socks5.py', '```', 'y = 2', '```'].join('\n'));
  assert.equal(headed[0].closed, true);
});

test('an unclosed fence still yields its body rather than losing the file', () => {
  const files = parseFiles(['```python vpn/socks5.py', 'print(3)'].join('\n'));
  assert.equal(files.length, 1);
  assert.equal(files[0].content, 'print(3)');
});

// The chat log holds the app's own status lines in the same list as the model's words, and the last one is not the answer.
// Run 47635785594 measured the review line as the reply (127 characters) and then reported files=0, while its own
// screenshot showed the SOCKS5 code, the Arabic run instructions and "Files changed: 1 new (vpn/socks5.py)".
test('the app own status lines are dropped and the model words are kept, in order', () => {
  const bubbles = [
    '```python vpn/socks5.py\nprint(1)\n```',
    'شغّل الملف بالأمر: python vpn/socks5.py',
    '\u{1F9EA} Gate passed: the file ran on a temporary copy and reported no error. That is not a check that it does what you asked.',
    '\u{1F9EA} Gate: syntax checked only. Nothing in this change could be run on a temporary copy, so nothing here says it works.',
    'ℹ️ Review by Ollama · qwen2.5-coder:7b: read the files and asked for no changes. That is the reviewer model\'s opinion, not a test - nothing here checked that the program does what you asked. Run it and see for yourself.',
    'Files changed: 1 new (vpn/socks5.py)',
    'Undo this change',
  ];
  const kept = answerBubbles(bubbles);
  assert.equal(kept.length, 2, 'only the two bubbles the model wrote survive');
  assert.match(kept[0], /socks5/);
  const files = parseFiles(kept.join('\n\n'));
  assert.deepEqual(files.map((f) => f.path), ['vpn/socks5.py'], 'a file block in an earlier bubble still counts');
});

// Run 47642591008: the app renders a file block as a card ("vpn/socks5.py Copy Save Run" then the code), so the page text
// has no fence left and the probe found files=0 on a complete answer. The model's own streamed text still has the fence, so
// the answer is read from the response bodies. These are the three shapes a daemon sends.
test('the answer is rebuilt from a streamed response body, in all three shapes', () => {
  const openai = [
    'data: {"choices":[{"delta":{"content":"```python vpn/socks5.py\\n"}}]}',
    'data: {"choices":[{"delta":{"content":"print(1)\\n"}}]}',
    'data: {"choices":[{"delta":{"content":"```"}}]}',
    'data: [DONE]',
  ].join('\n');
  assert.equal(answerFromBodies([openai]), '```python vpn/socks5.py\nprint(1)\n```');
  assert.deepEqual(parseFiles(answerFromBodies([openai])).map((f) => f.path), ['vpn/socks5.py'], 'and the fence survives, so the file is found');

  const oneShot = JSON.stringify({ choices: [{ message: { content: 'hello' } }] });
  assert.equal(answerFromBodies([oneShot]), 'hello');

  const ollama = '{"message":{"content":"x = 1"},"done":true}';
  assert.equal(answerFromBodies([ollama]), 'x = 1');

  assert.equal(answerFromBodies([]), '');
  assert.equal(answerFromBodies(['not json', '', 'data: [DONE]']), '', 'a body with no content yields no answer');
});

test('an answer with no status lines is returned as it is, and empty input gives an empty list', () => {
  assert.deepEqual(answerBubbles(['a', 'b']), ['a', 'b']);
  assert.deepEqual(answerBubbles([]), []);
  assert.deepEqual(answerBubbles(['  ', '']), [], 'blank bubbles are not an answer');
  assert.deepEqual(answerBubbles(null), []);
});
