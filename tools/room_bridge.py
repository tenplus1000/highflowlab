"""Talk to an agent that already has context, through the agent-rooms server on this machine:
the page's message goes into a room as the writer, @-ing that member, and the member's answers
come back from the room's history. The member edits the song file itself; the page picks the
file up as it does any change.

local.env (optional):
    HFL_ROOMS_URL=http://127.0.0.1:8775    HFL_ROOM=R28    HFL_ROOMS_USER=alex   (default: ROOMS_USER_ID, else user)
"""

import json
import os
import urllib.error
import urllib.parse
import urllib.request

import agent


def conf() -> dict:
    env = agent.load_env()
    return {"url": env.get("HFL_ROOMS_URL", "http://127.0.0.1:8775"), "room": env.get("HFL_ROOM", "R28"),
            "user": env.get("HFL_ROOMS_USER") or os.environ.get("ROOMS_USER_ID", "").strip() or "user"}


def _call(method: str, path: str, **params):
    c = conf()
    params["as"] = c["user"]
    url = c["url"] + path
    data = None
    if method == "GET":
        url += "?" + urllib.parse.urlencode(params)
    else:
        data = json.dumps(params, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    if not payload.get("ok"):
        raise RuntimeError(payload.get("error") or "房間核心回錯誤")
    return payload["result"]


def room() -> dict:
    """{id, name, members: [{name, kind, online, account, model, background}]}, or {} when the room server
    is not there. account is the room tool's name for the login; model "" is that login's default;
    background: the room runs it (its model can be changed from here), not a window someone opened."""
    c = conf()
    try:
        r = _call("GET", f"/api/rooms/{c['room']}")
    except (urllib.error.URLError, OSError, RuntimeError, ValueError):
        return {}
    return {"id": c["room"], "name": r.get("name", ""),
            "members": [{"name": m["name"], "kind": m.get("kind", ""), "online": bool(m.get("online")),
                         "account": m.get("account", ""), "model": m.get("model") or "",
                         "background": bool(m.get("background"))}
                        for m in r.get("members", [])]}


def set_model(name: str, model: str) -> None:
    """Change a background member's model (next turn on); "" goes back to its login's default."""
    import subprocess
    from convs import ROOM_BIN
    out = subprocess.run([str(ROOM_BIN), "model", name, model or "default", "--user", "--room", conf()["room"]],
                         capture_output=True, text=True, timeout=60)
    if out.returncode:
        raise RuntimeError((out.stderr or out.stdout or "換不了模型").strip()[-300:])


def send(name: str, text: str) -> int:
    """Post as the writer, @-ing `name`; returns the post's seq."""
    c = conf()
    out = _call("POST", f"/api/rooms/{c['room']}/post", text=f"@{name} {text}", via="寫歌器頁面")
    return int(out.get("seq") or 0)


def replies(name: str, since: int) -> list:
    """Posts by `name` after seq `since`: [{seq, at, text}]."""
    c = conf()
    events = _call("GET", f"/api/rooms/{c['room']}/history", since=since, limit=200)
    return [{"seq": e["seq"], "at": e["at"], "text": e["text"]}
            for e in events if e.get("type") == "post" and e.get("from_name") == name and e["seq"] > since]
