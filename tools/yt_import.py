"""Turn a YouTube video into a song file: its audio becomes the beat, its subtitles become
the lyrics laid on the beat grid, so the page can play it as karaoke.

    .venv/bin/python tools/yt_import.py <url> [--bpm N] [--offset SECONDS] [--folder DIR] [--title NAME]

Subtitles: a human-uploaded track first (zh-TW, zh-Hant, zh-HK, zh, zh-Hans, zh-CN, en, then any
other), the video's own automatic captions only when there is none. Word timings (json3 with
per-word offsets) are used when the track has them; otherwise a line's syllables are spread
evenly over the line's time.

BPM: --bpm, then "NNN BPM" in the title or description, then detected from the audio (librosa,
in the project .venv). When it cannot be told, the import stops and asks for --bpm.
Offset: the track time of a downbeat. --offset, or the phase that best fits the audio's onsets.
The grid starts at the bar of the first syllable.

The song is only ever created: a name that exists gets -2, -3 ... and nothing is overwritten.
The folder is --folder, else the usual HFL_SONGS_DIR / local.env / data/songs.
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

BEATS_PER_BAR = 4
MAX_SLOTS = 8
MANUAL_ORDER = ["zh-TW", "zh-Hant", "zh-HK", "zh", "zh-Hans", "zh-CN", "en"]
OVERLAP = 0.3                # seconds two lines may run into each other before they count as sung together
BPM_RANGE = (70.0, 180.0)
MIN_CONFIDENCE = 1.25        # on-beat onset strength over the average phase, below which BPM is not trusted

HAN = re.compile(r"[㐀-鿿豈-﫿\U00020000-\U0002ffff々〇぀-ヿ]")
WORD = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z]+)*")
SYLLABLE = re.compile(HAN.pattern + "|" + WORD.pattern)


class Stop(Exception):
    pass


# ---------- yt-dlp ----------

def ytdlp() -> str:
    for path in (ROOT / ".venv" / "bin" / "yt-dlp", Path.home() / ".local" / "bin" / "yt-dlp"):
        if path.is_file():
            return str(path)
    raise Stop("找不到 yt-dlp")


def fetch(url: str, work: Path) -> dict:
    """Download the audio as m4a into `work` and return the video's info."""
    cmd = [ytdlp(), "--quiet", "--no-warnings", "--no-playlist", "-f", "bestaudio", "-x", "--audio-format", "m4a",
           "--no-simulate", "-J", "-o", str(work / "audio.%(ext)s"), url]
    done = subprocess.run(cmd, capture_output=True, text=True)
    if done.returncode != 0:
        raise Stop("yt-dlp 失敗：" + (done.stderr.strip().splitlines() or ["?"])[-1])
    info = json.loads(done.stdout.strip().splitlines()[-1])
    if not (work / "audio.m4a").is_file():
        raise Stop("沒有下載到音檔")
    return info


def pick_subtitles(info: dict):
    """(kind, lang, url) of the best subtitle track, kind 'manual' or 'auto'; None without any."""
    def json3(tracks):
        for t in tracks or []:
            if t.get("ext") == "json3" and "tlang=" not in t.get("url", ""):
                return t["url"]
        return None

    manual = {k: v for k, v in (info.get("subtitles") or {}).items() if k != "live_chat" and json3(v)}
    for lang in MANUAL_ORDER + sorted(manual):
        if lang in manual:
            return "manual", lang, json3(manual[lang])
    auto = {k: v for k, v in (info.get("automatic_captions") or {}).items() if json3(v)}
    originals = [k for k in auto if k.endswith("-orig")]       # the language the video is spoken in, not a translation
    for lang in originals + MANUAL_ORDER:
        if lang in auto:
            return "auto", lang, json3(auto[lang])
    return None


def download_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


# ---------- subtitles → timed syllables ----------

def syllables(text: str) -> list:
    return SYLLABLE.findall(text)


def spread(tokens: list, start: float, end: float) -> list:
    """Evenly over [start, end): [(text, time)]."""
    n = len(tokens)
    step = (end - start) / n if n else 0
    return [(t, start + i * step) for i, t in enumerate(tokens)]


class Line(list):
    """One subtitle line: (syllable, seconds) in order, plus when the line starts and ends on screen."""
    start = 0.0
    end = 0.0


