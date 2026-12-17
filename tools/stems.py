"""A song split into two stems, beat (instrumental) and vocals, for practising over it.

Asked for once, when the writer presses 分軌; kept beside the songs (<songs>/stems/<sha256 of the
audio>/beat.wav, vocals.wav), so the same audio is never split twice, whatever the song is called.

Where it is split:
  cloud  a separation service (HFL_STEMS_URL; Phonon's by default). The audio is uploaded there.
  local  a model on this computer: audio-separator in its own environment under HFL_STEMS_HOME
         (~/.highflowlab/stems by default), set up with the page's install helper.
The cloud goes first unless HFL_STEMS_PREFER=local; when it cannot finish and a local model is
installed, the local model splits it instead.

States (status()): none, working, ready, failed {reason: cloud|local|input, error}.
A cloud job's id is written down as soon as it exists: after a restart the same job is asked about
again, never sent twice.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from urllib.parse import quote

import accounts
import songs

CLOUD_URL = "https://worzpro.worz.io:8443/phonon/api/"
MODEL = "vocals_mel_band_roformer.ckpt"
CLOUD_TYPES = {".wav", ".mp3"}
CLOUD_WAIT = 20 * 60          # seconds a cloud job may take, queue included
LOCAL_WAIT = 60 * 60
META = {"schema_version": "phonon.v1", "instrument_id": "audio.source-separation", "mode": "vocal-specialist",
        "parameters": {"output_configuration": "vocals-instrumental", "output_format": "wav_s16"}}

_jobs: dict = {}              # digest -> {"state": "working"|"failed", ...}
_lock = threading.Lock()
_digests: dict = {}           # (path, size, mtime) -> sha256


def cloud_url() -> str:
    url = os.environ.get("HFL_STEMS_URL", CLOUD_URL).strip()
    return url + ("" if not url or url.endswith("/") else "/")


def home() -> Path:
    return Path(os.environ.get("HFL_STEMS_HOME") or Path.home() / ".highflowlab" / "stems").expanduser()


def local_program() -> Path:
    return accounts.venv_program(home(), "audio-separator")


def local_ready() -> bool:
    return local_program().exists()


def setup() -> dict:
    """What the install helper is told: where the local model goes, and how this page will call it."""
    return {"home": str(home()), "program": str(local_program()), "model": MODEL,
            "models": str(home() / "models"), "installed": local_ready()}


def digest(path: Path) -> str:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key not in _digests:
        h = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                h.update(chunk)
        _digests[key] = h.hexdigest()
    return _digests[key]


def cache(d: str) -> Path:
    return songs.folder() / "stems" / d


def files(d: str) -> dict:
    return {"beat": cache(d) / "beat.wav", "vocals": cache(d) / "vocals.wav"}


def _audio(song_id: str) -> Path:
    path = songs.beat_path(song_id)
    if not path:
        raise ValueError("這首還沒有音檔")
    return path


def status(song_id: str) -> dict:
    path = _audio(song_id)
    d = digest(path)
    if all(p.exists() for p in files(d).values()):
        meta = {}
        try:
            meta = json.loads((cache(d) / "meta.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        return {"state": "ready", "via": meta.get("via", ""), "digest": d}
    with _lock:
        job = dict(_jobs.get(d) or {})
    if job:
        return {**job, "digest": d}
    if (cache(d) / "job.json").exists():   # a cloud job from before a restart: go on asking about it
        return start(song_id)
    return {"state": "none", "digest": d, "local": local_ready()}


def start(song_id: str) -> dict:
    path = _audio(song_id)
    d = digest(path)
    if all(p.exists() for p in files(d).values()):
        return status(song_id)
    with _lock:
        if (_jobs.get(d) or {}).get("state") == "working":
            return {**_jobs[d], "digest": d}
        _jobs[d] = {"state": "working", "since": time.time()}
    threading.Thread(target=_split, args=(path, d), daemon=True).start()
    return {"state": "working", "digest": d}


def _set(d: str, **job):
    with _lock:
        _jobs[d] = job


def _split(path: Path, d: str) -> None:
    order = ["local", "cloud"] if os.environ.get("HFL_STEMS_PREFER") == "local" else ["cloud", "local"]
    errors = {}
    for way in order:
        if way == "cloud" and not cloud_url():
            continue
        if way == "local" and not local_ready():
            continue
        try:
            (_cloud if way == "cloud" else _local)(path, d)
            (cache(d) / "meta.json").write_text(json.dumps({"via": way, "model": MODEL if way == "local" else "cloud",
                                                            "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                                                            "source": path.name}, ensure_ascii=False), encoding="utf-8")
            with _lock:
                _jobs.pop(d, None)
            return
        except InputError as error:
            _set(d, state="failed", reason="input", error=str(error))
            return
        except Exception as error:   # noqa: BLE001 - any way of failing means: try the next way, then say why
            errors[way] = str(error)[:300]
    reason = "cloud" if "cloud" in errors else "local"
    _set(d, state="failed", reason=reason, error="；".join(f"{k}: {v}" for k, v in errors.items()) or "沒有可用的分軌方式",
         local=local_ready())


class InputError(Exception):
    """The audio itself cannot be split (too long, unreadable): trying elsewhere will not help."""


def _store(d: str, beat: bytes | Path, vocals: bytes | Path) -> None:
    out = cache(d)
    out.mkdir(parents=True, exist_ok=True)
    for name, data in (("beat", beat), ("vocals", vocals)):
        tmp = out / f".{name}.tmp"
        if isinstance(data, Path):
            shutil.copyfile(data, tmp)
        else:
            tmp.write_bytes(data)
        tmp.replace(out / f"{name}.wav")


# ---------- cloud ----------

def _http(method: str, path: str, body: bytes | None = None, headers: dict | None = None, timeout: float = 60):
    req = urllib.request.Request(cloud_url() + "v1/" + path, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            err = json.loads(raw).get("error") or {}
        except (ValueError, AttributeError):
            err = {}
        message = err.get("message") or f"HTTP {error.code}"
        if err.get("category") == "validation" or err.get("code") == "invalid_input":
            raise InputError(message) from error
        raise RuntimeError(message) from error


def _multipart(wav: Path) -> tuple[bytes, dict]:
    bd = uuid.uuid4().hex
    kind = "audio/mpeg" if wav.suffix.lower() == ".mp3" else "audio/wav"
    body = (f"--{bd}\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n{json.dumps(META)}\r\n"
            f"--{bd}\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"song{wav.suffix.lower()}\"\r\n"
            f"Content-Type: {kind}\r\n\r\n").encode() + wav.read_bytes() + f"\r\n--{bd}--\r\n".encode()
    return body, {"Content-Type": f"multipart/form-data; boundary={bd}"}


def _for_cloud(path: Path, tmp: Path) -> Path:
    """The service takes WAV and MP3; anything else is turned into WAV first (ffmpeg)."""
    if path.suffix.lower() in CLOUD_TYPES:
        return path
    ffmpeg = accounts.find_program("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(f"雲端只收 WAV、MP3；轉 {path.suffix} 需要 ffmpeg")
    out = tmp / "song.wav"
    subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(path), str(out)], check=True, timeout=300)
    return out


def _cloud(path: Path, d: str) -> None:
    job_file = cache(d) / "job.json"
    job_id = ""
    try:
        job_id = json.loads(job_file.read_text(encoding="utf-8")).get("job_id", "")
    except (OSError, ValueError):
        pass
    if not job_id:
        with tempfile.TemporaryDirectory(prefix="hfl-stems-") as tmp:
            body, headers = _multipart(_for_cloud(path, Path(tmp)))
            _, raw = _http("POST", "jobs/validate", body, headers)
            check = json.loads(raw)
            if not check.get("valid", True):
                raise InputError(json.dumps(check, ensure_ascii=False)[:200])
            _, raw = _http("POST", "jobs", body, headers, timeout=300)   # sent once: a lost answer is not resent
        job_id = json.loads(raw)["job_id"]
        job_file.parent.mkdir(parents=True, exist_ok=True)
        job_file.write_text(json.dumps({"job_id": job_id, "at": time.time()}), encoding="utf-8")
    where = "jobs/" + quote(job_id, safe="")
    started = time.time()
    while True:
        try:
            _, raw = _http("GET", where, timeout=35)
            state = json.loads(raw)
        except (urllib.error.URLError, TimeoutError, OSError):
            state = {"status": "queued"}   # a lost answer while asking: ask the same job again
        if state.get("status") == "done":
            break
        if state.get("status") not in ("queued", "running"):
            job_file.unlink(missing_ok=True)
            raise RuntimeError(_job_error(state))
        if time.time() - started > CLOUD_WAIT:
            raise RuntimeError("雲端太久沒有做完")   # job.json stays: asking again later picks it up
        time.sleep(2)
    stems = {}
    for art in state["result"]["result"]["artifacts"]:
        role = art.get("output_id")
        if role not in ("vocals", "instrumental"):
            continue
        _, data = _http("GET", "artifacts/" + quote(art["artifact_id"], safe=""), timeout=300)
        if len(data) != art.get("byte_size", len(data)) or hashlib.sha256(data).hexdigest() != art.get("sha256", hashlib.sha256(data).hexdigest()):
            raise RuntimeError(f"下載的 {role} 不完整")
        stems[role] = data
    if set(stems) != {"vocals", "instrumental"}:
        raise RuntimeError("雲端沒有給齊兩軌")
    _store(d, stems["instrumental"], stems["vocals"])
    job_file.unlink(missing_ok=True)
    try:
        _http("DELETE", where + "/artifacts", timeout=30)   # what is kept here need not stay there
    except Exception:   # noqa: BLE001 - cleaning up there is a courtesy; the stems are already here
        pass


def _job_error(state: dict) -> str:
    err = state.get("error") or {}
    if isinstance(err, dict):
        inner = (err.get("envelope") or {}).get("error") or err.get("error") or err
        if isinstance(inner, dict):
            return str(inner.get("message") or inner.get("code") or state.get("status"))
    return str(err or state.get("status"))


# ---------- local ----------

def _local(path: Path, d: str) -> None:
    with tempfile.TemporaryDirectory(prefix="hfl-stems-") as tmp:
        cmd = [str(local_program()), str(path), "--model_filename", MODEL, "--model_file_dir", str(home() / "models"),
               "--output_dir", tmp, "--output_format", "WAV"]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=LOCAL_WAIT)
        if result.returncode:
            raise RuntimeError((result.stderr or result.stdout).strip()[-300:] or "本機分軌失敗")
        made = list(Path(tmp).glob("*.wav"))
        vocals = [p for p in made if "(vocals)" in p.name.lower()]
        beat = [p for p in made if "(instrumental)" in p.name.lower()]
        if not (vocals and beat):
            raise RuntimeError(f"本機分軌沒有產生兩軌（{', '.join(p.name for p in made) or '沒有檔案'}）")
        _store(d, beat[0], vocals[0])
