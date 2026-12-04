#!/usr/bin/env python3
import re
import socket
import sys

if len(sys.argv) != 2 or not re.fullmatch(r"[a-z_]{1,40}", sys.argv[1]):
    sys.exit("Perintah VPS tidak tersedia.")
try:
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(25)
        connection.connect("/run/hermes-ops/ops.sock")
        connection.sendall((sys.argv[1] + "\n").encode())
        with connection.makefile("r") as output:
            print(output.read(4000), end="")
except OSError:
    sys.exit("Layanan operasi VPS tidak dapat dijangkau.")