def parse_json3(data: dict):
    """(lines, wordwise): lines are Lines of (syllable, seconds) in order. A line that runs into the
    next one by more than OVERLAP seconds keeps its own end (two voices); otherwise it ends where
    the next begins."""
    events = [e for e in data.get("events", []) if e.get("segs") and "tStartMs" in e]
    events = [e for e in events if "".join(s.get("utf8", "") for s in e["segs"]).strip()]
    events.sort(key=lambda e: e["tStartMs"])
    wordwise = any(len(e["segs"]) > 1 and any(s.get("tOffsetMs", 0) > 0 for s in e["segs"]) for e in events)
    lines = []
    for n, event in enumerate(events):
        start = event["tStartMs"] / 1000
        end = start + event.get("dDurationMs", 0) / 1000
        if n + 1 < len(events):
            following = events[n + 1]["tStartMs"] / 1000
            if end <= start or end - following <= OVERLAP:
                end = min(end, following) if end > start else following
        if end <= start:
            end = start + 0.5
        segs = [s for s in event["segs"] if syllables(s.get("utf8", ""))]
        timed = wordwise and len(segs) > 1 and any(s.get("tOffsetMs", 0) > 0 for s in segs)
        line = []
        if timed:
            for k, seg in enumerate(segs):
                a = start + seg.get("tOffsetMs", 0) / 1000
                b = start + segs[k + 1].get("tOffsetMs", 0) / 1000 if k + 1 < len(segs) else end
                line += spread(syllables(seg["utf8"]), a, max(b, a + 0.05))
        else:
            line = spread(syllables("".join(s.get("utf8", "") for s in event["segs"])), start, end)
        if line:
            line = Line(line)
            line.start, line.end = start, end
            lines.append(line)
    return lines, wordwise and any(len(l) > 1 for l in lines)


# ---------- BPM and offset ----------

def bpm_from_text(*texts: str):
    for text in texts:
        for pat in (r"(\d{2,3}(?:\.\d+)?)\s*[Bb][Pp][Mm]", r"[Bb][Pp][Mm]\s*[:：=]?\s*(\d{2,3}(?:\.\d+)?)"):
            m = re.search(pat, text or "")
            if m and 40 <= float(m.group(1)) <= 250:
                return float(m.group(1))
    return None


def load_audio(path: Path, sr: int):
    import numpy as np
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "a.f32"
        subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", str(wav)],
                       check=True)
        return np.fromfile(wav, dtype="<f4")


def onset_envelope(path: Path, sr=22050, hop=256):
    import librosa
    y = load_audio(path, sr)
    return librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop), sr, hop


def grid_score(env, frame_s: float, bpm: float, phase: float) -> float:
    import numpy as np
    spb = 60 / bpm
    times = np.arange(phase, len(env) * frame_s, spb)
    idx = np.round(times / frame_s).astype(int)
    idx = idx[idx < len(env)]
    near = np.maximum(env[idx], np.maximum(env[np.maximum(idx - 1, 0)], env[np.minimum(idx + 1, len(env) - 1)]))
    return float(near.mean())


def best_phase(env, frame_s: float, bpm: float):
    """(phase seconds in [0, spb), score, mean score over all phases)."""
    import numpy as np
    spb = 60 / bpm
    phases = np.arange(0, spb, frame_s)
    scores = np.array([grid_score(env, frame_s, bpm, p) for p in phases])
    return float(phases[scores.argmax()]), float(scores.max()), float(scores.mean())


def detect_bpm(env, sr, hop):
    """(bpm, note) — raises Stop when the audio does not give a steady tempo."""
    import librosa
    import numpy as np
    frame_s = hop / sr
    tempo = float(np.atleast_1d(librosa.feature.tempo(onset_envelope=env, sr=sr, hop_length=hop, start_bpm=100))[0])
    note = ""
    while tempo < BPM_RANGE[0]:
        tempo *= 2
        note = "（偵測值太慢，已加倍）"
    while tempo > BPM_RANGE[1]:
        tempo /= 2
        note = "（偵測值太快，已減半）"
    candidates = np.arange(tempo - 2.5, tempo + 2.5001, 0.05)
    scored = [(best_phase(env, frame_s, b)[1], b) for b in candidates]
    bpm = max(scored)[1]
    if abs(bpm - round(bpm)) < 0.15:
        bpm = float(round(bpm))
    _, top, mean = best_phase(env, frame_s, bpm)
    confidence = top / mean if mean else 0
    if confidence < MIN_CONFIDENCE:
        raise Stop(f"偵測不出穩定的 BPM（最接近 {bpm:.1f}，信心 {confidence:.2f} < {MIN_CONFIDENCE}），請用 --bpm 給 BPM")
    return round(bpm, 2), f"信心 {confidence:.2f}{note}"


# ---------- placing syllables on the grid ----------

def pick_slots(fracs: list) -> int:
    """How many slots for one beat, given where in the beat each syllable starts (0..1)."""
    best = None
    for n in range(1, MAX_SLOTS + 1):
        taken, cost = set(), 0.0
        for f in fracs:
            slot = min(n - 1, int(f * n + 0.5))
            cost += abs(f - slot / n)
            if slot in taken:
                cost += 1.0
            taken.add(slot)
        cost += 0.04 * n                                   # finer slots must earn their keep
        if best is None or cost < best[0] - 1e-9:
            best = (cost, n)
    return best[1]


