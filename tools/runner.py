"""Commands the install helper asks for, run on this computer only when the person presses 執行.

The agent itself has no tools: it writes a command in its reply, the page shows it with a button,
and the server runs it here and keeps its output for the page to show and send back to the agent.
One command at a time; each runs in a shell from the home folder, with a time limit.
"""
from __future__ import annotations

import os
import secrets
import shutil
import subprocess
import threading
import time
from pathlib import Path

LIMIT = 2 * 60 * 60            # seconds one command may run (installs download a lot)
KEEP = 60_000                  # characters of output kept (the end of it)
HOME = Path.home()             # where commands start

_runs: dict = {}
_lock = threading.Lock()


def shell(cmd: str) -> list:
    """The command line for this system's shell (bash where there is one: the agent is told so)."""
    if os.name == "nt":
        return ["powershell", "-NoProfile", "-Command", cmd]
    sh = shutil.which("bash") or "/bin/sh"
    return [sh, "-c", cmd]


def start(cmd: str) -> dict:
    cmd = (cmd or "").strip()
    if not cmd:
        raise ValueError("沒有指令")
    with _lock:
        if any(r["done"] is False for r in _runs.values()):
            raise ValueError("上一個指令還在跑")
    rid = secrets.token_hex(6)
    proc = subprocess.Popen(shell(cmd), cwd=str(HOME), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace",
                            start_new_session=os.name != "nt")
    run = {"id": rid, "cmd": cmd, "proc": proc, "out": "", "done": False, "code": None, "started": time.time()}
    with _lock:
        _runs[rid] = run
    threading.Thread(target=_read, args=(run,), daemon=True).start()
    threading.Thread(target=_limit, args=(run,), daemon=True).start()
    return view(rid)


def _read(run: dict) -> None:
    for line in run["proc"].stdout:
        with _lock:
            run["out"] = (run["out"] + line)[-KEEP:]
    code = run["proc"].wait()
    with _lock:
        run["done"], run["code"] = True, code


def _limit(run: dict) -> None:
    try:
        run["proc"].wait(timeout=LIMIT)
    except subprocess.TimeoutExpired:
        stop(run["id"], note=f"\n（超過 {LIMIT // 60} 分鐘，停掉了）")


def stop(rid: str, note: str = "\n（按了停止）") -> dict:
    with _lock:
        run = _runs.get(rid)
    if not run:
        raise ValueError("沒有這個指令")
    if not run["done"]:
        with _lock:
            run["out"] += note
        try:
            if os.name == "nt":
                run["proc"].terminate()
            else:
                os.killpg(run["proc"].pid, 15)
        except OSError:
            pass
    return view(rid)


def view(rid: str) -> dict:
    with _lock:
        run = _runs.get(rid)
        if not run:
            raise ValueError("沒有這個指令")
        return {"id": rid, "cmd": run["cmd"], "out": run["out"], "done": run["done"], "code": run["code"],
                "seconds": round(time.time() - run["started"])}
