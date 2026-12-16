#!/usr/bin/env python3
"""Hand-written negative control for the authenticated wire check. NOT written by Forge.

Identical to the positive control except that it signs with a secret of its own instead of the run's, and it does
not check the client's proof either. It stands for the server an attacker can put in place: it completes the
Diffie-Hellman exchange, serves the traffic, and never held the run's secret. Only the client's check of the
server's proof can tell it apart from the real one, which is why the check must reject it even though the stream
itself works.

It exists so the authenticated wire check can be proven able to fail.
"""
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


def pad(n):
    return n.to_bytes(DH_BYTES, "big")


def keystream(key, n):
    return hashlib.shake_256(key + b"forge-wire-stream-v3").digest(n)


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

        # forge-wire-v3: Diffie-Hellman, then each side proves it holds the shared secret, then the encrypted stream.
        private = int.from_bytes(os.urandom(48), "big")
        mine = pow(G, private, P)
        conn.sendall(pad(mine))
        theirs = int.from_bytes(recv_exact(conn, DH_BYTES), "big")
        shared = pow(theirs, private, P)
        key = hashlib.sha256(pad(shared) + b"forge-wire-v3").digest()
        transcript = pad(theirs) + pad(mine)  # client public first, then server public, as the check builds it
        secret = SECRET
        conn.sendall(hmac.new(secret, b"forge-wire-v3-server" + transcript, hashlib.sha256).digest())
        recv_exact(conn, 32)  # an impostor does not check the client's proof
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


SECRET = b"an impostor that never held the run secret"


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