def place_layer(syls: list, offset: float, bpm: float, first_bar: int, count: int):
    """One voice on the grid: ([slots per beat], crowded, summed snap error seconds)."""
    spb = 60 / bpm
    base = first_bar * BEATS_PER_BAR
    pos = []
    for text, t in syls:
        g = max(base, math.floor((t - offset) / spb + 1e-9))
        pos.append((text, g - base, (t - offset) / spb - g))
    by_beat = {}
    for text, i, f in pos:
        by_beat.setdefault(i, []).append(f)
    slots_in = [pick_slots(by_beat[i]) if i in by_beat else 1 for i in range(count)]
    beats = [[None] * n for n in slots_in]
    crowded, error, last_at = 0, 0.0, (-1, -1)
    for text, i, f in pos:
        n = slots_in[i]
        want = (i, min(n - 1, int(f * n + 0.5)))
        at = want
        if at <= last_at:                                   # taken, or behind the previous syllable
            at = (last_at[0], last_at[1] + 1)
            while at[0] < len(beats) and at[1] >= slots_in[at[0]]:
                at = (at[0] + 1, 0)
            if at[0] >= len(beats):
                beats.append([None])
                slots_in.append(1)
        if at != want:
            crowded += 1
        beats[at[0]][at[1]] = {"t": text, "j": False}
        last_at = at
        error += abs((at[0] + at[1] / slots_in[at[0]]) - (i + f)) * spb
    return beats, crowded, error


def layers_of(lines: list) -> list:
    """Lines → voices: a line goes to the first voice that has finished singing by the time it starts."""
    ends, layers = [], []
    for line in sorted(lines, key=lambda l: l.start):
        for k, end in enumerate(ends):
            if end - line.start <= OVERLAP:
                break
        else:
            k = len(ends)
            ends.append(0.0)
            layers.append([])
        ends[k] = line.end
        layers[k].append(line)
    return layers


def place_lines(lines: list, offset: float, bpm: float):
    """Lines → (beats, startBar, crowded, mean snap error seconds, beats with two voices).
    Lines that overlap in time are separate voices; in a beat where voices all have syllables the
    first stays in `slots` and the others go to `over`; a voice alone in a beat is just `slots`."""
    spb = 60 / bpm
    syls = [s for line in lines for s in line]
    first = max(0, math.floor((min(t for _, t in syls) - offset) / spb + 1e-9))
    last = max(0, math.floor((max(t for _, t in syls) - offset) / spb + 1e-9))
    first_bar = first // BEATS_PER_BAR
    count = (last - first_bar * BEATS_PER_BAR) // BEATS_PER_BAR * BEATS_PER_BAR + BEATS_PER_BAR
    voices, crowded, error = [], 0, 0.0
    for layer in layers_of(lines):
        beats, c, e = place_layer([s for line in layer for s in line], offset, bpm, first_bar, count)
        voices.append(beats)
        crowded, error = crowded + c, error + e
    total = max(len(v) for v in voices)
    total += -total % BEATS_PER_BAR
    out, doubled = [], 0
    for i in range(total):
        filled = [v[i] for v in voices if i < len(v) and any(v[i])]
        beat = {"slots": filled[0] if filled else [None]}
        if len(filled) > 1:
            beat["over"] = [{"slots": x} for x in filled[1:]]
            doubled += 1
        out.append(beat)
    return out, first_bar, crowded, error / len(syls), doubled


def place(syls: list, offset: float, bpm: float):
    """One voice only: (beats, startBar, crowded, mean snap error seconds)."""
    line = Line(syls)
    line.start, line.end = syls[0][1], syls[-1][1]
    return place_lines([line], offset, bpm)[:4]


def fold_offset(offset: float, bpm: float, start_bar: int):
    """Keep the offset under half a bar, as the page does when it loads a song."""
    bar = 60 / bpm * BEATS_PER_BAR
    k = round(offset / bar)
    return offset - k * bar, start_bar + k


# ---------- the song ----------

def build_song(title, bpm, offset, beat_name, lines):
    beats, start_bar, crowded, error, doubled = place_lines(lines, offset, bpm)
    offset, start_bar = fold_offset(offset, bpm, start_bar)
    song = {"version": 1, "title": title, "beat": beat_name, "bpm": bpm, "offset": round(offset, 4),
            "startBar": start_bar, "cue": None, "markers": [], "rests": [], "rhymeColors": [], "singers": [],
            "beatsPerRow": 8, "beats": beats}
    return song, crowded, error, doubled


