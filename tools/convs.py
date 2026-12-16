"""Saved agent conversations: one turn after another with the same Claude session or Codex thread.

A conversation is data/agent-convs/<id>.json:
    {id, name, backend, vendor, model, session, cwd, created, updated, room: null | {id, member}}
`session` is the Claude session id or the Codex thread id once the first turn has run.

Handing a conversation to the room (call_into_room) follows the room tool's own way of waking a
background member (asked of its maintainer, 2026-12-17): a member file saying which account,
folder and model to resume it with, then `room join` as that session. Those member files are the
room tool's internal format, so everything about them lives in room_member_file() and nowhere else.
"""
from __future__ import annotations

import json
import re
import secrets
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIR = ROOT / "data" / "agent-convs"
ROOM_STATE = Path.home() / ".local" / "state" / "agent-rooms"
ROOM_BIN = Path.home() / "agent-rooms" / "bin" / "room"


def _path(cid: str) -> Path:
    if not re.fullmatch(r"[a-z0-9]{6,32}", cid or ""):
        raise ValueError("bad conversation id")
    return DIR / f"{cid}.json"


def listing() -> list:
    """Newest first."""
    out = []
    for f in DIR.glob("*.json") if DIR.is_dir() else []:
        try:
            out.append(json.loads(f.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            continue
    out.sort(key=lambda c: c.get("updated", ""), reverse=True)
    return out


def get(cid: str) -> dict:
    return json.loads(_path(cid).read_text(encoding="utf-8"))


def save(conv: dict) -> dict:
    DIR.mkdir(parents=True, exist_ok=True)
    conv["updated"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    path = _path(conv["id"])
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(conv, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)
    return conv


def name_from(text: str) -> str:
    """A short name from the first message: its first line, at most 16 characters."""
    line = (text or "").strip().splitlines()[0] if (text or "").strip() else "對話"
    line = re.sub(r"\s+", " ", line)
    return line[:16] + ("…" if len(line) > 16 else "")


def create(backend: str, vendor: str, model: str, name: str) -> dict:
    cid = secrets.token_hex(6)
    cwd = DIR / cid
    cwd.mkdir(parents=True, exist_ok=True)
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    return save({"id": cid, "name": name, "backend": backend, "vendor": vendor, "model": model or "",
                 "session": "", "cwd": str(cwd), "created": now, "updated": now, "room": None})


def rename(cid: str, name: str) -> dict:
    conv = get(cid)
    conv["name"] = (name or "").strip()[:40] or conv["name"]
    return save(conv)


def room_member_file(conv: dict, home: str) -> Path:
    """Write the room tool's background-member file for this conversation (its internal format)."""
    if conv["vendor"] == "claude":
        path = ROOM_STATE / "claude-members" / f"{conv['session']}.json"
        body = {"account": conv["backend"], "home": home, "cwd": conv["cwd"], "model": conv.get("model") or None,
                "effort": None, "mode": "auto", "started": True}
    else:
        path = ROOM_STATE / "codex-members" / f"{conv['session']}.json"
        body = {"account": conv["backend"], "home": home, "model": conv.get("model") or None, "effort": None}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(body, ensure_ascii=False, indent=1), encoding="utf-8")
    return path


def saved_on_disk(conv: dict, home: str) -> bool:
    """Whether the conversation the room would resume is really on disk under that account."""
    sid = conv.get("session") or ""
    if not sid:
        return False
    if conv["vendor"] == "claude":
        return any((Path(home) / "projects").glob(f"*/{sid}.jsonl"))
    return any((Path(home) / "sessions").glob(f"*/*/*/*{sid}.jsonl"))


def member_name(conv: dict, taken: set) -> str:
    """A room name for it: the conversation's name, letters and digits only, made unique in the room."""
    base = re.sub(r"[^\w]+", "", conv["name"])[:10] or "hfl對話"   # letters and digits only: easy to @
    name, n = base, 2
    while name in taken:
        name, n = f"{base}{n}", n + 1
    return name


def call_into_room(cid: str, room_id: str, taken: set, home: str) -> dict:
    """Make this conversation a member of the room; afterwards the room wakes it with its account."""
    conv = get(cid)
    if not conv.get("session"):
        raise ValueError("這個對話還沒聊過，先送一句再叫進房間")
    if conv.get("room"):
        return conv
    if not saved_on_disk(conv, home):
        raise RuntimeError("這個對話的紀錄沒有存到帳號資料夾裡，房間接不回來，所以沒有叫進房間（對話還在，可以繼續聊）")
    room_member_file(conv, home)
    name = member_name(conv, taken)
    out = subprocess.run([str(ROOM_BIN), "join", room_id, "--kind", conv["vendor"], "--name", name,
                          "--session", conv["session"]], capture_output=True, text=True, timeout=30)
    if out.returncode:
        raise RuntimeError((out.stderr or out.stdout or "進不了房間").strip()[-300:])
    # marked online by someone else (here: the writer): a Codex member with no window is woken only then,
    # and a conversation that was in a room before and went offline comes back online
    on = subprocess.run([str(ROOM_BIN), "on", name, "--user", "--room", room_id], capture_output=True, text=True, timeout=30)
    if on.returncode:
        raise RuntimeError((on.stderr or on.stdout or "標不了線上").strip()[-300:])
    conv["room"] = {"id": room_id, "member": name}
    return save(conv)


def forget_rooms_left(members: set) -> None:
    """A conversation whose member is no longer in the room (moved out elsewhere) is out of the room again."""
    for conv in listing():
        if conv.get("room") and conv["room"].get("member") not in members:
            conv["room"] = None
            save(conv)
