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
- Export the bar-per-line draft; save / open songs as `.hfl.json`

## Run it

No build step. Serve the folder and open it:

```sh
python3 tools/serve.py 8130
# then open http://127.0.0.1:8130
```

Songs and the last beat are kept in your browser (localStorage / IndexedDB).

## Test

```sh
node --test tests/
```
