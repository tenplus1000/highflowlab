"""The writer's rhyme rules: which kinds of rhyme the playing page counts and how it names them
(src/rhymerules.js). One file beside the songs (<songs folder>/rhyme-rules.json), so every song and
every browser on this computer uses the same rules.

Stored as the page sends it: {order: [id], presets: {id: {on, label, from}}, custom: [rule]}. The
page reads it back through useRules(), which keeps only what it understands; here only the shape
and the size are checked.
"""
from __future__ import annotations

import json
import os

import songs

LIMIT = 64_000   # characters of JSON


def path():
    return songs.folder() / "rhyme-rules.json"


def load() -> dict:
    try:
        data = json.loads(path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save(rules) -> dict:
    if not isinstance(rules, dict):
        raise ValueError("rules must be an object")
    kept = {k: rules[k] for k in ("order", "presets", "custom") if k in rules}
    if not isinstance(kept.get("order", []), list) or not isinstance(kept.get("presets", {}), dict) \
            or not isinstance(kept.get("custom", []), list):
        raise ValueError("rules: order and custom are lists, presets an object")
    text = json.dumps(kept, ensure_ascii=False, indent=1)
    if len(text) > LIMIT:
        raise ValueError("too many rules")
    target = path()
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, target)
    return kept
