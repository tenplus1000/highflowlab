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
    """{id, name, members: [{name, kind, online}]}, or {} when the room server is not there."""
    c = conf()
    try:
        r = _call("GET", f"/api/rooms/{c['room']}")
    except (urllib.error.URLError, OSError, RuntimeError, ValueError):
        return {}
    return {"id": c["room"], "name": r.get("name", ""),
            "members": [{"name": m["name"], "kind": m.get("kind", ""), "online": bool(m.get("online"))}
                        for m in r.get("members", [])]}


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
