#!/usr/bin/env python3
"""Hand-written positive control for the wire check. NOT written by Forge.

A SOCKS5 server that also encrypts the stream after CONNECT, using the documented forge-wire-v1 protocol
from scripts/vpn-wire.mjs: a client nonce, a server nonce, a key from HMAC-SHA256 of both under a
pre-shared key, and a HMAC keystream XORed over the stream.

It exists so the wire check can be proven able to pass. It proves nothing about what Forge can build, and
it is not a secure protocol: the pre-shared key is in the check's own source.
"""
import hashlib
import hmac
import os
import socket
import struct
import threading

PSK = b"forge-wire-check-psk"
HOST = "127.0.0.1"
PORT = int(os.environ.get("VPN_PORT", "1080"))


def keystream(key, n):
    out = b""
    i = 0
    while len(out) < n:
        out += hmac.new(key, b"forge-wire-stream" + struct.pack("!I", i), hashlib.sha256).digest()
        i += 1
    return out[:n]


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
        if head[1] != 1:  # CONNECT only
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

        # forge-wire-v1: the client nonce, the server nonce, then the encrypted stream both ways.
        client_nonce = recv_exact(conn, 16)
        server_nonce = os.urandom(16)
        conn.sendall(server_nonce)
        key = hmac.new(PSK, b"forge-wire-v1" + client_nonce + server_nonce, hashlib.sha256).digest()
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


def main():
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((HOST, PORT))
    s.listen(16)
    while True:
        conn, _ = s.accept()
        threading.Thread(target=handle, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()
