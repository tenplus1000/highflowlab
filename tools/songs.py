"""Songs and their beats as plain files in one folder, so the page, an editor and an agent
can all read and change the same song.

    <folder>/<id>.hfl.json        the song (what the page keeps in memory)
    <folder>/beats/<id>.<ext>     its beat track
    <folder>/.versions/<id>/<yyyymmdd-hhmm>.hfl.json   the song as it was saved, one per minute
    <folder>/.edits/<id>.jsonl    every edit made on the page (kind, bars before and after)

The folder comes from HFL_SONGS_DIR (environment, then local.env) (default: data/songs in the repo, which is
not committed). A song's version is its file's mtime and size: a write names the version it
was based on, and a write based on an older version is refused so nobody overwrites a change
they have not seen.
"""

import io
import json
import os
import re
import shutil
import tempfile
import time
import zipfile
from pathlib import Path

import agent

ROOT = Path(__file__).resolve().parent.parent
SUFFIX = ".hfl.json"
BEAT_TYPES = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".flac": "audio/flac", ".ogg": "audio/ogg",
              ".m4a": "audio/mp4", ".aac": "audio/aac", ".aif": "audio/aiff", ".aiff": "audio/aiff"}
BAD = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def folder() -> Path:
    path = Path(os.environ.get("HFL_SONGS_DIR") or agent.load_env().get("HFL_SONGS_DIR") or ROOT / "data" / "songs").expanduser()
    path.mkdir(parents=True, exist_ok=True)
    return path


def valid_id(song_id: str) -> bool:
    return bool(song_id) and len(song_id) <= 80 and not BAD.search(song_id) and song_id.strip(" .") == song_id


def song_path(song_id: str) -> Path:
    if not valid_id(song_id):
        raise ValueError("bad song id")
    return folder() / f"{song_id}{SUFFIX}"


def version(path: Path) -> str:
    st = path.stat()
    return f"{st.st_mtime_ns}-{st.st_size}"


def listing() -> list:
    out = []
    for path in folder().glob(f"*{SUFFIX}"):
        song_id = path.name[: -len(SUFFIX)]
        try:
            song = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            song = {}
        out.append({"id": song_id, "title": song.get("title") or song_id, "bpm": song.get("bpm"),
                    "beat": song.get("beat") or "", "status": song.get("status") or "",
                    "changed": path.stat().st_mtime})
    return sorted(out, key=lambda s: -s["changed"])


def read(song_id: str):
    path = song_path(song_id)
    if not path.is_file():
        return None
    return {"song": json.loads(path.read_text(encoding="utf-8")), "version": version(path)}


def _write(path: Path, song: dict) -> str:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-", suffix=SUFFIX)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(song, handle, ensure_ascii=False, indent=1)
    os.replace(tmp, path)
    return version(path)


def write(song_id: str, song: dict, base: str):
    """Save over `base`. Returns ("ok", version), ("conflict", {song, version}) or ("missing", None)."""
    path = song_path(song_id)
    if not path.is_file():
        return "missing", None          # renamed or moved away: a save never brings it back
    if version(path) != base:
        return "conflict", read(song_id)
    out = _write(path, song)
    keep_version(song_id, path)
    return "ok", out


def keep_version(song_id: str, path: Path) -> None:
    """A copy of the saved song, one per minute (later saves in the same minute replace it)."""
    folder_ = folder() / ".versions" / song_id
    folder_.mkdir(parents=True, exist_ok=True)
    target = folder_ / f"{time.strftime('%Y%m%d-%H%M')}{SUFFIX}"
    fd, tmp = tempfile.mkstemp(dir=folder_, prefix=".tmp-")
    os.close(fd)
    shutil.copyfile(path, tmp)
    os.replace(tmp, target)


def create(title: str, song: dict) -> dict:
    stem = BAD.sub("_", (title or "").strip()).strip(" .")[:70] or "未命名"
    song_id = stem
    n = 2
    while song_path(song_id).exists():
        song_id = f"{stem}-{n}"
        n += 1
    return {"id": song_id, "version": _write(song_path(song_id), song)}


