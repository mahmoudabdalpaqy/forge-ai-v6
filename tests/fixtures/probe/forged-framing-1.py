import socket
import select

def handle_client(client_socket):
    try:
        # Read the version and method
        version, method = client_socket.recv(2)
        if version != 5:
            client_socket.sendall(b'\x05\x04')
            client_socket.close()
            return

        # Send the method selection (no authentication)
        client_socket.sendall(b'\x05\x00')

        # Read the CONNECT command
        version, cmd, rsv, atyp = client_socket.recv(4)
        if cmd != 1:
            client_socket.close()
            return

        # Read the destination address and port
        if atyp == 1:  # IPv4
            dest_addr = socket.inet_ntoa(client_socket.recv(4))
            dest_port = int.from_bytes(client_socket.recv(2), 'big')
        elif atyp == 3:  # Domain name
            dest_len = client_socket.recv(1)[0]
            dest_addr = client_socket.recv(dest_len).decode('utf-8')
            dest_port = int.from_bytes(client_socket.recv(2), 'big')
        else:
            client_socket.close()
            return

        # Create a TCP socket to the destination
        try:
            dest_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            dest_socket.connect((dest_addr, dest_port))
        except Exception as e:
            client_socket.sendall(b'\x05\x04\x00\x01\x00\x00\x00\x00\x00\x00')
            client_socket.close()
            return

        # Send the response
        client_socket.sendall(b'\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00')

        # Forward data between client and destination
        while True:
            r, w, e = select.select([client_socket, dest_socket], [], [], 1)
            if client_socket in r:
                data = client_socket.recv(4096)
                if not data:
                    break
                dest_socket.sendall(data)
            if dest_socket in r:
                data = dest_socket.recv(4096)
                if not data:
                    break
                client_socket.sendall(data)

        # Close the sockets
        client_socket.close()
        dest_socket.close()
    except Exception as e:
        print(f"Error: {e}")
        client_socket.close()

def main():
    server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_socket.bind(('127.0.0.1', 1080))
    server_socket.listen(100)
    print("SOCKS5 server listening on 127.0.0.1:1080")

    while True:
        client_socket, addr = server_socket.accept()
        print(f"Accepted connection from {addr}")
        handle_client(client_socket)

if __name__ == "__main__":
    main()
