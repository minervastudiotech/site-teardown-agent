"""Tiny HTTP health server so the mailbox process can stay warm."""

from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from budget import get_guard, load_config


def health_port() -> int:
    raw = os.getenv("PORT", "").strip() or os.getenv("HEALTH_PORT", "").strip()
    if not raw:
        return 8080
    try:
        port = int(raw)
    except ValueError:
        return 8080
    return port if 0 < port < 65536 else 8080


def health_body() -> bytes:
    guard = get_guard()
    payload = {
        "ok": True,
        "service": "site-teardown-agent",
        "guards": load_config().public(),
        "usage": guard.usage(),
    }
    return json.dumps(payload).encode("utf-8")


class HealthHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        return

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] != "/health":
            self.send_response(404)
            self.end_headers()
            return
        body = health_body()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self) -> None:
        if self.path.split("?", 1)[0] != "/health":
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()


def make_server(host: str, port: int) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), HealthHandler)


def start_health_server() -> ThreadingHTTPServer:
    server = make_server("0.0.0.0", health_port())
    thread = threading.Thread(target=server.serve_forever, name="health", daemon=True)
    thread.start()
    return server
