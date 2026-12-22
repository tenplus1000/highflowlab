"""Serve the app locally (no browser caching), the song files, and the writing agent:
    GET  /api/songs                 → {"songs": [{id, title, bpm, beat, changed}]}
    GET  /api/people                → {"people": [{id, name, links, rules}]}   (owners and singers, tools/people.py)
    POST /api/people                {"person"} → the stored person (no id or an unknown one creates)
    GET  /api/rhyme-rules           → {"rules": {order, presets, custom}}   (tools/rhymerules.py)
    POST /api/rhyme-rules           {"rules"} → {"rules": what was stored}
    GET  /api/stems/<id>            → {state: none|working|ready|failed, ...}   (tools/stems.py)
    POST /api/stems/<id>            → start splitting the song's audio into beat and vocals
    GET  /api/stems/<id>/<beat|vocals> → the stem (WAV)
    POST /api/agent/run             {"cmd", "conv"} → a command the install helper (conv) asked for, run here when the
                                    person pressed 執行 (this computer's page only; tools/runner.py)
    GET  /api/agent/run/<run id>    → {out, done, code};  POST …/<run id>/stop
    POST /api/songs                 {"title", "song"} → {"id", "version"}   (a new file, never over one)
    GET  /api/songs/<id>            → {"song", "version"}
    GET  /api/songs/<id>?v          → {"version"}                              (cheap check for changes)
    PUT  /api/songs/<id>            {"song", "base"} → {"version"} | 409 {"song", "version"}
    GET  /api/beats/<id>            → the beat file
    GET  /api/beats/<id>/bpm        → {"bpm", "note"} | {"error"}          (tempo found from the audio)
    PUT  /api/beats/<id>?name=<f>   raw audio → {"ok": true}
    GET  /api/agent                 → {"available", "backends": [{key, label, vendor, ok, models, default}],
                                       "room": {id, name, members}, "convs": [saved conversations]}
    POST /api/agent                 {"backend", "model", "grid", "message", "lyrics", "selection",
                                     "single", "conv", "history"} → {"ok", "result" | "error", "conv"?}
    POST /api/agent/convs/<id>/room → the conversation, now a member of the room this page is linked to
    POST /api/agent/convs/<id>/rename {"name"} → the conversation
    POST /api/agent/convs/<id>/model  {"model"} → the conversation (one in the room is re-adopted)
    POST /api/agent/convs/<id>/account {"backend"} → same vendor, same conversation, another login
    POST /api/agent/convs/<id>/leave  → out of the room (offline ones)
    POST /api/agent/convs/<id>/keep   → the conversation, now saved
    POST /api/agent/convs/<id>/drop   → {"ok"} (an unsaved one only)
    POST /api/agent/room            {"name", "message", "song", "selection"} → {"seq"}   (to a room member)
    POST /api/agent/room/model      {"name", "model"} → {"ok"}   (a background member's model, next turn on)
    GET  /api/agent/room?name=&since= → {"replies": [{seq, at, text}]}
    POST /api/log                   one line from the page → data/client-log.jsonl
    POST /api/songs/<id>/rename     {"title"} → {"id", "version"}                (file, beat, versions, log follow)
    GET  /api/bundle/<id>           → the song and its beat in one .hfl (a zip)
    POST /api/bundle?name=<file>    a .hfl → {"id", "version", "beat"}           (a new song, never over one)
    POST /api/edits                 one edit (kind, bars before and after) → <songs folder>/.edits/<song>.jsonl
"""

import http.server
import json
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import accounts  # noqa: E402
import agent  # noqa: E402
import convs
import people  # noqa: E402
import rhymerules  # noqa: E402
import runner  # noqa: E402
import stems  # noqa: E402
import room_bridge  # noqa: E402
import songs  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CLIENT_LOG = ROOT / "data" / "client-log.jsonl"


def member_state(conv: dict) -> str:
    """"online", "offline" or "unknown" (the room did not answer, or does not list it) for a
    conversation in the room; "none" when it is not in one. Only a known state is acted on."""
    if not conv.get("room"):
        return "none"
    here = room_bridge.room()
    for m in here.get("members", []):
        if m["name"] == conv["room"]["member"]:
            return "online" if m["online"] else "offline"
    return "unknown"


