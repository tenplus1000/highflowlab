"""Saved agent conversations: one turn after another with the same Claude session or Codex thread.

A conversation is data/agent-convs/<id>.json:
    {id, name, backend, vendor, model, session, cwd, created, updated, room: null | {id, member}, kept}
`kept` false: a conversation going on that was not saved by the writer (not listed; dropped or saved
when the writer leaves it). Files without `kept` were saved.
`session` is the Claude session id or the Codex thread id once the first turn has run.

Handing a conversation to the room (call_into_room) is one `room adopt` as the writer: the room
tool writes its own settings for waking it (account, folder, model), joins it as that session and
marks it online. The account is named the way the room tool names that folder (room_account()).
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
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


def create(backend: str, vendor: str, model: str, name: str, kept: bool = True) -> dict:
    cid = secrets.token_hex(6)
    cwd = DIR / cid
    cwd.mkdir(parents=True, exist_ok=True)
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    return save({"id": cid, "name": name, "backend": backend, "vendor": vendor, "model": model or "",
                 "session": "", "cwd": str(cwd), "created": now, "updated": now, "room": None,
                 "kept": kept})


def after_turn(cid: str, session: str, model: str) -> dict | None:
    """Record a finished turn on the conversation as it is now: saving or dropping it while the
    model was answering stands (a dropped one stays dropped: None)."""
    try:
        conv = get(cid)
    except (OSError, ValueError):
        return None
    conv["session"] = session
    conv["model"] = model
    return save(conv)


def _readopt(conv: dict, account: str, model: str, online: bool) -> str:
    """Run `room adopt` again (new account or model). Adopting marks it online, so one that was
    offline is marked offline again, as itself. Returns what went wrong after the change itself
    succeeded ("" when nothing did): the caller saves the change and tells the page."""
    out = subprocess.run([str(ROOM_BIN), "adopt", conv["session"], "--user", "--room", conv["room"]["id"],
                          "--account", account, *(["--model", model] if model else [])],
                         capture_output=True, text=True, timeout=60)
    if out.returncode:
        raise RuntimeError((out.stderr or out.stdout or "房間沒有接受").strip()[-300:])
    if not online:
        off = subprocess.run([str(ROOM_BIN), "off", conv["room"]["member"], "--session", conv["session"]],
                             capture_output=True, text=True, timeout=30)
        if off.returncode:
            return ("換好了，但沒能把它標回下線，它現在在房間裡是上線的（"
                    + (off.stderr or off.stdout or "").strip()[-200:] + "）")
    return ""


def set_model(cid: str, model: str, home: str, online: bool = True) -> dict:
    """Change the model a conversation answers with; one in the room is re-adopted with it, so the
    room wakes it with the new model."""
    conv = get(cid)
    warning = _readopt(conv, room_account(conv["vendor"], home), model, online) if conv.get("room") else ""
    conv["model"] = model
    return dict(save(conv), warning=warning) if warning else save(conv)


def page_account(vendor: str, room_name: str, homes: dict) -> str:
    """This page's key for the login the room tool calls room_name (matched by folder); "" if none."""
    for key, folder in homes.items():
        try:
            if room_account(vendor, folder) == room_name:
                return key
        except RuntimeError:
            continue
    return ""


def copy_session(conv: dict, old_home: str, new_home: str) -> None:
    """Make the conversation resumable from another login of the same vendor: Claude keeps it under
    <home>/projects/<folder>/<id>.jsonl, Codex under <home>/sessions/<y>/<m>/<d>/rollout-…<id>.jsonl."""
    old, new, sid = Path(old_home), Path(new_home), conv["session"]
    if not sid or os.path.realpath(old) == os.path.realpath(new):
        return
    pattern = f"projects/*/{sid}.jsonl" if conv["vendor"] == "claude" else f"sessions/*/*/*/*{sid}.jsonl"
    found = list(old.glob(pattern))
    if not found and not list(new.glob(pattern)):
        raise RuntimeError("這個對話的紀錄不在原本的帳號資料夾裡，換不了帳號")
    for f in found:
        dest = new / f.relative_to(old)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists() and os.path.samefile(f, dest):
            continue   # the two logins share the folder (a link): nothing to copy
        shutil.copy2(f, dest)
        extra = f.parent / sid                     # Claude keeps tool outputs beside it
        if extra.is_dir():
            shutil.copytree(extra, dest.parent / sid, dirs_exist_ok=True)