def create_files(title, song_fn, audio: Path, folder: Path):
    """Write the beat and the song under a name nobody has used; returns (id, song path, beat path)."""
    import songs
    stem = songs.BAD.sub("_", (title or "").strip()).strip(" .")[:70] or "未命名"
    song_id, n = stem, 2
    while songs.song_path(song_id).exists() or songs.beat_path(song_id):
        song_id, n = f"{stem}-{n}", n + 1
    beat = folder / "beats" / f"{song_id}{audio.suffix}"
    beat.parent.mkdir(exist_ok=True)
    shutil.copyfile(audio, beat)
    path = songs.song_path(song_id)
    songs._write(path, song_fn(beat.name))
    return song_id, path, beat


def clean_title(title) -> str:
    """The video title without its #hashtags and @mentions."""
    return re.sub(r"\s+", " ", re.sub(r"[#@][\w.]+", " ", title or "")).strip()


def run(args) -> str:
    if args.folder:
        os.environ["HFL_SONGS_DIR"] = str(Path(args.folder).expanduser())
    import songs
    folder = songs.folder()
    report = []
    with tempfile.TemporaryDirectory(prefix="yt-import-") as tmp:
        work = Path(tmp)
        info = fetch(args.url, work)
        title = args.title or clean_title(info.get("title")) or info.get("id") or "未命名"
        report.append(f"影片：{info.get('title')}（{info.get('id')}，{info.get('duration')} 秒）")

        sub = pick_subtitles(info)
        if not sub:
            raise Stop("這支影片沒有字幕（人工和自動都沒有）")
        kind, lang, url = sub
        lines, wordwise = parse_json3(download_json(url))
        syls = [s for line in lines for s in line]
        if not syls:
            raise Stop("字幕裡沒有可用的字")
        report.append(f"字幕：{'人工上傳' if kind == 'manual' else '自動字幕'} {lang}，"
                      f"{'逐字時間' if wordwise else '只有整句時間（字平均分在句內）'}")

        audio = work / "audio.m4a"
        env = None
        if args.bpm:
            bpm, bpm_from = args.bpm, "--bpm 參數"
        elif (found := bpm_from_text(info.get("title"), info.get("description"))):
            bpm, bpm_from = found, "標題或描述"
        else:
            env, sr, hop = onset_envelope(audio)
            bpm, note = detect_bpm(env, sr, hop)
            bpm_from = "自動偵測 " + note
        if args.offset is not None:
            offset, offset_from = args.offset, "--offset 參數"
        else:
            if env is None:
                env, sr, hop = onset_envelope(audio)
            offset, top, mean = best_phase(env, hop / sr, bpm)
            offset_from = f"自動對拍（最合的相位，信心 {top / mean:.2f}；第 1 拍當作一小節的開頭，大小節要自己對）"

        holder = {}

        def make(beat_name):
            holder["song"], holder["crowded"], holder["error"], holder["doubled"] = build_song(
                title, bpm, offset, beat_name, lines)
            return holder["song"]

        song_id, path, beat = create_files(title, make, audio, folder)
    song = holder["song"]
    filled = sum(1 for b in song["beats"] for voice in [b, *b.get("over", [])] for s in voice["slots"] if s)
    slot_counts = {}
    for b in song["beats"]:
        if any(b["slots"]):
            slot_counts[len(b["slots"])] = slot_counts.get(len(b["slots"]), 0) + 1
    report += [
        f"BPM：{bpm}（{bpm_from}）",
        f"offset：{song['offset']} 秒、startBar {song['startBar']}（{offset_from}）",
        f"句數：{len(lines)}　字數：{filled}　擠在同一格放不下、被推到鄰格的字：{holder['crowded']}",
        f"疊成兩層（兩句字幕時間重疊）的拍數：{holder['doubled']}",
        f"每拍小格數分佈：{dict(sorted(slot_counts.items()))}　平均離原時間 {holder['error'] * 1000:.0f} 毫秒",
        f"歌檔：{path}",
        f"beat：{beat}",
    ]
    return "\n".join(report)


def main(argv=None):
    ap = argparse.ArgumentParser(description="YouTube → highflowlab song")
    ap.add_argument("url")
    ap.add_argument("--bpm", type=float)
    ap.add_argument("--offset", type=float, help="track time (seconds) of a downbeat")
    ap.add_argument("--folder")
    ap.add_argument("--title")
    args = ap.parse_args(argv)
    venv = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    try:
        import numpy  # noqa: F401
    except ImportError:
        if venv.is_file() and Path(sys.executable).resolve() != venv.resolve():
            os.execv(str(venv), [str(venv), *sys.argv])
    try:
        print(run(args))
    except Stop as err:
        print(f"停下：{err}", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