UNKNOWN = "查不到它在房間裡現在是上線還是下線（房間工具沒回應或沒列出它），沒有動它；等一下再試"


def known_online(conv: dict) -> bool:
    """Online or not, for re-adopting; refuses when the room cannot say."""
    state = member_state(conv)
    if state == "unknown":
        raise RuntimeError(UNKNOWN)
    return state != "offline"


def find_bpm(song_id: str) -> dict:
    """The beat's tempo, found by tools/beat_bpm.py with the project's .venv (librosa)."""
    try:
        path = songs.beat_path(song_id)
    except ValueError:
        path = None
    if not path:
        return {"error": "這首還沒有 beat"}
    python = accounts.venv_program(ROOT, "python")
    if not python.exists():
        return {"error": "沒有裝偵測用的套件（.venv 裡的 librosa）"}
    try:
        out = subprocess.run([str(python), str(ROOT / "tools" / "beat_bpm.py"), str(path)],
                             capture_output=True, text=True, timeout=180)
        return json.loads(out.stdout.strip().splitlines()[-1])
    except (subprocess.TimeoutExpired, IndexError, json.JSONDecodeError):
        return {"error": "偵測失敗"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "/api/songs/" in self.path and "?v" in self.path:
            return   # the page checks for changes every second or two
        super().log_message(fmt, *args)

    def send_json(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body_json(self, limit=20_000_000):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(min(length, limit)).decode("utf-8") or "{}")

    def route(self):
        url = urlsplit(self.path)
        parts = [unquote(p) for p in url.path.split("/") if p]
        return parts, url.query

    def do_GET(self):
        parts, query = self.route()
        if parts == ["api", "agent"]:
            here = room_bridge.room()
            if here.get("id"):   # only when the room answered: a room server that is down says nothing about members
                convs.forget_rooms_left({m["name"] for m in here.get("members", [])})
                conf = agent.settings()
                for m in here.get("members", []):   # which of this page's accounts it runs on (for its models)
                    vendor = m.get("kind") if m.get("kind") in ("claude", "codex") else ""
                    m["account_key"] = convs.page_account(vendor, m.get("account", ""), conf[vendor]) if vendor else ""
            self.send_json(200, {"available": agent.available(), "backends": agent.backends(), "problems": agent.problems(), "room": here,
                                 "convs": convs.listing()})
            return
        if parts == ["api", "agent", "room"]:
            q = parse_qs(query)
            try:
                got = room_bridge.replies((q.get("name") or [""])[0], int((q.get("since") or ["0"])[0]))
            except Exception as error:  # the room server went away
                self.send_json(502, {"error": str(error)})
                return
            self.send_json(200, {"replies": got})
            return
        if parts == ["api", "songs"]:
            self.send_json(200, {"songs": songs.listing()})
            return
        if parts == ["api", "people"]:
            self.send_json(200, {"people": people.listing()})
            return
        if parts == ["api", "rhyme-rules"]:
            self.send_json(200, {"rules": rhymerules.load()})
            return
        if len(parts) == 3 and parts[:2] == ["api", "songs"]:
            try:
                found = songs.read(parts[2])
            except (ValueError, json.JSONDecodeError) as error:
                self.send_json(400, {"error": str(error)})
                return
            if not found:
                self.send_json(404, {"error": "no such song"})
            elif query == "v":
                self.send_json(200, {"version": found["version"]})
            else:
                self.send_json(200, found)
            return
        if len(parts) == 3 and parts[:2] == ["api", "beats"]:
            self.send_beat(parts[2])
            return
        if len(parts) == 3 and parts[:2] == ["api", "stems"]:
            try:
                self.send_json(200, stems.status(parts[2]))
            except ValueError as error:
                self.send_json(404, {"error": str(error)})
            return
        if len(parts) == 4 and parts[:2] == ["api", "stems"] and parts[3] in ("beat", "vocals"):
            self.send_stem(parts[2], parts[3])
            return
        if len(parts) == 4 and parts[:3] == ["api", "agent", "run"]:
            try:
                self.send_json(200, runner.view(parts[3]))
            except ValueError as error:
                self.send_json(404, {"error": str(error)})
            return
        if len(parts) == 4 and parts[:2] == ["api", "beats"] and parts[3] == "bpm":
            self.send_json(200, find_bpm(parts[2]))
            return
        if len(parts) == 3 and parts[:2] == ["api", "bundle"]:
            try:
                data = songs.bundle(parts[2])
            except ValueError as error:
                self.send_json(404, {"error": str(error)})
                return
            title = (songs.read(parts[2])["song"].get("title") or parts[2]).strip() or parts[2]
            name = songs.BAD.sub("_", title)[:80] + ".hfl"
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition", "attachment; filename=\"song.hfl\"; filename*=UTF-8''" + quote(name))
            self.end_headers()
            self.wfile.write(data)
            return
        if self.path.startswith(("/data/", "/local.env", "/tools/", "/.git")):
            self.send_error(404)
            return
        super().do_GET()

    def send_beat(self, song_id):
        try:
            path = songs.beat_path(song_id)
        except ValueError:
            path = None
        if not path:
            self.send_json(404, {"error": "no beat"})
            return
        self.send_response(200)
        self.send_header("Content-Type", songs.BEAT_TYPES[path.suffix.lower()])
        self.send_header("Content-Length", str(path.stat().st_size))
        self.end_headers()
        with path.open("rb") as handle:
            while chunk := handle.read(1 << 20):
                self.wfile.write(chunk)

    def send_stem(self, song_id, which):
        try:
            d = stems.status(song_id)
        except ValueError:
            d = {}
        if d.get("state") != "ready":
            self.send_json(404, {"error": "還沒有分軌"})
            return
        path = stems.files(d["digest"])[which]
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(path.stat().st_size))
        self.end_headers()
        with path.open("rb") as handle:
            while chunk := handle.read(1 << 20):
                self.wfile.write(chunk)

    def same_origin(self) -> bool:
        """A request that changes something must come from this page: a page on another site can make
        the browser send one here, but it cannot make the Origin header say this server."""
        origin = self.headers.get("Origin")
        if not origin:
            return True   # not sent by a browser page (a script, curl): nothing to forge
        return urlsplit(origin).netloc == self.headers.get("Host", "")

    def local_page(self) -> bool:
        """Running commands: only this computer's own page (not through a proxy or another name), and
        only with the header the page sets, which a page elsewhere cannot add without asking first."""
        host = urlsplit("//" + self.headers.get("Host", "")).hostname or ""
        return (self.same_origin() and host in ("127.0.0.1", "localhost", "::1")
                and self.headers.get("X-HFL-Run") == "1")

    def do_PUT(self):
        if not self.same_origin():
            self.send_json(403, {"error": "不是這個頁面送來的"})
            return
        parts, query = self.route()
        try:
            if len(parts) == 3 and parts[:2] == ["api", "songs"]:
                body = self.body_json()
                if not isinstance(body.get("song"), dict):
                    raise ValueError("no song")
                status, out = songs.write(parts[2], body["song"], str(body.get("base") or ""))
                if status == "ok":
                    self.send_json(200, {"version": out})
                elif status == "missing":
                    self.send_json(404, {"error": "no such song"})
                else:
                    self.send_json(409, out)
                return
            if len(parts) == 3 and parts[:2] == ["api", "beats"]:
                name = (parse_qs(query).get("name") or [""])[0]
                songs.save_beat(parts[2], name, self.rfile, int(self.headers.get("Content-Length") or 0))
                self.send_json(200, {"ok": True})
                return
        except (ValueError, json.JSONDecodeError) as error:
            self.send_json(400, {"error": str(error)})
            return
        self.send_error(404)

    def do_POST(self):
        if not self.same_origin():
            self.send_json(403, {"error": "不是這個頁面送來的"})
            return
        parts, query = self.route()
        if len(parts) == 3 and parts[:2] == ["api", "stems"]:
            try:
                self.send_json(200, stems.start(parts[2]))
            except ValueError as error:
                self.send_json(404, {"error": str(error)})
            return
        if parts == ["api", "bundle"]:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 1_500_000_000:
                self.send_json(413, {"error": "檔案太大"})
                return
            name = (parse_qs(query).get("name") or [""])[0]
            try:
                made = songs.unbundle(self.rfile.read(length), Path(name).name.split(".")[0])
            except (ValueError, KeyError, zipfile.BadZipFile, json.JSONDecodeError) as error:
                self.send_json(400, {"error": f"這個檔案不是 highflowlab 的歌（{error}）"})
                return
            self.send_json(200, made)
            return
        if parts == ["api", "edits"]:
            # what the writer changed, to learn from: one line per edit, per song
            length = int(self.headers.get("Content-Length") or 0)
            try:
                row = json.loads(self.rfile.read(min(length, 2_000_000)).decode("utf-8"))
                song_id = str(row.get("song") or "")
                if not songs.valid_id(song_id):
                    raise ValueError("bad song id")
            except (ValueError, json.JSONDecodeError):
                self.send_response(400)
                self.end_headers()
                return
            path = songs.folder() / ".edits" / f"{song_id}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), **row}, ensure_ascii=False) + "\n")
            self.send_response(204)
            self.end_headers()
            return
        if parts == ["api", "log"]:
            # what the page saw (errors, interrupted drags), so problems on the writer's
            # own browser can be read afterwards
            length = int(self.headers.get("Content-Length") or 0)
            line = self.rfile.read(min(length, 20_000)).decode("utf-8", "replace").replace("\n", " ")
            CLIENT_LOG.parent.mkdir(parents=True, exist_ok=True)
            with CLIENT_LOG.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                                         "ua": self.headers.get("User-Agent", "")[-40:], "event": line},
                                        ensure_ascii=False) + "\n")
            self.send_response(204)
            self.end_headers()
            return
        try:
            body = self.body_json()
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"ok": False, "error": "看不懂的請求"})
            return
        if len(parts) == 4 and parts[:2] == ["api", "songs"] and parts[3] == "rename":
            try:
                self.send_json(200, songs.rename(parts[2], str(body.get("title") or "")))
            except (ValueError, OSError) as error:
                self.send_json(400, {"error": str(error)})
            return
        if parts == ["api", "songs"]:
            if not isinstance(body.get("song"), dict):
                self.send_json(400, {"error": "no song"})
                return
            self.send_json(200, songs.create(str(body.get("title") or ""), body["song"]))
            return
        if parts == ["api", "agent"]:
            out = agent.run(str(body.get("grid", "")), str(body.get("message", "")), str(body.get("lyrics", "")),
                            str(body.get("backend") or "codex"), str(body.get("selection", "")),
                            str(body.get("model") or ""), str(body.get("conv") or ""), body.get("single", True) is not False,
                            str(body.get("history") or ""), body.get("keep") is True,
                            "install" if body.get("purpose") == "install" else "")
            self.send_json(200, out)
            return
        if len(parts) == 5 and parts[:3] == ["api", "agent", "convs"] and parts[4] in ("room", "rename", "keep", "drop", "model", "account", "leave"):
            try:
                if parts[4] == "rename":
                    self.send_json(200, convs.rename(parts[3], str(body.get("name") or "")))
                    return
                if parts[4] == "account":
                    conv = convs.get(parts[3])
                    conf = agent.settings()
                    backend = str(body.get("backend") or "")
                    if backend not in conf[conv["vendor"]]:
                        raise ValueError("換帳號只能換同一家的帳號")

                    def home_of(key):
                        folder = conf[conv["vendor"]].get(key, "")
                        return folder or str(Path.home() / (".claude" if conv["vendor"] == "claude" else ".codex"))
                    self.send_json(200, convs.set_account(parts[3], backend, home_of(conv["backend"]), home_of(backend),
                                                          online=known_online(conv),
                                                          model=body.get("model") if "model" in body else None))
                    return
                if parts[4] == "leave":
                    # a page may be out of date: take it out only if the room says it is offline now
                    state = member_state(convs.get(parts[3]))
                    if state == "unknown":
                        raise RuntimeError(UNKNOWN)
                    if state == "online":
                        raise RuntimeError("它在房間裡是上線的：先讓它下線才能換廠商")
                    self.send_json(200, convs.leave_room(parts[3]))
                    return
                if parts[4] == "model":
                    conv = convs.get(parts[3])
                    home = agent.settings()[conv["vendor"]].get(conv["backend"], "")
                    home = home or str(Path.home() / (".claude" if conv["vendor"] == "claude" else ".codex"))
                    self.send_json(200, convs.set_model(parts[3], str(body.get("model") or ""), home,
                                                        online=known_online(conv)))
                    return
                if parts[4] == "keep":
                    self.send_json(200, convs.keep(parts[3]))
                    return
                if parts[4] == "drop":
                    convs.drop(parts[3])
                    self.send_json(200, {"ok": True})
                    return
                conv = convs.get(parts[3])
                here = room_bridge.room()
                if not here.get("id"):
                    raise RuntimeError("這個寫歌器沒有接著房間")
                conf = agent.settings()
                home = conf[conv["vendor"]].get(conv["backend"], "")
                home = home or str(Path.home() / (".claude" if conv["vendor"] == "claude" else ".codex"))
                taken = {m["name"] for m in here.get("members", [])}
                self.send_json(200, convs.call_into_room(parts[3], here["id"], taken, home))
            except (ValueError, OSError, RuntimeError) as error:
                self.send_json(400, {"error": str(error)})
            return
        if parts == ["api", "agent", "run"] or (len(parts) == 5 and parts[:3] == ["api", "agent", "run"] and parts[4] == "stop"):
            if not self.local_page():
                self.send_json(403, {"error": "只有這台電腦上的寫歌器頁面能執行指令"})
                return
            if len(parts) == 3:
                # only for an install conversation (a command in any other reply is never run)
                try:
                    is_install = convs.get(str(body.get("conv") or "")).get("purpose") == "install"
                except (OSError, ValueError):
                    is_install = False
                if not is_install:
                    self.send_json(403, {"error": "只有安裝本機分軌的對話能執行指令"})
                    return
            try:
                self.send_json(200, runner.stop(parts[3]) if len(parts) == 5 else runner.start(str(body.get("cmd") or "")))
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            return
        if parts == ["api", "people"]:
            try:
                self.send_json(200, people.save(body.get("person") or {}))
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            return
        if parts == ["api", "rhyme-rules"]:
            try:
                self.send_json(200, {"rules": rhymerules.save(body.get("rules"))})
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            return
        if parts == ["api", "agent", "room", "model"]:
            try:
                room_bridge.set_model(str(body.get("name") or ""), str(body.get("model") or ""))
                self.send_json(200, {"ok": True})
            except RuntimeError as error:
                self.send_json(400, {"error": str(error)})
            return
        if parts == ["api", "agent", "room"]:
            try:
                path = songs.song_path(str(body.get("song") or ""))
            except ValueError:
                self.send_json(400, {"error": "沒有開著的歌檔"})
                return
            text = (f"〔寫歌器〕{str(body.get('message', '')).strip()}\n\n"
                    f"歌檔：{path}\n")
            if str(body.get("selection", "")).strip():
                text += f"使用者選的格子（【】是選到的拍）：\n{str(body['selection']).strip()}\n"
            text += ("\n請直接改歌檔（格式見 ~/highflowlab/src/model.js 開頭的註解；用 normalizeSong 讀得懂的 JSON，"
                     "改完整個檔案原子寫回）。寫歌器頁面會自動載入，使用者可以 Ctrl+Z。"
                     f"改完在房裡 @{room_bridge.conf()['user']} 一兩句說改了什麼。")
            try:
                seq = room_bridge.send(str(body.get("name") or ""), text)
            except Exception as error:
                self.send_json(502, {"error": f"送不到房間：{error}"})
                return
            self.send_json(200, {"seq": seq})
            return
        self.send_error(404)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8130
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
