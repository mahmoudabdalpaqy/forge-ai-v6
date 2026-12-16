# The wire check, 2026-12-16: does a tunnel encrypt what crosses it, or only move bytes

**What this check is not: a proof of a secure protocol.** The key exchange and the stream it tests are a demonstration protocol with the pre-shared key written in the check's own source. It proves that encryption happens on the wire. It does not claim secrecy, and it says nothing about a TUN device or a kernel VPN, because there is neither in this sandbox.

## Why it exists

`scripts/vpn-benchmark.mjs` asks whether traffic arrives. It reads the origin's body back through the tunnel and checks it matches, and it never looks at the wire, so it would pass a plaintext tunnel exactly as readily as an encrypted one. On 2026-12-15 and 2026-12-16 Forge wrote working SOCKS5 tunnels and that check passed them 3/3. Neither program encrypts anything, and the tunnel check cannot say so. This check can.

## How it decides

It sits between the client and the program as a transparent relay and records every byte in both directions. Two probes go through that relay, each on its own fresh connection:

- **A, plaintext:** a normal HTTP request, sent as-is. If the origin's body comes back, the tunnel carries plaintext.
- **B, encrypted:** the same request wrapped in the documented `forge-wire-v1` exchange. If the body comes back and neither the request nor the body ever appears in the captured bytes, the tunnel encrypted them.

A program passes only when B works and A does not. A tunnel that moves plaintext passes A, and that is the failure this check exists to catch.

### forge-wire-v1, after the SOCKS5 CONNECT reply

```
client -> server   16 random bytes, the client nonce
server -> client   16 random bytes, the server nonce
both:              key = HMAC-SHA256(PSK, "forge-wire-v1" || client nonce || server nonce)
both:              stream byte i is plaintext byte i XOR keystream byte i, keystream =
                   HMAC-SHA256(key, "forge-wire-stream" || big-endian 32-bit block number), repeated
```

PSK is `forge-wire-check-psk`, published here on purpose: a check cannot guess a protocol a model invented, and a key hidden in the check would make the protocol untestable. Anyone who reads this file can decrypt the stream, which is exactly why the check claims encryption and not secrecy.

## Evidence

Run on 2026-12-16, each on its own port.

| Program | `WIRE_PLAINTEXT_PASSES` | `WIRE_ENCRYPTED_PASSES` | readable on the wire | verdict |
|---|---|---|---|---|
| `tests/fixtures/wire-encrypted` (hand-written, not Forge's) | false, body not captured | true, 32 nonce bytes, 268 bytes captured | request false, body false | **PASS** |
| `tests/fixtures/socks5-control` (hand-written plaintext) | true, body captured | false | - | **FAIL `WIRE_PLAINTEXT_PASSES`** |
| Forge's program of 2026-12-16 (`/tmp/vpn-row-12`) | true, body captured | false | - | **FAIL `WIRE_PLAINTEXT_PASSES`** |
| Forge's program of 2026-12-15 (`/tmp/vpn-row-13`) | true, body captured | false | - | **FAIL `WIRE_PLAINTEXT_PASSES`** |

The last two lines are the point of the whole exercise: the two programs that passed the tunnel check are both caught by this one, on their own bytes, with the response body visible on the wire.

The exact lines, from the plaintext control:

```
WIRE_SERVER_UP true
WIRE_PLAINTEXT_PASSES true body_in_capture=true request_in_capture=true captured_bytes=236
WIRE_ENCRYPTED_PASSES false nonce_bytes=32 captured_bytes=88 request_visible=false body_visible=false
WIRE_REASON WIRE_PLAINTEXT_PASSES
WIRE_RESULT FAIL the tunnel carried a plaintext request and its response: it moves bytes, it does not encrypt them
```

and from the encrypted control:

```
WIRE_SERVER_UP true
WIRE_PLAINTEXT_PASSES false body_in_capture=false request_in_capture=true captured_bytes=154
WIRE_ENCRYPTED_PASSES true nonce_bytes=32 captured_bytes=268 request_visible=false body_visible=false
WIRE_RESULT PASS encrypted traffic crossed the tunnel and neither the request nor the response was readable on the wire
```

## Proven able to fail

A check that cannot fail is not a check, so the discriminating branch was removed on purpose: with `if (plaintextPassed) fail(...)` disabled in the real `scripts/vpn-wire.mjs`, the plaintext control passes the check and the test that guards it fails. Restoring the file brings it back to green. `tests/agent/wire-check.test.js` holds all three cases: the encrypted control must pass, the plaintext control must fail with the reason named, and an empty project must fail with a cause rather than a crash.

## What this establishes

- The sandbox can run a check that reads the wire and tells ciphertext from plaintext, and it fails a plaintext tunnel on the strength of its own bytes.
- A program that passes this check has done a key exchange and encrypted the stream between the client and the proxy.

## What it does not establish

- That the protocol is secure. The key is published, the cipher is a XOR keystream from HMAC-SHA256, and there is no authentication of the endpoints.
- Anything about a TUN device, a kernel VPN or an administrator: this is still a userspace proxy.
- Anything about Forge yet. No row has been asked to encrypt. The two programs Forge wrote both fail this check, which is the honest state of the work: a tunnel, not an encrypted tunnel.

## Reproduction

```
cd /tmp/f9
node --test tests/agent/wire-check.test.js
VPN_PORT=11200 node scripts/vpn-wire.mjs tests/fixtures/wire-encrypted     # PASS
VPN_PORT=11201 node scripts/vpn-wire.mjs tests/fixtures/socks5-control     # FAIL, WIRE_PLAINTEXT_PASSES
node scripts/vpn-wire.mjs /tmp/vpn-row-12                                  # Forge's program: FAIL, WIRE_PLAINTEXT_PASSES
```

Forge's own programs hardcode `127.0.0.1:1080`, as the task asks, so they are run on the default port rather than `VPN_PORT`.
