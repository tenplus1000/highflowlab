![highflowlab — Rap theory, on a grid.](assets/cover.png)

# highflowlab

English · [繁體中文](README.zh-TW.md)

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
- Merge beats (J): pick beats next to each other in a bar and they become one cell, their slots spread
  evenly over all of them (2 + 3 slots → 5 across two beats), which puts syllables off the beat; J on a
  merged cell splits it again
- The magic number: pick beats, press M and type how many syllables each gets (442); when there is
  one digit per beat and they add up to the syllables, the beats are regrouped exactly
- Mark who sings: add singers (name and colour), pick one and sweep over beats; each beat shows
  its singer as a coloured strip
- Merge another file of the same track (a collaborator's, or another take): beats only one side
  has are filled in, the same words count once, and where both sing different words the beat
  shows two voices; in the beat editor either voice can become the main one or be dropped
- Mark rhymes: pick a group (as many as you need) and sweep over syllables; a run of syllables
  in a row is one multi-syllable rhyme, and a syllable can sit in several groups. Saved with the song
- While playing, the marked rhymes pop up beside the rows the way rap shows count them: 「雙押 ×3」
  jumps to ×4 the next time the group lands (once its first syllable is sung), named by what it
  does where the marks show it (句首, 跳押, 句內, 連韻, 隔句; a bar counts as a line), plus triplet
  runs (三連音, two beats or more). The dock sits on the right and folds into one square while
  playing, the counts stacking under it
- Rhyme rules (押法 in the dock): the 26 kinds rap shows count, from 單押 to 八押, where in the line
  (句首, 句中, 句尾, 句內, 首尾), how a rhyme links to the last one (連韻, 跳押, 隔句, 隔 N 句, 跨句接押,
  同拍位), how four line ends fall (AAAA, AABB, ABAB, ABBA) and triplets. The first rule that fits
  names a rhyme; switch any off, rename it, show it only from a given count, reorder, or add your
  own (syllables, place, link, lines apart, from which count, the name shown). Kept for every song
  in `<folder>/rhyme-rules.json`
- Lines (分句 in the dock): the rhyme rules go by lines, a bar each until you cut one. Press a
  syllable to end a line after it (or to take away the line end a bar line gives), set a stretch
  to lines of 2, 4 or 8 beats, and see a pause as a hint. Line ends are kept on the syllables, so
  they move with the words and do not change with how many beats a row shows; a bar of rests is
  no line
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

**Hand a song on as one file.** 下載一包 saves a `.hfl`: a zip holding `song.hfl.json` and the
beat (`beat.<ext>`). 開啟檔案 opens a `.hfl` (or a bare `.hfl.json`) as a new song, beat
included; the song that was open is never written over.

Every edit made on the page is also logged next to the songs, in `<folder>/.edits/<name>.jsonl`:
what kind of edit (typing, a magic number and its digits, a syllable stepped, the agent…), the
beats it changed, and the bars around them before and after. And each save keeps a copy of the
song in `<folder>/.versions/<name>/` (one per minute). Both stay on this machine; they are there
to learn from later.

Opened from a plain static server, the page keeps the song in the browser instead
(localStorage / IndexedDB); the first time it reaches `tools/serve.py`, that song moves into a
file. Page errors and interrupted drags are logged to `data/client-log.jsonl`.

## The writing agent (optional)

The Agent button (or the dot left of the rows) opens a window you can drag anywhere. Whatever
beats are picked go along with the message. The picker lists who can answer:

- **Your own accounts**, each with the models it can use (▾): Claude and Codex logins listed in
  `local.env`; only the ones signed in on this computer show. One turn reads the grid and
  rewrites bars. Codex gets no tools and none of your own Codex setup (see Systems below);
  Claude runs with no tools, no MCP servers and no settings.
- **Members of the room** (agent-rooms on this machine): an agent with its own context gets the
  message in the room, edits the song file itself, and its answer shows up in the window.

**單次** ticked: every message is answered once, with nothing remembered. Unticked: the agent
remembers the conversation; it is not saved until you press **存成對話** (then it is listed
under the conversation button and can be picked up later). Leaving one that is not saved asks
whether to save or drop it. A saved conversation can be called into the room (**叫進房間**): it
becomes a member, woken there with the same account.

Accounts and the rest, all optional, in a `local.env` in the repo root (not committed). Accounts
are `name=folder` separated by `:` (`;` on Windows, like PATH; an empty folder is the program's
default, `~/.claude` or `~/.codex`); the names are yours:

```
HFL_CLAUDE_HOMES=main=:work=/path/to/another/claude/config
HFL_CODEX_HOMES=mycodex=/path/to/.codex
HFL_CODEX_MODEL=   HFL_CLAUDE_MODEL=sonnet   HFL_AGENT_TIMEOUT=300
HFL_ROOMS_URL=http://127.0.0.1:8775   HFL_ROOM=R28   HFL_ROOMS_USER=alex
```

Each call is logged to `data/agent-log.jsonl`.

## Systems

Linux, WSL, macOS and Windows. Needs Python 3.10+ (standard library only) and a browser; the
agent needs the `claude` and/or `codex` command line programs, found on PATH or in the usual
install places (`~/.local/bin`, Homebrew, npm and bun global folders).

- **Logins**: a Claude account counts as signed in when its folder has `.credentials.json`, or on
  macOS when the Keychain has its "Claude Code-credentials" item (Claude Code keeps it there).
  A Codex account counts with `auth.json`. A Codex login kept in the system keyring
  (`cli_auth_credentials_store`) is not offered: the page runs Codex in a private home, where only
  a login file can follow; switch that account to file storage to use it here.
- **Codex is kept away from your own setup** (your AGENTS.md, hooks, rules, MCP servers, history,
  memories, skills) and given no tools. On Linux and WSL with bubblewrap installed
  (`apt install bubblewrap`) it runs in a namespace holding only the system, codex itself and the
  login files. Elsewhere (macOS, Windows, or no bubblewrap) it runs with a private Codex home in a
  temporary folder holding only the login files, an empty working folder, your config and rules
  ignored, every tool off, and Codex's own read-only sandbox; a login it refreshes and a
  conversation's thread are written back to your account (never over a newer login another turn
  wrote meanwhile). Run for real on Linux/WSL, both with and without bubblewrap; macOS and Windows
  have not been run on a real machine: their branches (Keychain logins, `;` account lists,
  `.venv\Scripts`, copying where links are not allowed) are covered by tests that pretend.
