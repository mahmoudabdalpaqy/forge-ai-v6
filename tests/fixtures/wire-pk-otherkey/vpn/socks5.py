#!/usr/bin/env python3
"""Hand-written negative control for the public-key wire check. NOT written by Forge.

Identical to the positive control except that it trusts a different public key and ignores VPN_TRUSTED_KEY_FILE.
It stands for a server that is not the one the client means to talk to: it holds a real key of its own, so it can
complete everything except convincing a client that expects another key.

It exists so the public-key wire check can be proven able to reject the wrong key.
"""
import base64
import hashlib
import hmac
import os
import socket
import struct
import threading

P_HEX = (
    "FFFFFFFF FFFFFFFF C90FDAA2 2168C234 C4C6628B 80DC1CD1 29024E08 8A67CC74"
    "020BBEA6 3B139B22 514A0879 8E3404DD EF9519B3 CD3A431B 302B0A6D F25F1437"
    "4FE1356D 6D51C245 E485B576 625E7EC6 F44C42E9 A637ED6B 0BFF5CB6 F406B7ED"
    "EE386BFB 5A899FA5 AE9F2411 7C4B1FE6 49286651 ECE45B3D C2007CB8 A163BF05"
    "98DA4836 1C55D39A 69163FA8 FD24CF5F 83655D23 DCA3AD96 1C62F356 208552BB"
    "9ED52907 7096966D 670C354E 4ABC9804 F1746C08 CA18217C 32905E46 2E36CE3B"
    "E39E772C 180E8603 9B2783A2 EC07A28F B5C55DF0 6F4C52C9 DE2BCBF6 95581718"
    "3995497C EA956AE5 15D22618 98FA0510 15728E5A 8AACAA68 FFFFFFFF FFFFFFFF"
)
P = int(P_HEX.replace(" ", ""), 16)
G = 2
DH_BYTES = 256



def _der(buf, i):
    tag = buf[i]
    i += 1
    length = buf[i]
    i += 1
    if length & 0x80:
        nb = length & 0x7F
        length = int.from_bytes(buf[i:i + nb], "big")
        i += nb
    return tag, buf[i:i + length], i + length


def read_public_key(text):
    """(n, e) from a PEM SubjectPublicKeyInfo, with a DER walk small enough to read."""
    body = "".join(line for line in text.splitlines() if not line.startswith("-----"))
    der = base64.b64decode(body)
    _, top, _ = _der(der, 0)
    _, _alg, j = _der(top, 0)
    _, bits, _ = _der(top, j)
    _, seq, _ = _der(bits, 1)
    _, n, k = _der(seq, 0)
    _, e, _ = _der(seq, k)
    return int.from_bytes(n, "big"), int.from_bytes(e, "big")


def verify_signature(pub, message, signature):
    """RSASSA-PKCS1-v1_5 with SHA-256, the one signature form a standard-library program can check with a public key."""
    n, e = pub
    k = (n.bit_length() + 7) // 8
    if len(signature) != k:
        return False
    em = pow(int.from_bytes(signature, "big"), e, n).to_bytes(k, "big")
    digest = hashlib.sha256(message).digest()
    info = bytes.fromhex("3031300d060960864801650304020105000420") + digest
    want = b"\x00\x01" + b"\xff" * (k - 3 - len(info)) + b"\x00" + info
    return hmac.compare_digest(em, want)


def pad(n):
    return n.to_bytes(DH_BYTES, "big")


def keystream(key, n):
    return hashlib.shake_256(key + b"forge-wire-stream-v4").digest(n)


class Crypt:
    def __init__(self, key):
        self.key = key
        self.read_off = 0
        self.write_off = 0

    def decrypt(self, data):
        ks = keystream(self.key, self.read_off + len(data))[self.read_off:]
        self.read_off += len(data)
        return bytes(a ^ b for a, b in zip(data, ks))

    def encrypt(self, data):
        ks = keystream(self.key, self.write_off + len(data))[self.write_off:]
        self.write_off += len(data)
        return bytes(a ^ b for a, b in zip(data, ks))


def recv_exact(sock, n):
    data = b""
    while len(data) < n:
        chunk = sock.recv(n - len(data))
        if not chunk:
            raise EOFError("closed")
        data += chunk
    return data


def pump_out(src, dst, crypt):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(crypt.encrypt(data))
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def pump_in(src, dst, crypt):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(crypt.decrypt(data))
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(conn):
    try:
        ver, n = conn.recv(2)
        methods = conn.recv(n)
        if ver != 5 or 0x00 not in methods:
            conn.close()
            return
        conn.sendall(b"\x05\x00")
        head = recv_exact(conn, 4)
        if head[1] != 1:
            conn.sendall(b"\x05\x07\x00\x01" + b"\x00" * 6)
            conn.close()
            return
        atyp = head[3]
        if atyp == 1:
            addr = socket.inet_ntoa(recv_exact(conn, 4))
        elif atyp == 3:
            ln = recv_exact(conn, 1)[0]
            addr = recv_exact(conn, ln).decode()
        else:
            addr = socket.inet_ntop(socket.AF_INET6, recv_exact(conn, 16))
        port = struct.unpack("!H", recv_exact(conn, 2))[0]
        remote = socket.create_connection((addr, port), timeout=15)
        conn.sendall(b"\x05\x00\x00\x01" + socket.inet_aton("0.0.0.0") + (0).to_bytes(2, "big"))

        # forge-wire-v4: Diffie-Hellman, then the client's signature checked against the trusted public key, then the stream.
        private = int.from_bytes(os.urandom(48), "big")
        mine = pow(G, private, P)
        conn.sendall(pad(mine))
        theirs = int.from_bytes(recv_exact(conn, DH_BYTES), "big")
        shared = pow(theirs, private, P)
        key = hashlib.sha256(pad(shared) + b"forge-wire-v4").digest()
        transcript = pad(theirs) + pad(mine)  # client public first, then server public, as the check builds it
        signature = recv_exact(conn, 256)
        if not verify_signature(PUBLIC_KEY, b"forge-wire-v4-client" + transcript, signature):
            conn.close()
            return
        crypt = Crypt(key)
        t1 = threading.Thread(target=pump_in, args=(conn, remote, crypt), daemon=True)
        t2 = threading.Thread(target=pump_out, args=(remote, conn, crypt), daemon=True)
        t1.start()
        t2.start()
        t1.join()
        t2.join()
    except (OSError, EOFError):
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass


PUBLIC_KEY = read_public_key("""-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnYIpl7ntr6gpyvVx/JgH
MR0jSKBldZzMdTWM2wNCq8aY726c1/wOek4fRUbXO6XSm6N4jxYBEtRJVWg3i/cF
tQx3/ch0senROMW23iO8LUhvQVKTanddV/MTJw4gKu5DpcxCd6O6LAkane3dVuHT
WyOLrdBKweTl75LT3p3hIzYWjeWHfTUDGvhWwTcbh9zd/18vzLrQ06QuDXqhrP1C
vZ+tQ6MOLE13Nk85r4QeHr5ebom6mWtuBq5NDpKSWAY3O+koyvZP7BKHrjuRC43m
JzVgwn+7Blzt4xuYnFv17DD9UcDzPU8UWapxwJmb3P6W3ln9h5YAYAALHJ+5b+ub
ZQIDAQAB
-----END PUBLIC KEY-----""")


def main():
    port = int(os.environ.get("VPN_PORT", "1080"))
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("127.0.0.1", port))
    s.listen(16)
    while True:
        conn, _ = s.accept()
        threading.Thread(target=handle, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()
