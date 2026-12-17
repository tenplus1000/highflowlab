"""Stems: split once (cloud, or the local model when the cloud cannot), kept by the audio's content."""
import hashlib
import http.server
import json
import threading
import time

import pytest

import stems


def serve(handler):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def fake_cloud(log, fail=False):
    beat, vocals = b"RIFFbeat", b"RIFFvocals"

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code, body):
            data = body if isinstance(body, bytes) else json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            log.append(("POST", self.path))
            if self.path.endswith("validate"):
                return self.reply(200, {"valid": True})
            if fail:
                return self.reply(503, {"error": {"message": "busy", "category": "capacity"}})
            self.reply(202, {"job_id": "j1"})

        def do_GET(self):
            log.append(("GET", self.path))
            if self.path.endswith("/jobs/j1"):
                arts = [{"output_id": "instrumental", "artifact_id": "a", "byte_size": len(beat), "sha256": hashlib.sha256(beat).hexdigest()},
                        {"output_id": "vocals", "artifact_id": "b", "byte_size": len(vocals), "sha256": hashlib.sha256(vocals).hexdigest()}]
                return self.reply(200, {"status": "done", "result": {"result": {"artifacts": arts}}})
            self.reply(200, beat if self.path.endswith("/a") else vocals)

        def do_DELETE(self):
            log.append(("DELETE", self.path))
            self.reply(200, {})
    return H


@pytest.fixture
def song(tmp_path, monkeypatch):
    monkeypatch.setenv("HFL_SONGS_DIR", str(tmp_path))
    monkeypatch.setenv("HFL_STEMS_HOME", str(tmp_path / "no-local"))
    (tmp_path / "beats").mkdir()
    (tmp_path / "beats" / "s.wav").write_bytes(b"RIFF" + b"x" * 100)
    stems._jobs.clear()
    return "s"


def wait(song_id):
    for _ in range(100):
        out = stems.status(song_id)
        if out["state"] != "working":
            return out
        time.sleep(0.05)
    raise AssertionError("still working")


def test_cloud_split_is_kept_and_cleaned_up_there(song, monkeypatch):
    log = []
    server = serve(fake_cloud(log))
    monkeypatch.setenv("HFL_STEMS_URL", f"http://127.0.0.1:{server.server_port}/api")
    assert stems.status(song)["state"] == "none"
    assert stems.start(song)["state"] == "working"
    out = wait(song)
    assert out["state"] == "ready" and out["via"] == "cloud"
    f = stems.files(out["digest"])
    assert f["beat"].read_bytes() == b"RIFFbeat" and f["vocals"].read_bytes() == b"RIFFvocals"
    assert ("DELETE", "/api/v1/jobs/j1/artifacts") in log
    sent = [p for m, p in log if m == "POST" and p.endswith("/jobs")]
    assert len(sent) == 1                                   # one job, never sent twice
    stems.start(song)                                       # already split: nothing is sent again
    assert len([p for m, p in log if m == "POST" and p.endswith("/jobs")]) == 1
    server.shutdown()


def test_a_job_from_before_a_restart_is_asked_about_not_sent_again(song, monkeypatch):
    log = []
    server = serve(fake_cloud(log))
    monkeypatch.setenv("HFL_STEMS_URL", f"http://127.0.0.1:{server.server_port}/api/")
    d = stems.digest(stems.songs.beat_path(song))
    stems.cache(d).mkdir(parents=True)
    (stems.cache(d) / "job.json").write_text('{"job_id": "j1"}')
    assert wait(song)["state"] == "ready"
    assert not [p for m, p in log if m == "POST"]
    server.shutdown()


def test_cloud_failure_says_so_and_offers_the_local_model(song, monkeypatch):
    server = serve(fake_cloud([], fail=True))
    monkeypatch.setenv("HFL_STEMS_URL", f"http://127.0.0.1:{server.server_port}/api/")
    stems.start(song)
    out = wait(song)
    assert out["state"] == "failed" and out["reason"] == "cloud" and out["local"] is False
    server.shutdown()


def test_without_the_cloud_the_installed_local_model_splits_it(song, monkeypatch, tmp_path):
    monkeypatch.setenv("HFL_STEMS_URL", "")
    program = stems.local_program()
    program.parent.mkdir(parents=True)
    program.write_text("#!/bin/sh\nfor a; do last=$prev; prev=$a; done\n"
                       'out=""; while [ $# -gt 0 ]; do [ "$1" = --output_dir ] && out=$2; shift; done\n'
                       'printf b > "$out/s_(Instrumental)_m.wav"; printf v > "$out/s_(Vocals)_m.wav"\n')
    program.chmod(0o755)
    stems.start(song)
    out = wait(song)
    assert out["state"] == "ready" and out["via"] == "local"
    assert stems.files(out["digest"])["vocals"].read_bytes() == b"v"


def test_only_this_computers_own_page_can_run_commands():
    import serve
    h = serve.Handler.__new__(serve.Handler)
    def ok(**headers):
        h.headers = headers
        return h.same_origin(), h.local_page()
    page = {"Host": "127.0.0.1:8130", "Origin": "http://127.0.0.1:8130", "X-HFL-Run": "1"}
    assert ok(**page) == (True, True)
    assert ok(**{**page, "Origin": "https://evil.example"}) == (False, False)      # another site's page
    assert ok(**{k: v for k, v in page.items() if k != "X-HFL-Run"})[1] is False    # without the page's header
    assert ok(**{**page, "Host": "laptop.ts.net", "Origin": "https://laptop.ts.net"}) == (True, False)   # through a proxy
    assert ok(Host="127.0.0.1:8130") == (True, False)                               # a script: may save, not run
