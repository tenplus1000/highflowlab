"""Find a beat's tempo from its audio: prints {"bpm", "note"} or {"error"} as JSON.

    .venv/bin/python tools/beat_bpm.py <audio file>

Uses the same detection as the YouTube import (librosa in the project's .venv); it says so
when the audio has no steady tempo rather than guessing.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import yt_import  # noqa: E402


def main(path: str) -> dict:
    env, sr, hop = yt_import.onset_envelope(Path(path))
    try:
        bpm, note = yt_import.detect_bpm(env, sr, hop)
    except yt_import.Stop as stop:
        return {"error": str(stop).replace("請用 --bpm 給 BPM", "請自己輸入 BPM")}
    return {"bpm": bpm, "note": note}


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1]), ensure_ascii=False))