def free_id(title: str, keep: str = "") -> str:
    """The name a song titled `title` gets: its title made safe, with -2, -3… when taken."""
    stem = BAD.sub("_", (title or "").strip()).strip(" .")[:70] or "未命名"
    song_id, n = stem, 2
    while song_id != keep and (song_path(song_id).exists() or beat_path(song_id)):
        song_id, n = f"{stem}-{n}", n + 1
    return song_id


def rename(song_id: str, title: str) -> dict:
    """Give a song the name of its title: the song file, its beat, its saved versions and its
    edit log all move. Returns {"id", "version"} (the same id when nothing had to move)."""
    old = song_path(song_id)
    if not old.is_file():
        raise ValueError("no such song")
    new_id = free_id(title, keep=song_id)
    if new_id == song_id:
        return {"id": song_id, "version": version(old)}
    beat = beat_path(song_id)
    os.replace(old, song_path(new_id))
    if beat:
        os.replace(beat, beat.with_name(f"{new_id}{beat.suffix}"))
    for sub, suffix in ((".versions", ""), (".edits", ".jsonl")):
        src = folder() / sub / f"{song_id}{suffix}"
        if src.exists() and not (folder() / sub / f"{new_id}{suffix}").exists():
            os.replace(src, folder() / sub / f"{new_id}{suffix}")
    return {"id": new_id, "version": version(song_path(new_id))}


def beat_path(song_id: str):
    if not valid_id(song_id):
        raise ValueError("bad song id")
    for path in (folder() / "beats").glob(f"{glob_escape(song_id)}.*"):
        if path.suffix.lower() in BEAT_TYPES:
            return path
    return None


def glob_escape(text: str) -> str:
    return re.sub(r"([\[\]*?])", r"[\1]", text)


def save_beat(song_id: str, name: str, stream, length: int) -> Path:
    ext = Path(name).suffix.lower()
    if ext not in BEAT_TYPES:
        raise ValueError("not an audio file")
    beats = folder() / "beats"
    beats.mkdir(exist_ok=True)
    old = beat_path(song_id)
    fd, tmp = tempfile.mkstemp(dir=beats, prefix=".tmp-")
    with os.fdopen(fd, "wb") as handle:
        left = length
        while left > 0:
            chunk = stream.read(min(left, 1 << 20))
            if not chunk:
                break
            handle.write(chunk)
            left -= len(chunk)
    target = beats / f"{song_id}{ext}"
    os.replace(tmp, target)
    if old and old != target:
        old.unlink(missing_ok=True)
    return target


# ---------- a song and its beat in one file ----------
# A .hfl is a zip: song.hfl.json, plus beat.<ext> when the song has a beat. Anyone with the file
# gets the words, the grid and the music together.

def bundle(song_id: str) -> bytes:
    found = read(song_id)
    if not found:
        raise ValueError("no such song")
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("song.hfl.json", json.dumps(found["song"], ensure_ascii=False, indent=1), zipfile.ZIP_DEFLATED)
        beat = beat_path(song_id)
        if beat:
            z.write(beat, f"beat{beat.suffix.lower()}", zipfile.ZIP_STORED)   # audio does not shrink
    return out.getvalue()


def unbundle(data: bytes, fallback_title: str = "") -> dict:
    """A .hfl → a new song (never over one); returns {"id", "version", "beat": bool}."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        if "song.hfl.json" not in names:
            raise ValueError("not a highflowlab file")
        song = json.loads(z.read("song.hfl.json").decode("utf-8"))
        if not isinstance(song, dict):
            raise ValueError("not a highflowlab file")
        made = create(str(song.get("title") or fallback_title), song)
        beats = [n for n in names if n.startswith("beat.") and Path(n).suffix.lower() in BEAT_TYPES]
        if beats:
            info = z.getinfo(beats[0])
            with z.open(beats[0]) as stream:
                named = str(song.get("beat") or "")
                name = named if Path(named).suffix.lower() == Path(beats[0]).suffix.lower() else beats[0]
                save_beat(made["id"], name, stream, info.file_size)
        made["beat"] = bool(beats)
        return made
