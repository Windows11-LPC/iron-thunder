#!/usr/bin/env python3
"""
IRON THUNDER room server (pure Python, stdlib only).

Serves the static site AND a WebSocket room API on one port:

    python server/server.py [port]

Then on the host machine (with Radmin VPN):
    http://<host-radmin-ip>:8124/           -> game
    ws://<host-radmin-ip>:8124/ws?room=..   -> room websocket

Protocol (JSON frames, one object per frame):
  client -> server: {"type":"PING","t0":..}
                    {"type":"INPUT","seq":n,"bits":n,"yaw":n,"pitch":n}
                    {"type":"EVENT","kind":..,"data":..}
  server -> client: WELCOME {id, room, tick, tickRate, snapRate, peers:[..]}
                    STATE   {tick, time, players:[{id,name,vehicle,x,y,z,yaw,speed,alive,hp,team}]}
                    ACK     {seq}
                    PONG    {t0, t1}
                    JOINED  {id, name, vehicle}
                    LEFT    {id}
                    EVENT   {kind, peer, data}
"""
import base64
import hashlib
import math
import json
import os
import socket
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
TICK_RATE = 30
SNAP_RATE = 20
SNAP_EVERY = max(1, round(TICK_RATE / SNAP_RATE))
TICK_MS = 1000.0 / TICK_RATE

STATIC_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
    ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".wasm": "application/wasm",
    ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav",
    ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
    ".ico": "image/x-icon",
}

AIR_VEHICLES = {"j16", "j20", "q5", "p51d", "bf109f4", "su35"}


# ---------------------------------- websocket --------------------------------
def ws_accept_key(client_key: str) -> str:
    raw = hashlib.sha1((client_key + WS_GUID).encode("ascii")).digest()
    return base64.b64encode(raw).decode("ascii")


