#!/usr/bin/env python3
"""Hand-written positive control for the VPN check. NOT written by Forge.

A minimal SOCKS5 server: no-auth handshake, CONNECT only, then a blind byte pump in both
directions until either side closes. It exists to prove the acceptance check can pass in this
sandbox at all, so a failure tomorrow is Forge's program and not the harness.
"""
import os
import socket
import threading

# The check spawns this program with its own environment, so the port it listens on follows VPN_PORT.
HOST = "127.0.0.1"
PORT = int(os.environ.get("VPN_PORT", "1080"))


def pump(src, dst):
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (src, dst):
            try:
                s.shutdown(socket.SHUT_RDWR)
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
        head = conn.recv(4)
        if len(head) < 4 or head[1] != 0x01:
            conn.close()
            return
        atyp = head[3]
        if atyp == 0x01:
            host = socket.inet_ntoa(conn.recv(4))
        elif atyp == 0x03:
            host = conn.recv(conn.recv(1)[0]).decode()
        else:
            conn.close()
            return
        port = int.from_bytes(conn.recv(2), "big")
        upstream = socket.create_connection((host, port), timeout=10)
        conn.sendall(b"\x05\x00\x00\x01" + socket.inet_aton("0.0.0.0") + (0).to_bytes(2, "big"))
        t = threading.Thread(target=pump, args=(upstream, conn), daemon=True)
        t.start()
        pump(conn, upstream)
        t.join(timeout=5)
    except OSError:
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass


def main():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((HOST, PORT))
    srv.listen(16)
    print("listening on %s:%d" % (HOST, PORT), flush=True)
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=handle, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()
