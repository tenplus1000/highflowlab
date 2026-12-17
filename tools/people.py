"""People songs are about: who owns a song, who sings in it. One file each, kept beside the songs
(<songs folder>/people/<id>.json), so whoever reads the songs (a person or an agent) can look them
up, and the folder can later be shared or synced with someone else's.

A person: {id, name, links: [{label, url}], rules, created, updated}
  links  where they are (YouTube, streaming pages, a site)
  rules  where their own rules live (a path or a URL), for songs that follow them
A song points at people by id: owner (the main one), others (more owners), singers[].person.
"""
from __future__ import annotations

import json
import re
import time

import songs

FIELDS = ("name", "links", "rules")


def folder():
    path = songs.folder() / "people"
    path.mkdir(parents=True, exist_ok=True)
    return path


def valid_id(pid: str) -> bool:
    return songs.valid_id(pid)


def _path(pid: str):
    if not valid_id(pid):
        raise ValueError("bad person id")
    return folder() / f"{pid}.json"


def listing() -> list:
    out = []
    for path in sorted(folder().glob("*.json")):
        try:
            out.append(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            continue
    return sorted(out, key=lambda p: (p.get("name", "").lower(), p.get("id", "")))


def clean(person: dict) -> dict:
    """Only the known fields, in their shapes: a name, links with a URL, a rules pointer."""
    name = str(person.get("name") or "").strip()[:60]
    if not name:
        raise ValueError("a person needs a name")
    links = []
    for link in person.get("links") or []:
        url = str((link or {}).get("url") or "").strip()
        if url:
            links.append({"label": str(link.get("label") or "").strip()[:40], "url": url[:500]})
    return {"name": name, "links": links[:20], "rules": str(person.get("rules") or "").strip()[:500]}


def save(person: dict) -> dict:
    """Create (no id, or an unknown one) or update (a known id). Returns the stored person."""
    fields = clean(person)
    pid = str(person.get("id") or "")
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    if pid and _path(pid).is_file():
        stored = json.loads(_path(pid).read_text(encoding="utf-8"))
    else:
        pid = free_id(fields["name"])
        stored = {"id": pid, "created": now}
    stored.update(fields, updated=now)
    tmp = _path(pid).with_suffix(".tmp")
    tmp.write_text(json.dumps(stored, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(_path(pid))
    return stored


def free_id(name: str) -> str:
    base = songs.BAD.sub("_", name).strip(" .")[:60] or "person"
    base = re.sub(r"\s+", " ", base)
    pid, n = base, 2
    while (folder() / f"{pid}.json").exists():
        pid, n = f"{base}-{n}", n + 1
    return pid
