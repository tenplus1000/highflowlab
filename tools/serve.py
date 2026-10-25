"""Serve the app locally (no browser caching), plus the writing agent:
    GET  /api/agent   → {"available": bool}
    POST /api/agent   {"grid": str, "message": str, "lyrics": str} → {"ok": ..., "result" | "error"}
    POST /api/log     one line from the page → data/client-log.jsonl
"""

import http.server
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CLIENT_LOG = ROOT / "data" / "client-log.jsonl"


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.split("?")[0] == "/api/agent":
            self.send_json(200, {"available": agent.available()})
            return
        if self.path.startswith(("/data/", "/local.env", "/tools/", "/.git")):
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.split("?")[0] == "/api/log":
            # what the page saw (errors, interrupted drags), so problems on the writer's
            # own browser can be read afterwards
            length = int(self.headers.get("Content-Length") or 0)
            line = self.rfile.read(min(length, 20_000)).decode("utf-8", "replace").replace("\n", " ")
            CLIENT_LOG.parent.mkdir(parents=True, exist_ok=True)
            with CLIENT_LOG.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "ua": self.headers.get("User-Agent", "")[-40:], "event": line}, ensure_ascii=False) + "\n")
            self.send_response(204)
            self.end_headers()
            return
        if self.path.split("?")[0] != "/api/agent":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(min(length, 2_000_000)).decode("utf-8") or "{}")
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"ok": False, "error": "看不懂的請求"})
            return
        out = agent.run(str(body.get("grid", "")), str(body.get("message", "")), str(body.get("lyrics", "")))
        self.send_json(200, out)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8130
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
