import socket
import struct

def read_exact(sock, n):
    data = b''
    while len(data) < n:
        data += sock.recv(n - len(data))
    return data

def write_exact(sock, data):
    while data:
        sent = sock.send(data)
        data = data[sent:]

def handle_client(client_socket):
    client_socket.sendall(b'\x05\x00')
    while True:
        request = read_exact(client_socket, 4)
        if len(request) < 4:
            break
        version, cmd, rsv, atyp = struct.unpack('!BBBB', request)
        if version != 5 or cmd != 1:
            client_socket.sendall(b'\x05\x07\x00\x01')
            break

        if atyp == 1:  # IPv4
            addr = socket.inet_ntoa(read_exact(client_socket, 4))
        elif atyp == 3:  # Domain name
            addr_len = client_socket.recv(1)[0]
            addr = client_socket.recv(addr_len).decode('utf-8')
        else:
            client_socket.sendall(b'\x05\x08\x00\x01')
            break

        port = struct.unpack('!H', read_exact(client_socket, 2))[0]
        try:
            target_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            target_socket.connect((addr, port))
            client_socket.sendall(b'\x05\x00\x00\x01' + socket.inet_aton(addr) + struct.pack('!H', port))
            while True:
                data = client_socket.recv(4096)
                if not data:
                    break
                target_socket.sendall(data)
                data = target_socket.recv(4096)
                if not data:
                    break
                client_socket.sendall(data)
        finally:
            target_socket.close()

def main():
    server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_socket.bind(('127.0.0.1', 1080))
    server_socket.listen(100)
    print("SOCKS5 server listening on 127.0.0.1:1080")
    while True:
        client_socket, addr = server_socket.accept()
        print(f"Accepted connection from {addr}")
        handle_client(client_socket)
        client_socket.close()

if __name__ == '__main__':
    main()
