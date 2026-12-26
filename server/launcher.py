#!/usr/bin/env python3
"""
IRON THUNDER room launcher (local bridge).

Runs on the host machine.  The game page (browser) cannot spawn processes, so
this tiny local HTTP bridge does it for them:

    python server/launcher.py

- Listens on 127.0.0.1:8125 (only localhost).
- POST /start  {port, room}  -> starts server.py on that port if it is not
                                  already running (re-uses it if it is).
- POST /stop                   -> stops the server started by the launcher.
- GET  /status                 -> {running, port, pid, startedAt}

The game page's "发起房间" button calls this bridge automatically, so the host
never has to type a command after the bridge is running once.
"""
import json
import os
import subprocess
import sys
import threading
import time

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE_PORT = 8125
RESERVED_PORTS = {8080}

LOCK = threading.Lock()
STATE = {"proc": None, "port": 0, "startedAt": 0}


def _port_in_use(port: int) -> bool:
    import socket
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(0.3)
    try:
        return sock.connect_ex(("127.0.0.1", port)) == 0
    finally:
        sock.close()


def start_server(port: int) -> dict:
    if port in RESERVED_PORTS:
        return {"ok": False, "error": f"端口 {port} 保留给单机 serve.py，请用 8124/8130 等"}
    if port < 1024 or port > 65535:
        return {"ok": False, "error": "端口范围 1024-65535"}
    with LOCK:
        proc = STATE["proc"]
        if proc is not None and proc.poll() is None:
            if STATE["port"] == port:
                return {"ok": True, "running": True, "port": port, "reused": True}
            # Another port was running: stop it, then start the new one.
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if _port_in_use(port):
            # A room server is already listening there (e.g. from an earlier
            # launch): reuse it instead of failing, so the game can join.
            return {"ok": True, "running": True, "port": port, "reused": True, "external": True}
        try:
            proc = subprocess.Popen(
                [sys.executable, os.path.join(HERE, "server.py"), str(port)],
                cwd=HERE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0,
            )
        except Exception as e:
            return {"ok": False, "error": f"启动失败: {e}"}
        # Wait until the port answers or the process died.
        deadline = time.time() + 8
        while time.time() < deadline:
            if proc.poll() is not None:
                return {"ok": False, "error": "server.py 启动后立刻退出，请手动运行查看报错"}
            if _port_in_use(port):
                STATE["proc"] = proc
                STATE["port"] = port
                STATE["startedAt"] = int(time.time() * 1000)
                return {"ok": True, "running": True, "port": port, "pid": proc.pid}
            time.sleep(0.15)
        proc.terminate()
        return {"ok": False, "error": "server.py 启动超时"}


def stop_server() -> dict:
    with LOCK:
        proc = STATE["proc"]
        STATE["proc"] = None
        STATE["port"] = 0
        if proc is None:
            return {"ok": True, "stopped": False}
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        return {"ok": True, "stopped": True}


def status() -> dict:
    with LOCK:
        proc = STATE["proc"]
        alive = proc is not None and proc.poll() is None
        return {"running": alive, "port": STATE["port"], "startedAt": STATE["startedAt"],
                "bridge": BRIDGE_PORT}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _json(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/status"):
            self._json(200, status())
        else:
            self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            data = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            self._json(400, {"ok": False, "error": "bad json"})
            return
        if self.path.startswith("/start"):
            port = int(data.get("port", 8124))
            result = start_server(port)
            self._json(200 if result.get("ok") else 409, result)
        elif self.path.startswith("/stop"):
            self._json(200, stop_server())
        else:
            self._json(404, {"ok": False, "error": "not found"})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else BRIDGE_PORT
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"IRON THUNDER launcher bridge on http://127.0.0.1:{port}/", flush=True)
    print("  游戏里点「发起房间」会自动调用这个桥接启动 server.py。", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        stop_server()


if __name__ == "__main__":
    main()