def set_account(cid: str, backend: str, old_home: str, new_home: str, online: bool = True,
                model: str | None = None) -> dict:
    """Go on with the same conversation under another login of the same vendor; one in the room is
    re-adopted with that account (the room refuses while it is answering)."""
    conv = get(cid)
    copy_session(conv, old_home, new_home)
    if model is not None:   # the model the page showed beside that account
        conv["model"] = model
    warning = _readopt(conv, room_account(conv["vendor"], new_home), conv.get("model") or "", online) \
        if conv.get("room") else ""
    conv["backend"] = backend
    return dict(save(conv), warning=warning) if warning else save(conv)


def leave_room(cid: str) -> dict:
    """Take it out of the room (it is offline): it becomes a conversation of this page again."""
    conv = get(cid)
    if conv.get("room"):
        out = subprocess.run([str(ROOM_BIN), "move", conv["room"]["member"], "none", "--session", conv["session"]],
                             capture_output=True, text=True, timeout=30)
        if out.returncode:
            raise RuntimeError((out.stderr or out.stdout or "移不出房間").strip()[-300:])
        conv["room"] = None
    return save(conv)


def keep(cid: str) -> dict:
    conv = get(cid)
    conv["kept"] = True
    return save(conv)


def drop(cid: str) -> None:
    """Forget a conversation the writer did not save (a saved one is never dropped this way)."""
    conv = get(cid)
    if conv.get("kept", True):
        raise ValueError("這個對話已經存了")
    _path(cid).unlink(missing_ok=True)
    shutil.rmtree(DIR / cid, ignore_errors=True)


def rename(cid: str, name: str) -> dict:
    conv = get(cid)
    conv["name"] = (name or "").strip()[:40] or conv["name"]
    return save(conv)


def room_account(vendor: str, home: str) -> str:
    """The room tool's name for this account folder (its ROOMS_CLAUDE_HOMES / ROOMS_CODEX_HOMES)."""
    key = "ROOMS_CLAUDE_HOMES" if vendor == "claude" else "ROOMS_CODEX_HOMES"
    listed = os.environ.get(key, "")
    env_file = ROOM_BIN.parent.parent / "local.env"
    if not listed and env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith(key + "="):
                listed = line.split("=", 1)[1].strip().strip('"')
    default = "~/.claude" if vendor == "claude" else "~/.codex"
    want = os.path.realpath(os.path.expanduser(home or default))
    for entry in (listed or default).split(os.pathsep):   # like PATH: ";" on Windows (drive letters)
        name, _, path = entry.strip().partition("=") if "=" in entry else ("", "", entry.strip())
        path = os.path.expanduser(path)
        if path and os.path.realpath(path) == want:
            return name or os.path.basename(path)
    raise RuntimeError(f"房間工具沒有設定這個帳號資料夾（{want}），叫不進房間")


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
    name = member_name(conv, taken)
    # the room tool's own command: writes its settings, joins as that conversation, marks it online
    cmd = [str(ROOM_BIN), "adopt", conv["session"], "--user", "--room", room_id,
           "--account", room_account(conv["vendor"], home), "--name", name]
    if conv.get("model"):
        cmd += ["--model", conv["model"]]
    if conv["vendor"] == "claude" and conv.get("cwd"):
        cmd += ["--cwd", conv["cwd"]]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if out.returncode:
        raise RuntimeError((out.stderr or out.stdout or "進不了房間").strip()[-300:])
    conv["room"] = {"id": room_id, "member": name}
    conv["kept"] = True
    return save(conv)


def forget_rooms_left(members: set) -> None:
    """A conversation whose member is no longer in the room (moved out elsewhere) is out of the room again."""
    for conv in listing():
        if conv.get("room") and conv["room"].get("member") not in members:
            conv["room"] = None
            save(conv)