- **Python virtual env** (YouTube import, tempo detection, rhyme baseline): `.venv/bin/...` on
  Linux/macOS, `.venv\Scripts\...exe` on Windows; the server and the import look in the right one.

## Stems: beat and vocals

A song marked demo or later (the audio is shown as 歌曲) gets a 分軌 button beside its volume:
pressed once, the audio is split into two stems, beat and vocals, each with its own level. Open
plays the stems, closed plays the original; switching while playing carries on from the same
moment. The stems are kept beside the songs (`<songs>/stems/<sha256 of the audio>/`), so the same
audio is split once whatever the song is called.

- **Where it is split**: a cloud service by default, Phonon's vocal/instrumental separation
  (`HFL_STEMS_URL`; empty turns the cloud off). Only the audio of the song you pressed 分軌 on is
  uploaded; WAV and MP3 go as they are, other formats are turned into WAV first (needs `ffmpeg`).
  The service takes up to 10 minutes of audio.
- **A local model**: `audio-separator` with the Mel-Band RoFormer vocals model, in its own Python
  environment under `HFL_STEMS_HOME` (`~/.highflowlab/stems`). When the cloud cannot finish and
  a local model is installed, it splits the song instead; `HFL_STEMS_PREFER=local` uses it first.
- **Installing it**: when the cloud cannot finish, the page offers 讓 AI 幫我安裝本機分軌模型. It
  opens a new agent conversation (with the account picked in the agent window) holding a prepared
  request, which you read and send yourself. The agent has no tools: each command it wants is shown
  with a 執行 button and runs on this computer only when you press it (from this computer's own
  page: requests from other sites, or through another host name, are refused); the output goes back
  to the agent, which gives the next step.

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
node --test tests/*.test.js
```
