"""The writer's rhyme rules: one file beside the songs, read and written through the page's server."""
import http.client
import http.server
import json
import threading

import pytest


@pytest.fixture
def server(tmp_path, monkeypatch):
    monkeypatch.setenv("HFL_SONGS_DIR", str(tmp_path))
    import serve
    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s
    s.shutdown()


def call(server, method, path, body=None, origin=True):
    host = f"127.0.0.1:{server.server_port}"
    conn = http.client.HTTPConnection(host)
    headers = {"Host": host, "Content-Type": "application/json"}
    if origin:
        headers["Origin"] = f"http://{host}" if origin is True else origin
    conn.request(method, path, json.dumps(body) if body is not None else None, headers)
    r = conn.getresponse()
    return r.status, json.loads(r.read() or b"{}")


def test_rules_are_kept_beside_the_songs(server, tmp_path):
    assert call(server, "GET", "/api/rhyme-rules") == (200, {"rules": {}})
    rules = {"order": ["Ua", "R02"], "presets": {"R16": {"on": False}}, "custom": [{"id": "Ua", "label": "隔句{押}"}], "junk": 1}
    status, out = call(server, "POST", "/api/rhyme-rules", {"rules": rules})
    assert status == 200 and "junk" not in out["rules"]
    assert call(server, "GET", "/api/rhyme-rules")[1]["rules"]["custom"][0]["label"] == "隔句{押}"
    assert json.loads((tmp_path / "rhyme-rules.json").read_text(encoding="utf-8"))["presets"] == {"R16": {"on": False}}


def test_bad_rules_are_refused_and_other_sites_cannot_write(server, tmp_path):
    assert call(server, "POST", "/api/rhyme-rules", {"rules": {"custom": "x"}})[0] == 400
    assert call(server, "POST", "/api/rhyme-rules", {"rules": {"custom": [{"label": "x" * 70000}]}})[0] == 400
    assert call(server, "POST", "/api/rhyme-rules", {"rules": {}}, origin="https://evil.example")[0] == 403
    assert not (tmp_path / "rhyme-rules.json").exists()
