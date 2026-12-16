# DH row, 2026-12-16: a real key exchange, and what it still does not mean

**Three words, kept apart on purpose, because they are easy to blur:**

- **Encrypted**: the bytes on the wire are not the plaintext, and the session key is agreed per run rather than written in any file. That is what this row measured.
- **Secure**: nothing here claims it. The cipher is a HMAC-SHA256 keystream because the Python standard library has no AES, there is no endpoint authentication, and no one has looked for weaknesses in this construction.
- **Network interface**: this is not one. It is a userspace proxy on 127.0.0.1. A TUN device needs CAP_NET_ADMIN and this sandbox has none.

## Why there is no TUN in this row

Checked three ways, not assumed:

| Check | Result |
|---|---|
| `id` in the sandbox | `uid=1000(sandbox)`, and `CapEff: 0000000000000000` in `/proc/self/status`: no capabilities at all |
| `/dev/net/tun` | exists, but `crw------- root root`, so opening it is `EACCES` |
| `unshare -Urn` (unprivileged user and network namespace) | works, and inside it we are uid 0 with full caps, but the device is still refused (its owner is unmapped) and `mknod` of a character device is refused by the kernel; `ip tuntap add` fails with `open: Permission denied` |

So an IP-level interface cannot be created here by any route available to this agent, and no row run here can honestly claim one. What this row measures instead is the property that survives without TUN: a key that exists only at run time, agreed between the two ends, with nothing readable on the wire.

## The protocol: forge-wire-v2

Given to the model in full in the task text, and implemented identically by the check:

```
after the SOCKS5 CONNECT reply:
  client -> server   256 bytes, the client's DH public value, big-endian
  server -> client   256 bytes, the server's DH public value, big-endian
  both:              K = g^(ab) mod p over the RFC 3526 2048-bit MODP group, g = 2
  both:              key = SHA256(K padded to 256 bytes, big-endian || "forge-wire-v2")
  both:              stream byte i = plaintext byte i XOR keystream byte i, keystream =
                     HMAC-SHA256(key, "forge-wire-stream" || big-endian 32-bit block number), repeated
```

The group is RFC 3526 section 3, taken from the RFC's own hexadecimal value rather than from memory, and checked when it was taken: 2048 bits, prime, `(p-1)/2` prime, and `2^((p-1)/2) mod p = 1`, so `g = 2` generates the subgroup of order `(p-1)/2`. It lives in `scripts/agent/dh-group14.mjs`. No secret lives there: a group is public by definition, and both private exponents are generated per run.

## What ran

| | |
|---|---|
| Command | `node scripts/agent/row.mjs --out /tmp/wire-row-2 --seed 30471 --cloud on --tools local --check wire2 --max-steps 14` |
| Check | `scripts/vpn-wire2.mjs`, unchanged during the row and run by the row, never by the model |
| Provider | `groq` / `openai/gpt-oss-120b`, no provider switch, 4 calls |
| Wall | 27,676 ms |
| Verdict | `WIRE_RESULT PASS encrypted traffic crossed the tunnel and neither the request nor the response was readable on the wire` |

### The program

| File | Bytes | Lines | sha256 | Source | Step |
|---|---|---|---|---|---|
| `vpn/socks5.py` | 8,142 | 190 | `c845402175b69f011eabbb1dd3372927159ae289afbc865d2146e043b91d92a6` | the model, `write_file` | step 1, 7,534 ms |

`program_source` is `model`, there is no `vendor/` folder, and the source contains no fixed key: the string `forge-wire-check-psk` from the earlier demonstration protocol appears zero times. What it does contain is the exchange itself: `os.urandom(48)` for the private exponent, `pow(G, a, P)`, `pow(B, a, P)`, and `sha256(K + b"forge-wire-v2")` for the key.

| n | tool | ok | ms |
|---|---|---|---|
| 1 | `write_file` | yes | 7,534 |
| 2 | `run_check` | yes | 10,797 |
| 3 | `done` | yes | 435 |

## What the check measured, re-run by hand on the same bytes

```
WIRE_CHECK files=2 toolrow.json,vpn/socks5.py
WIRE_ENTRY vpn/socks5.py
WIRE_ORIGIN 127.0.0.1:35199
WIRE_SERVER_UP true
WIRE_PLAINTEXT_PASSES false body_in_capture=false request_in_capture=true captured_bytes=347
WIRE_ENCRYPTED_PASSES true dh_public_bytes=512 captured_bytes=748 request_visible=false body_visible=false
WIRE_KEY_ON_WIRE false private_exponent_on_wire=false client_public_on_wire=true server_public_on_wire=true
WIRE_KEY_FINGERPRINT sha256=92fdc822f0384375
WIRE_LIMIT userspace SOCKS5 tunnel over TCP only; no TUN device, no admin, no kernel VPN
WIRE_RESULT PASS encrypted traffic crossed the tunnel and neither the request nor the response was readable on the wire
```

- 512 bytes of public value crossed the wire, 256 in each direction, and both appear in the capture. That is expected: public values are public.
- Neither the session key nor either private exponent appears anywhere in the 748 captured bytes. `WIRE_KEY_FINGERPRINT` is the check's own record of which key it derived, so the claim can be tied to a specific session.
- The request and the response never appear in the capture.
- The plaintext probe got nothing back: the server is waiting for a public value, not forwarding bytes.

A listener who recorded those 748 bytes has the two public values and the ciphertext. Recovering the key from them means solving the discrete logarithm in the RFC 3526 2048-bit group. This row does not attempt that attack; it records that nothing else was on the wire to take.

## The check was proven able to fail, twice

- With the plaintext rejection disabled in the real `scripts/vpn-wire2.mjs`, the plaintext control passes and its test fails.
- With the key-on-wire rejection disabled, a deliberately leaky fixture (the DH control with one line added that puts the session key on the wire after the response) passes, and its test fails. Both are restored and green in `tests/agent/wire-dh.test.js`.

## The difference from the demonstration row

| | `forge-wire-v1` row, earlier today | `forge-wire-v2`, this row |
|---|---|---|
| Key | a pre-shared key published in the check's source | agreed per run by Diffie-Hellman; in no file, and not on the wire |
| Anyone reading the repo could decrypt? | yes | no: they would need a private exponent that was never written |
| Cipher | HMAC-SHA256 keystream | the same keystream, over a key that is now secret |
| Claim it supports | encryption happens on the wire | encryption with a key exchange, still not a secure protocol and still not an interface |

## What this establishes

Forge wrote, from a written protocol, a program that performs a Diffie-Hellman exchange over a 2048-bit group and encrypts the stream with the resulting key, and a check that reads the wire confirms the key never crossed it.

## What it does not establish

- That the construction is secure. No AES, no authentication of the endpoints, no review.
- That Forge can design a protocol: it implemented one it was given.
- Anything about a TUN device, a kernel VPN or an administrator: see the table at the top.
- Burhan equivalence. Nothing here measures that.

## Reproduction

```
cd /tmp/f9
node --test tests/agent/wire-dh.test.js
node scripts/vpn-wire2.mjs /tmp/wire-row-2        # the hand re-run above
sha256sum /tmp/wire-row-2/vpn/socks5.py           # c8454021..., program_source "model", no vendor folder
jq '{check, provider, provider_model, provider_switches, steps}' /tmp/wire-row-2/toolrow.json
```