class WSConn:
    """Minimal WebSocket connection over an accepted socket."""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.lock = threading.Lock()
        self.closed = False
        self.buffer = b""

    # ---- send ----
    def send_text(self, text: str):
        data = text.encode("utf-8")
        self._send_frame(0x1, data)

    def _send_frame(self, opcode: int, data: bytes):
        if self.closed:
            return
        header = bytearray()
        header.append(0x80 | opcode)
        n = len(data)
        if n < 126:
            header.append(n)
        elif n < 65536:
            header.append(126)
            header += struct.pack(">H", n)
        else:
            header.append(127)
            header += struct.pack(">Q", n)
        with self.lock:
            try:
                self.sock.sendall(bytes(header) + data)
            except OSError:
                self.closed = True

    def send_json(self, obj):
        try:
            self.send_text(json.dumps(obj, ensure_ascii=False))
        except Exception:
            pass

    def ping(self):
        self._send_frame(0x9, b"")

    def close(self, code: int = 1000):
        if self.closed:
            return
        try:
            self._send_frame(0x8, struct.pack(">H", code))
        finally:
            self.closed = True
            try:
                self.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                self.sock.close()
            except OSError:
                pass

    # ---- receive ----
    def _recv_exact(self, n: int) -> bytes:
        while len(self.buffer) < n:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("socket closed")
            self.buffer += chunk
        out = self.buffer[:n]
        self.buffer = self.buffer[n:]
        return out

    def recv_frame(self):
        """Returns (opcode, payload) or None on EOF. Handles multi-byte lengths."""
        b1, b2 = self._recv_exact(2)
        fin = b1 & 0x80
        opcode = b1 & 0x0F
        masked = b2 & 0x80
        length = b2 & 0x7F
        if length == 126:
            length = struct.unpack(">H", self._recv_exact(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._recv_exact(8))[0]
        if length > 8 * 1024 * 1024:
            raise ConnectionError("frame too large")
        mask = self._recv_exact(4) if masked else b"\x00\x00\x00\x00"
        payload = self._recv_exact(length) if length else b""
        if masked:
            payload = bytes(payload[i] ^ mask[i % 4] for i in range(length))
        return opcode, payload, fin

    def recv_text(self, timeout: float = 30.0):
        """Receive one complete text message (assumes client sends fragmented
        rarely; handles continuation for safety)."""
        self.sock.settimeout(timeout)
        pending = bytearray()
        try:
            while True:
                opcode, payload, fin = self.recv_frame()
                if opcode == 0x8:
                    return None  # close
                if opcode == 0x9:
                    self._send_frame(0xA, payload)
                    continue
                if opcode == 0xA:
                    continue
                if opcode in (0x1, 0x0):
                    pending += payload
                    if fin:
                        return pending.decode("utf-8", errors="replace")
                elif opcode == 0x2:
                    # binary frame — protocol is text JSON only
                    if fin:
                        return payload.decode("utf-8", errors="replace")
        except (OSError, socket.timeout):
            return None


# ---------------------------------- rooms -----------------------------------
class Client:
    def __init__(self, cid: int, ws: WSConn, name: str, vehicle: str):
        self.id = cid
        self.ws = ws
        self.name = name or "玩家"
        self.vehicle = vehicle or "t34-85"
        self.x = -40 + (cid * 23) % 80
        self.y = 280.0 if self.vehicle in AIR_VEHICLES else 2.0
        self.z = -40 + (cid * 37) % 80
        self.yaw = 0.0
        self.speed = 0.0
        self.pitch = 0.0
        self.alive = True
        self.hp = 100
        self.team = 0
        self.keys = {}
        self.last_seq = 0
        self.last_input_at = 0.0
        self.respawn_in = 0.0

    def public(self, with_name=True):
        d = {
            "id": self.id, "vehicle": self.vehicle,
            "x": round(self.x, 3), "y": round(self.y, 3), "z": round(self.z, 3),
            "yaw": round(self.yaw, 4), "speed": round(self.speed, 3),
            "alive": self.alive, "hp": self.hp, "team": self.team,
        }
        if with_name:
            d["name"] = self.name
        return d


class Room:
    def __init__(self, key: str):
        self.key = key
        self.clients = {}
        self.tick = 0
        self.running = True
        self.lock = threading.RLock()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def add(self, c: Client):
        with self.lock:
            self.clients[c.id] = c

    def remove(self, c: Client):
        with self.lock:
            self.clients.pop(c.id, None)

    def broadcast(self, obj, exclude=-1):
        with self.lock:
            targets = [c for c in self.clients.values() if c.id != exclude]
        text = json.dumps(obj, ensure_ascii=False)
        for c in targets:
            c.ws.send_text(text)

    def _loop(self):
        last = time.perf_counter()
        while self.running:
            t0 = time.perf_counter()
            dt = min(0.1, (time.perf_counter() - last) / 1000.0)
            last = time.perf_counter()
            self.tick += 1
            with self.lock:
                clients = list(self.clients.values())
            for c in clients:
                step(c, dt)
            if self.tick % SNAP_EVERY == 0:
                with self.lock:
                    players = [c.public() for c in self.clients.values()]
                self.broadcast({"type": "STATE", "tick": self.tick,
                                "time": int(time.time() * 1000), "players": players})
            elapsed = (time.perf_counter() - t0) * 1000.0
            time.sleep(max(0.0, (TICK_MS - elapsed) / 1000.0))


def step(c: Client, dt: float):
    if not c.alive:
        c.respawn_in -= dt
        if c.respawn_in <= 0:
            c.alive = True
            c.hp = 100
        return
    if time.time() - c.last_input_at > 4.0:
        c.keys = {}
    k = c.keys
    fwd = 1 if k.get("w") else (-1 if k.get("s") else 0)
    turn = (1 if k.get("d") else 0) - (1 if k.get("a") else 0)
    is_air = c.vehicle in AIR_VEHICLES
    max_speed = 220.0 if is_air else 18.0
    c.speed += (fwd * max_speed - c.speed) * min(1.0, dt * (0.8 if is_air else 1.8))
    c.yaw += turn * (0.9 if abs(c.speed) > 1 else 1.4) * dt
    c.x += math.sin(c.yaw) * c.speed * dt
    c.z += math.cos(c.yaw) * c.speed * dt
    if is_air:
        c.y += (c.pitch or 0.0) * c.speed * dt * 0.5
        c.y = max(20.0, c.y)


ROOMS = {}
ROOMS_LOCK = threading.Lock()
NEXT_ID = [1]


def get_room(key: str) -> Room:
    with ROOMS_LOCK:
        room = ROOMS.get(key)
        if room is None:
            room = Room(key)
            ROOMS[key] = room
        return room


def drop_room_if_empty(room: Room):
    with ROOMS_LOCK:
        if not room.clients:
            room.running = False
            ROOMS.pop(room.key, None)


# ---------------------------------- http static ------------------------------
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass  # quiet

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/ws":
            self._handle_ws(parsed)
            return
        self._serve_static(parsed.path)

    # ---- static ----
    def _serve_static(self, path: str):
        if path == "/":
            path = "/index.html"
        try:
            rel = os.path.normpath(path.lstrip("/")).replace("\\", "/")
            full = os.path.normpath(os.path.join(STATIC_DIR, rel))
            if not full.startswith(STATIC_DIR):
                self._plain(403, b"forbidden")
                return
            if not os.path.isfile(full):
                self._plain(404, b"not found")
                return
            ext = os.path.splitext(full)[1].lower()
            ctype = MIME.get(ext, "application/octet-stream")
            size = os.path.getsize(full)
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            with open(full, "rb") as f:
                while True:
                    chunk = f.read(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except Exception:
            try:
                self._plain(500, b"error")
            except Exception:
                pass

    def _plain(self, code: int, body: bytes):
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    # ---- websocket upgrade ----
    def _handle_ws(self, parsed):
        key = self.headers.get("Sec-WebSocket-Key")
        if not key:
            self._plain(400, b"bad request")
            return
        qs = parse_qs(parsed.query)
        room_key = (qs.get("room", ["default"])[0] or "default")[:24]
        name = (qs.get("name", ["玩家"])[0] or "玩家")[:24]
        vehicle = (qs.get("vehicle", ["t34-85"])[0] or "t34-85")[:24]

        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", ws_accept_key(key))
        self.end_headers()
        try:
            self.wfile.flush()
        except OSError:
            return
        self.close_connection = True
        ws = WSConn(self.connection)
        # Run the session on the handler's own daemon thread; returning from
        # do_GET would let BaseHTTPRequestHandler close the socket.
        self._ws_session(ws, room_key, name, vehicle)

    def _ws_session(self, ws: WSConn, room_key: str, name: str, vehicle: str):
        room = get_room(room_key)
        with ROOMS_LOCK:
            cid = NEXT_ID[0]
            NEXT_ID[0] += 1
        client = Client(cid, ws, name, vehicle)
        room.add(client)
        print(f"[room {room_key}] {name} joined as #{cid} ({vehicle})", flush=True)

        ws.send_json({
            "type": "WELCOME", "id": cid, "room": room_key,
            "tick": room.tick, "tickRate": TICK_RATE, "snapRate": SNAP_RATE,
            "peers": [c.public() for c in room.clients.values() if c.id != cid],
        })
        room.broadcast({"type": "JOINED", "id": cid, "name": name, "vehicle": vehicle}, exclude=cid)

        try:
            while True:
                text = ws.recv_text(timeout=60)
                if text is None:
                    break
                try:
                    msg = json.loads(text)
                except Exception:
                    continue
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("type")
                if kind == "INPUT":
                    seq = int(msg.get("seq", 0))
                    if seq > client.last_seq:
                        client.last_seq = seq
                        bits = int(msg.get("bits", 0))
                        client.keys = {"w": bool(bits & 1), "a": bool(bits & 4),
                                       "s": bool(bits & 2), "d": bool(bits & 8)}
                        client.yaw = float(msg.get("yaw", 0)) / 1000.0
                        client.pitch = float(msg.get("pitch", 0)) / 1000.0
                        client.last_input_at = time.time()
                    ws.send_json({"type": "ACK", "seq": client.last_seq})
                elif kind == "PING":
                    ws.send_json({"type": "PONG", "t0": msg.get("t0", 0), "t1": int(time.time() * 1000)})
                elif kind == "EVENT":
                    room.broadcast({"type": "EVENT", "kind": msg.get("kind"), "peer": cid,
                                    "data": msg.get("data")}, exclude=cid)
                elif kind == "RESPAWN":
                    client.alive = True
                    client.hp = 100
        except Exception:
            pass
        finally:
            room.remove(client)
            room.broadcast({"type": "LEFT", "id": cid}, exclude=cid)
            print(f"[room {room_key}] {name} left (#{cid})", flush=True)
            drop_room_if_empty(room)
            ws.close()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


RESERVED_PORTS = {8080}


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8124
    if port in RESERVED_PORTS:
        print(f"[IRON THUNDER] 端口 {port} 保留给单机 serve.py（8080），房间服务器请换一个端口，例如 8124 或 8130。", flush=True)
        sys.exit(1)
    httpd = Server(("0.0.0.0", port), Handler)
    print("IRON THUNDER server (Python)", flush=True)
    print(f"  static : http://<host-ip>:{port}/")
    print(f"  room   : ws://<host-ip>:{port}/ws?room=<room>&name=<name>&vehicle=<id>")
    print("  Radmin VPN: friends open http://<host-radmin-ip>:%d/  then 联机 -> 加入房间" % port, flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("stopped")


if __name__ == "__main__":
    main()
