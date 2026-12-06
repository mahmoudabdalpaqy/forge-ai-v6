// The local profile decides how much the local model may write in one answer, and how much context the daemon loads.
//
// Run 47639634452 measured the cost of the old default: the app sent max_tokens 1024 (the conservative-4k table entry),
// qwen2.5-coder:7b was cut off mid-file at 2539 characters ("# Close" and nothing after it), and the program Forge wrote
// could never run. These tests pin the profile the LOCAL gateway actually sends and prove a whole 60-line file, plus the
// two-line explanation the app asks for, fits inside the output cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createGateway } from '../../packages/model/gateway.js';
import { createNodeHarnessTransport } from '../../packages/model/transport.js';
import { PROFILE_TABLE, LOCAL_PROFILE_ID, resolveProfile, estimateTokens } from '../../packages/model/profiles.js';

const harness = () => createNodeHarnessTransport({ fetchImpl: fetch, env: {} });

// The shape Forge actually writes for this task: the model's own answer from run 47639634452, completed with the server
// bootstrap the answer was cut off before. 60 lines, the size the benchmark asks for.
const FILE_60_LINES = `import socketserver
import socket

def reply(client, code, addr="0.0.0.0", port=0):
    client.sendall(bytes([5, code, 0, 1]) + socket.inet_aton(addr) + port.to_bytes(2, "big"))

def read_exact(client, n):
    buf = b""
    while len(buf) < n:
        chunk = client.recv(n - len(buf))
        if not chunk:
            raise OSError("short read")
        buf += chunk
    return buf

class SOCKS5Handler(socketserver.BaseRequestHandler):
    def handle(self):
        client = self.request
        greeting = client.recv(2)
        if greeting[0] != 5:
            client.close()
            return
        client.sendall(b"\\x05\\x00")
        request = client.recv(4)
        if request[1] != 1:
            client.sendall(b"\\x05\\x07\\x00\\x01")
            client.close()
            return
        if request[3] == 1:
            dest = socket.inet_ntoa(client.recv(4))
        else:
            n = client.recv(1)[0]
            dest = client.recv(n).decode("utf-8")
        port = int.from_bytes(client.recv(2), "big")
        try:
            upstream = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            upstream.connect((dest, port))
        except OSError:
            client.sendall(b"\\x05\\x01\\x00\\x01")
            client.close()
            return
        client.sendall(b"\\x05\\x00\\x00\\x01" + socket.inet_aton(dest) + port.to_bytes(2, "big"))
        while True:
            try:
                data = client.recv(4096)
                if not data:
                    break
                upstream.sendall(data)
                data = upstream.recv(4096)
                if not data:
                    break
                client.sendall(data)
            except OSError:
                break
        client.close()
        upstream.close()

class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

if __name__ == "__main__":
    with Server(("127.0.0.1", 1080), SOCKS5Handler) as server:
        server.serve_forever()`;

const EXPLANATION = 'شغّل الملف بالأمر: python vpn/socks5.py\nثم وجّه المتصفح إلى الوكيل على 127.0.0.1 والمنفذ 1080.';

/** A stub daemon that records the chat body it was sent, so the test measures what the app really asks for. */
async function stub(seen) {
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }));
        return;
      }
      if (req.url === '/api/show') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ capabilities: ['completion'], model_info: { 'qwen2.context_length': 32768 } }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        seen.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: 'qwen2.5-coder:7b', choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 12 } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

test('the local gateway sends the local profile: the output cap and the context the daemon must load', async () => {
  const seen = [];
  const s = await stub(seen);
  try {
    const gw = createGateway({ transport: harness(), endpoints: [{ kind: 'ollama', baseUrl: s.base }], timeoutMs: 8000 });
    const r = await gw.invoke({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.state, 'served', 'the stub answered');
    assert.equal(seen.length, 1, 'one chat request reached the daemon');
    const body = seen[0];
    // Pinned, not read back from the table: a test that compares the body to the same constant it just read passes for any
    // value, which is how a cap of 1024 would slip back in unnoticed.
    assert.equal(body.max_tokens, 3072, 'the output cap is the local profile, not the 1024 that cut the file off');
    assert.ok(PROFILE_TABLE[LOCAL_PROFILE_ID].maxOutput >= 2048, 'the local entry itself carries a cap a file can fit in');
    // The daemon declares its own context_length (32768 for qwen2.5-coder), and a declared window wins over the table by
    // design. What the profile guarantees is that the window is never smaller than the one its budget was computed against.
    assert.ok(body.options.num_ctx >= PROFILE_TABLE[LOCAL_PROFILE_ID].contextWindow,
      `the daemon is told at least the window the profile budgets against (sent ${body.options.num_ctx})`);
  } finally { await s.close(); }
});

test('a 60-line file plus its explanation fits inside the local output cap', () => {
  const profile = resolveProfile({ modelId: 'qwen2.5-coder:7b', profileId: LOCAL_PROFILE_ID });
  const lines = FILE_60_LINES.split('\n').length;
  assert.ok(lines >= 60, `the sample file is 60 lines or more (it is ${lines})`);
  assert.ok(profile.maxOutput.value >= 2048, `the cap is at least 2048 output tokens (it is ${profile.maxOutput.value})`);
  const fileTokens = estimateTokens(FILE_60_LINES);
  const noteTokens = estimateTokens(EXPLANATION);
  assert.ok(fileTokens + noteTokens <= profile.maxOutput.value,
    `the file (${fileTokens}) and the explanation (${noteTokens}) must fit in the output cap (${profile.maxOutput.value})`);
});

test('the local profile leaves a prompt budget, and a caller that names no profile keeps the conservative table', () => {
  const local = resolveProfile({ modelId: 'qwen2.5-coder:7b', profileId: LOCAL_PROFILE_ID });
  assert.ok(local.contextWindow.value - local.maxOutput.value >= 4096, 'the prompt still gets at least 4k tokens');
  const plain = resolveProfile({ modelId: 'gemini-2.5-flash' });
  assert.equal(plain.profileId, 'conservative-4k', 'a caller that names no profile keeps the conservative table');
});
