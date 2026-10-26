# highflowlab

**學院派饒舌寫歌器 — rap theory, on a grid.**

Write a verse the way it is actually rapped: every beat is a cell, every cell is split into
the slots you choose, and every syllable sits in one slot. Load your beat, line up beat 1,
and the grid lights up as it plays, so the same page is your notebook and your karaoke.

## What works now

- Rows of 4, 8 or 16 beats; bars alternate colour, cells get deeper as they fill
- Split any beat into 1–8 slots; leave slots empty for rests
- Type syllables per beat: Han characters count one each, Latin words one each
  (split with `-`, e.g. `Ex-plain`), bopomofo up to its tone mark is one, `_` is a rest
- Metronome and your own beat on one clock; drag the waveform to set where beat 1 lands
- Playback highlights the syllable you are hearing
- While playing, a thin bar stays at the top: stop, where you are, and the section labels to jump to
- Mark who sings: add singers (name and colour), pick one and sweep over beats; each beat shows
  its singer as a coloured strip
- Merge another file of the same track (a collaborator's, or another take): beats only one side
  has are filled in, the same words count once, and where both sing different words the beat
  shows two voices; in the beat editor either voice can become the main one or be dropped
- Mark rhymes: pick a group (as many as you need) and sweep over syllables; a run of syllables
  in a row is one multi-syllable rhyme, and a syllable can sit in several groups. Saved with the song
- Export the bar-per-line draft; save / open songs as `.hfl.json`

## Run it

No build step. Serve the folder and open it:

```sh
python3 tools/serve.py 8130
# then open http://127.0.0.1:8130
```

Each song is a file the server keeps: `<folder>/<name>.hfl.json`, its beat in
`<folder>/beats/`. The page writes every change to the file and loads the file again when
something else changes it (an editor, a script, an agent), with Ctrl+Z to go back. The folder
is `data/songs/` unless `local.env` says otherwise:

```
HFL_SONGS_DIR=/path/to/your/songs
```

Opened from a plain static server, the page keeps the song in the browser instead
(localStorage / IndexedDB); the first time it reaches `tools/serve.py`, that song moves into a
file. Page errors and interrupted drags are logged to `data/client-log.jsonl`.

## The writing agent (optional)

`tools/serve.py` also runs a small agent: paste a draft or type an instruction, and one
Codex CLI turn reads the grid and rewrites the bars it should. Codex runs inside bubblewrap
with every tool off. Turn it on with a `local.env` in the repo root (not committed):

```
HFL_CODEX_HOME=/path/to/a/codex/home   # a logged-in Codex home
HFL_CODEX_MODEL=                        # optional
HFL_CODEX_TIMEOUT=300                   # optional, seconds
```

Each call is logged to `data/agent-log.jsonl`.

## Import a song from YouTube

Audio and subtitles become a new song file you can play as karaoke and then fix by hand:

```sh
.venv/bin/python tools/yt_import.py <url> [--bpm N] [--offset seconds] [--folder path] [--title name]
```

Hand-made subtitles are preferred over automatic ones; word timing is used when the subtitles
have it, otherwise each line's syllables are spread over the line. BPM comes from `--bpm`, the
title or description, or detection (it stops and asks when detection is unsure). It never
overwrites a song: a taken name gets `-2`.

## Rhyme baseline

How far a dictionary gets on the rhymes you marked, with no model: pypinyin looks up each
syllable's final, and every pair in the same group is checked.

```sh
python3 -m venv .venv && .venv/bin/pip install pypinyin
.venv/bin/python tools/rhyme_baseline.py <song.hfl.json>
```

## Test

```sh
node --test tests/
```
