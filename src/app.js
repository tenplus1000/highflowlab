import {
  newSong, normalizeSong, emptyBeat, locate, beatStart, songEnd, bpmFromName, trackBars, withBars, coverTrack,
  toFourBeatDraft, BEATS_PER_BAR, ROW_CHOICES, secPerBeat, restAt, addRest, removeRest,
  addMarker, renameMarker, removeMarker, insertBeats, moveMarker, stepSyllable, sectionEnd, filledCount, MARKER_PRESETS, parseDraft, importDraft, segments,
  gridText, applyAgent, beatToText, beatFromText, selectionText, SLOT_CHOICES, minSlots, setSlotCount, keepRhymes, rhymeMembers, toggleLineEnd, setLines, moveRhymeGroup, setSinger, mergeSongs, shiftSlots, regroupBeats, STATUSES, audioKind, foldStatus, removeBeats, mergeBeats, splitBeat, spanOf, headOf,
} from './model.js';
import { Transport } from './audio.js';
import { Water } from './water.js';
import { WaveView, SNAPS } from './wave.js';
import { Grid, Editor, rhymeColor, rhymeName, RHYME_PALETTE_ROWS, singerColor } from './grid.js';
import { RhymePop } from './rhymepop.js';
import { useRules, savedRules } from './rhymerules.js';
import { openRules } from './rulesui.js';
import { loadSong, saveSong, saveBeat, loadBeat, download } from './store.js';
import { SongFiles } from './files.js';
import { makeMixer } from './mixer.js';

const $ = (s) => document.querySelector(s);

const browserSong = loadSong();
let song = browserSong || newSong({ bpm: 90, bars: 8 });

const files = new SongFiles({
  onGone: () => toast('這首歌的檔案改名或移走了，沒有存：從「歌曲」清單重新打開它'),
  onRemote: (remote, { conflict }) => {
    // the file changed under us: take it, and keep what was on screen one Ctrl+Z away
    noteEdit(conflict ? 'conflict' : 'file-changed');
    past.push(JSON.stringify(song));
    future.length = 0;
    song = normalizeSong(remote);
    followTitle();
    if (transport.buffer) song = coverTrack(song, trackBars(song, transport.buffer.duration));
    editedBeat = null;
    closeEditor();
    syncControls();
    changed(true, false);
    flushEdit();
    syncUndo();
    toast(conflict ? '檔案在你改的同時也被改了：先載入檔案的版本，Ctrl+Z 回到你的' : '檔案有更新，已載入（Ctrl+Z 退回）');
  },
});

const transport = new Transport();
const water = new Water($('#water'), $('#grid'));

let selection = null;   // [fromBeat, toBeat] in track beats

$('#wave').addEventListener('dragstart', (e) => e.preventDefault());

// Errors and interrupted drags go to the local server's log, so they can be looked at afterwards.
function report(kind, detail = {}) {
  try { navigator.sendBeacon('/api/log', JSON.stringify({ kind, ...detail })); } catch { /* no server */ }
}
window.addEventListener('error', (e) => report('error', { msg: e.message, at: `${e.filename}:${e.lineno}` }));
window.addEventListener('unhandledrejection', (e) => report('rejection', { msg: String(e.reason) }));
document.addEventListener('dragstart', (e) => report('native-drag', { on: e.target.className || e.target.nodeName, blocked: e.defaultPrevented }), true);
const wave = new WaveView($('#wave'), {
  onSelect: (sel) => {
    selection = sel;
    syncSelection();
  },
  onCue: (trackBeat) => setCue(trackBeat),
  onMarker: (beat, action, clientX) => {
    if (action === 'edit') {
      const r = $('#wave').getBoundingClientRect();
      openMarker(beat, { left: clientX - 10, right: clientX + 10, top: r.top, bottom: r.top + 22, width: 20 });
    } else setCue(beat);
  },
  onMoveMarker: (from, to) => moveLabel(from, to),
});

const grid = new Grid($('#grid'), {
  onTrace: (kind, detail) => report(kind, detail),
  onTap: (x, y, s) => water.drop(x, y, s),
  onSelect: (i, e) => {
    // cutting lines: Shift-clicks pick a stretch in pairs, its start, then its end
    if (grid.split && e.shiftKey) {
      // a start only counts while the pick it made is still the pick (anything else that changes
      // the pick makes a new one)
      if (splitFrom?.pick !== picked) { picked = new Set([i]); splitFrom = { at: i, pick: picked }; }
      else {
        const from = splitFrom.at;
        picked = new Set();
        for (let k = Math.min(from, i); k <= Math.max(from, i); k++) if (grid.cells[k]) picked.add(k);
        splitFrom = null;
      }
      anchor = i;
      syncPicked();
      return;
    }
    if (e.shiftKey && anchor !== null) {
      picked = new Set();
      for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) if (grid.cells[k]) picked.add(k);
      closeEditor();
    } else if (e.ctrlKey || e.metaKey) {
      if (picked.has(i)) picked.delete(i); else picked.add(i);
      anchor = i;
      closeEditor();
    } else if (editor.isOpen && editor.i === i) {
      // a click on the open beat closes it; one right after it opened (the end of a quick
      // double or triple click) leaves it open
      if (performance.now() - (editor.openedAt || 0) > 700) { closeEditor(); grid.select(i); }
    } else {
      picked = new Set([i]);
      anchor = i;
      closeEditor();
      grid.select(i);
      setCue(gridToTrack(i));
    }
    syncPicked();
  },
  onCue: (i) => setCue(gridToTrack(i)),
  // a quick double click or a right click opens the beat; clicking again later only picks it,
  // so tapping along while the song plays never opens anything
  // a right click or a double click opens the beat; a right click on the open one closes it
  onOpen: (i, how) => {
    if (how === 'context' && editor.isOpen && editor.i === i) { closeEditor(); grid.select(i); return; }
    picked = new Set([i]);
    anchor = i;
    syncPicked();
    openEditor(i);
  },
  onMarker: (beat, action, el) => {
    if (action === 'edit') openMarker(beat, el.getBoundingClientRect());
    else setCue(beat);
  },
  onDrop: (from, to, x, y, fromLayer = null, toLayer = null) => {
    if (fromLayer !== null || toLayer !== null) {
      // a line of words trades places with another: main line or second voice, same beat or not
      remember('swap-lines', { from, to, fromLayer, toLayer });
      swapLines(from, fromLayer, to, toLayer);
      changed();
      water.drop(x, y, 1);
      return;
    }
    remember('move-cells');
    if (picked.size > 1 && picked.has(from)) {
      // move the picked cells together, keeping their spacing; they land over whatever is there
      const d = to - from;
      const list = [...picked].sort((a, b) => a - b);
      if (list[0] + d < 0 || list[list.length - 1] + d >= song.beats.length) { toast('搬過去會超出整首的範圍'); past.pop(); syncUndo(); return; }
      const moving = list.map((k) => song.beats[k]);
      for (const k of list) song.beats[k] = emptyBeat();
      list.forEach((k, n) => { song.beats[k + d] = moving[n]; });
      // section labels standing on moved cells go with them
      const lead = song.startBar * BEATS_PER_BAR;
      const going = song.markers.filter((m) => picked.has(Math.floor(m.beat - lead)));
      for (const m of going) song = removeMarker(song, m.beat);
      for (const m of going) song = addMarker(song, m.beat + d, m.name);
      picked = new Set(list.map((k) => k + d));
      closeEditor();
      changed();
      syncPicked();
    } else {
      const moved = song.beats[from];
      song.beats[from] = song.beats[to];
      song.beats[to] = moved;
      grid.update(from);
      grid.update(to);
      picked = new Set([to]);
      anchor = to;
      syncPicked();
      changed(false);
    }
    water.drop(x, y, 1);
  },
  onMoveMarker: (from, i, x, y) => {
    if (moveLabel(from, gridToTrack(i))) water.drop(x, y, 1);
  },
  onUnrest: (from) => {
    remember('unrest');
    song = removeRest(song, from);
    changed();
  },
  onPaint: (i, k, value, phase) => {
    if (phase === 'end') { changed(false); return true; }
    const tok = song.beats[i].slots[k];
    const had = tok.r || [];
    const r = value.mode === 'clear' ? []
      : value.mode === 'remove' ? had.filter((g) => g !== value.g)
        : had.includes(value.g) ? had : [...had, value.g];
    if (r.length === had.length && r.every((g, n) => g === had[n])) return false;
    if (phase === 'start') remember('rhyme');
    const slots = song.beats[i].slots.slice();
    const { r: _, ...next } = tok;      // everything else on the syllable stays (its line end)
    if (r.length) next.r = r;
    slots[k] = next;
    song.beats[i] = { ...song.beats[i], slots };
    return true;
  },
  // the eyedropper: a syllable's group becomes the one being marked (pressing it again with a
  // syllable in several groups goes round them)
  onPickGroup: (groups) => {
    if (!groups.length) { toast('這個字還沒有組'); return; }
    const k = groups.indexOf(grid.paint === 'pick' ? lastPicked : grid.paint);
    const g = groups[(k + 1) % groups.length];
    lastPicked = g;
    setPaint(g);
    toast(`吸到 ${rhymeName(g)} 組${groups.length > 1 ? `（這個字在 ${groups.map(rhymeName).join('、')} 組，再吸一次換下一組）` : ''}`);
  },
  // cutting lines: a press on a syllable cuts the line after it, or joins it to the next
  onSplit: (i, k) => {
    remember('lines');
    song = toggleLineEnd(song, i, k);
    grid.song = song;
    grid.update(i);
    changed(false);
  },
  onSing: (i, value, phase) => {
    if (phase === 'end') { changed(false); return true; }
    if ((song.beats[i].by ?? null) === value) return false;
    if (phase === 'start') remember('singer');
    song = setSinger(song, [i], value);
    grid.song = song;
    return true;
  },
});

const editor = new Editor($('#editor'), {
  onChange: (i, beat) => {
    if (editedBeat !== i) { remember('type'); editedBeat = i; }
    song.beats[i] = { ...song.beats[i], slots: keepRhymes(song.beats[i], beat).slots };
    grid.update(i);
    changed(false);
  },
  onMove: (to) => {
    const dir = to < editor.i ? -1 : 1;
    let i = to;
    while (i >= 0 && i < song.beats.length && restAt(song, Math.floor(i / BEATS_PER_BAR))) i += dir;
    if (i < 0) return;
    if (i >= song.beats.length) {
      song = withBars(song, song.beats.length / BEATS_PER_BAR + 1);
      renderGrid();
      syncControls();
    }
    picked = new Set([i]);
    anchor = i;
    syncPicked();
    openEditor(i);
    const r = grid.cellEl(i).getBoundingClientRect();
    if (r.bottom > window.innerHeight - 160 || r.top < 80) {
      window.scrollBy({ top: r.top - window.innerHeight / 3, behavior: 'smooth' });
      setTimeout(() => editor.isOpen && editor.place(grid.cellEl(i)), 350);
    }
  },
  onStep: (i, dir) => stepWord(i, dir),
  onSpace: () => (transport.playing ? stop() : play()),
  onClose: () => {
    const i = editor.i;
    closeEditor();
    if (picked.has(i)) grid.select(i);   // stays picked: arrows and digits keep working
  },
  onInsert: (i, n, mode) => {
    const next = insertBeats(song, i + 1, n, mode);
    if (!next) {
      const end = sectionEnd(song, i);
      let room = 0;
      while (end - room > i && !filledCount(song.beats[end - room])) room++;
      toast(room ? `這一段結尾只剩 ${room} 拍空的，插不下 ${n} 拍；改用「整首往後推」` : '這一段結尾沒有空拍可以推；改用「整首往後推」');
      return;
    }
    remember('insert-beats', { n, mode });
    song = next;
    syncControls();
    changed();
    openEditor(i);
    toast(`${beatName(gridToTrack(i))}後面插了 ${n} 拍${mode === 'song' ? '，整首往後推' : '，推到段落尾'}`);
  },
});

// ---------- picking cells ----------

let picked = new Set();
let anchor = null;

function pickOne(i) {
  picked = new Set([i]);
  anchor = i;
  grid.select(i);
  syncPicked();
  setCue(gridToTrack(i));
  const r = grid.cellEl(i).getBoundingClientRect();
  if (r.bottom > window.innerHeight - 60 || r.top < 80) window.scrollBy({ top: r.top - window.innerHeight / 3, behavior: 'smooth' });
}

// Copied cells keep their spacing: [{ d: beats after the first, beat }]
let clip = null;

// A merged cell is picked by its first beat; the beats it covers come along with it.
function withCovered(list) {
  const out = new Set();
  for (const k of list) for (let n = 0; n < spanOf(song, k); n++) out.add(k + n);
  return [...out].sort((a, b) => a - b);
}

function copyPicked(cut) {
  const list = withCovered([...picked]);
  clip = list.map((k) => ({ d: k - list[0], beat: JSON.parse(JSON.stringify(song.beats[k])) }));
  if (cut) {
    remember('cut');
    for (const k of list) song.beats[k] = emptyBeat();
    changed();
  }
  toast(`${cut ? '剪下' : '複製'} ${list.length} 格，選一格後按 Ctrl+V 貼上`);
}

// Paste so the first copied cell lands on the first picked cell; it covers what is there.
function pasteCells() {
  if (!clip) { toast('還沒有複製格子：先選格子按 Ctrl+C'); return; }
  const at = Math.min(...picked);
  const span = clip[clip.length - 1].d;
  if (at + span >= song.beats.length) { toast('貼過去會超出整首的範圍'); return; }
  for (const c of clip) {
    if (restAt(song, Math.floor((at + c.d) / BEATS_PER_BAR))) { toast('貼的範圍碰到無人聲的小節，先取消無人聲或換個位置'); return; }
  }
  remember('paste');
  for (const c of clip) song.beats[at + c.d] = JSON.parse(JSON.stringify(c.beat));
  picked = new Set(clip.filter((c) => headOf(song, at + c.d) === at + c.d).map((c) => at + c.d));
  anchor = at;
  closeEditor();
  changed();
  syncPicked();
  toast(`貼上 ${clip.length} 格（${beatName(gridToTrack(at))}起）`);
}

function stepWord(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= song.beats.length || restAt(song, Math.floor(j / BEATS_PER_BAR))) { toast('那一邊沒有可以站的拍'); return; }
  const next = stepSyllable(song, i, dir);
  if (!next) { toast('這一拍沒有字可以移'); return; }
  remember('step-syllable', { dir });
  const reopen = editor.isOpen;
  song = next;
  grid.song = song;   // the grid draws from the song object it was given
  grid.update(i);
  grid.update(j);
  changed(false);
  if (reopen) openEditor(i);
}

// Slide syllables one slot along: the picked stretch, from the one picked cell to the end,
// or the whole song when nothing is picked.
function slide(dir) {
  const list = [...picked].sort((a, b) => a - b);
  const from = list.length ? list[0] : 0;
  const to = list.length > 1 ? list[list.length - 1] : song.beats.length - 1;
  const next = shiftSlots(song, from, to, dir);
  if (!next) { toast(dir > 0 ? '最後一格有字（或會跑進無人聲的小節），沒辦法再往後' : '第一格有字（或會跑進無人聲的小節），沒辦法再往前'); return; }
  remember('slide', { dir });
  song = next;
  changed();
  const where = list.length > 1 ? `選的 ${list.length} 格` : list.length ? `${beatName(gridToTrack(from))}以後` : '整首';
  toast(`${where}的字往${dir > 0 ? '後' : '前'}一個字格（Ctrl+Z 可復原）`);
}
$('#slide-back').addEventListener('click', () => slide(-1));

// The magic number: pick beats, type how many syllables each gets (442). One digit per beat and
// a sum equal to the syllables make the layout exact, so the program does it.
const magic = $('#magic');
const magicInput = $('#magic-input');

function openMagic() {
  const list = [...picked].sort((a, b) => a - b);
  if (!list.length) { toast('先選要重排的格子（Shift 點選一段）'); return; }
  closeEditor();
  magicInput.value = '';
  magic.hidden = false;
  const r = grid.cellEl(list[0]).getBoundingClientRect();
  const w = magic.offsetWidth;
  const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
  magic.style.left = `${left + window.scrollX}px`;
  magic.style.top = `${r.bottom + window.scrollY + 14}px`;
  magic.style.setProperty('--arrow', `${Math.min(Math.max(r.left + r.width / 2 - left, 20), w - 20)}px`);
  syncMagic();
  magicInput.focus({ preventScroll: true });
}

function syncMagic() {
  const list = [...picked].sort((a, b) => a - b);
  const words = list.reduce((n, i) => n + song.beats[i].slots.filter(Boolean).length, 0);
  const digits = magicInput.value.replace(/\D/g, '');
  const sum = [...digits].reduce((n, d) => n + Number(d), 0);
  const hint = $('#magic-hint');
  const ok = digits.length === list.length && sum === words;
  hint.className = `magic-hint${digits ? (ok ? ' good' : ' bad') : ''}`;
  hint.textContent = `選了 ${list.length} 格、${words} 個字 · 打了 ${digits.length} 位、加起來 ${sum}${ok ? ' · Enter 重排' : ''}`;
}

function applyMagic() {
  const list = [...picked].sort((a, b) => a - b);
  const counts = [...magicInput.value.replace(/\D/g, '')].map(Number);
  const r = regroupBeats(song, list, counts);
  if (r.error) { toast(`沒有改：${r.error}`); syncMagic(); return; }
  remember('magic', { digits: counts.join(''), beats: list });
  song = r.song;
  magic.hidden = true;
  changed();
  toast(`照 ${counts.join('')} 重排了 ${list.length} 格（Ctrl+Z 可復原）`);
}

magicInput.addEventListener('input', syncMagic);
magicInput.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') { e.preventDefault(); applyMagic(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); magic.hidden = true; }
});
$('#magic-open').addEventListener('click', openMagic);
document.addEventListener('pointerdown', (e) => {
  if (!magic.hidden && !e.target.closest('#magic, #magic-open, #dock')) magic.hidden = true;
});
$('#slide-on').addEventListener('click', () => slide(1));

// Take the picked beats out and pull what follows forward (in this section, or the whole song).
function cutBeats(mode) {
  const list = [...picked].sort((a, b) => a - b);
  const r = removeBeats(song, list, mode);
  if (r.error) { toast(r.error); return; }
  remember('remove-beats', { n: list.length, mode });
  song = r.song;
  picked = new Set([Math.min(list[0], song.beats.length - 1)]);
  anchor = list[0];
  closeEditor();
  syncControls();
  changed();
  syncPicked();
  const bars = Math.floor(list.length / BEATS_PER_BAR);
  toast(mode === 'song'
    ? `刪了 ${list.length} 格，後面整首往前${bars ? ` ${bars} 小節` : ''}${list.length % BEATS_PER_BAR ? `（不滿一小節的 ${list.length % BEATS_PER_BAR} 格在這段尾巴補空拍）` : ''}`
    : `刪了 ${list.length} 格，這段後面的往前補，段落尾補了 ${list.length} 格空拍`);
}
$('#cut-section').addEventListener('click', () => cutBeats('section'));

// Merge the picked beats into one cell (slots spread evenly over them), or split a merged one.
function toggleMerge() {
  const list = [...picked].sort((a, b) => a - b);
  if (!list.length) { toast('先選格子：Shift 點選要合併的幾拍'); return; }
  if (list.length === 1 && spanOf(song, list[0]) > 1) {
    const r = splitBeat(song, list[0]);
    remember('split-beat', { beat: list[0] });
    song = r.song;
    closeEditor();
    changed();
    toast(r.even ? '拆開了，每拍字格一樣多' : '拆開了；字格沒辦法平均分，照時間先後分回各拍');
    return;
  }
  const r = mergeBeats(song, list);
  if (r.error) { toast(r.error); return; }
  remember('merge-beats', { beats: list });
  song = r.song;
  picked = new Set([list[0]]);
  anchor = list[0];
  closeEditor();
  changed();
  syncPicked();
  toast(`合併 ${spanOf(song, list[0])} 拍成一格，${song.beats[list[0]].slots.length} 個字格平均分（再選這格按 J 可拆開）`);
}
$('#merge-beats').addEventListener('click', toggleMerge);

// The words of one line (a beat's main line, layer null, or one of its other voices) trade
// places with another line's. Who sings stays with the line's place.
function swapLines(a, la, b, lb) {
  const get = (i, l) => (l === null ? song.beats[i].slots : song.beats[i].over[l].slots);
  const put = (i, l, slots) => {
    const beat = song.beats[i];
    if (l === null) { song.beats[i] = { ...beat, slots: slots.length ? slots : [null] }; return; }
    const over = beat.over.slice();
    over[l] = { ...over[l], slots: slots.length ? slots : [null] };
    song.beats[i] = { ...beat, over };
  };
  const x = get(a, la);
  const y = get(b, lb);
  put(a, la, y);
  put(b, lb, x);
}

// Main line and second voice change places on the picked beats.
function flipLayers() {
  const list = [...picked].filter((i) => song.beats[i]?.over?.length);
  if (!list.length) { toast('選的格子沒有第二層（按 O 加一層）'); return; }
  remember('flip-layers', { beats: list });
  for (const i of list) swapLines(i, null, i, 0);
  changed();
  toast(`${list.length} 格上下層對調了`);
}
$('#flip-layers').addEventListener('click', flipLayers);

// A second voice on the picked beats: each gets an empty layer (in the singer being marked, if
// any). With one beat picked, its box opens on the new layer, ready to type.
function addLayer() {
  const list = [...picked].filter((i) => grid.cells[i]).sort((a, b) => a - b);
  if (!list.length) { toast('先選要疊聲音的格子'); return; }
  remember('add-layer', { beats: list });
  for (const i of list) {
    const beat = song.beats[i];
    song.beats[i] = { ...beat, over: [...(beat.over || []), { slots: [null], ...(Number.isInteger(grid.sing) ? { by: grid.sing } : {}) }] };
  }
  changed();
  if (list.length === 1) {
    openEditor(list[0]);
    const inputs = document.querySelectorAll('#editor .ev-input');
    inputs[inputs.length - 1]?.focus();
  } else {
    toast(`${list.length} 格各加了一層，打開格子就能打第二層的字`);
  }
}
$('#add-layer').addEventListener('click', addLayer);
$('#cut-song').addEventListener('click', () => cutBeats('song'));

function moveLabel(from, to) {
  if (to === from) { changed(); return false; }
  remember('move-label');
  song = moveMarker(song, from, to);
  changed();
  toast(`段落標籤移到${beatName(to)}`);
  return true;
}

function syncPicked() {
  grid.setPicked(picked);
  placeDot();
  syncSelectionNote();
  $('#pick-count').textContent = picked.size ? `選了 ${picked.size} 格` : '';
  $('#pick-clear').disabled = !picked.size;
  $('#cut-section').disabled = !picked.size;
  $('#cut-song').disabled = !picked.size;
}

function pickAll() {
  picked = new Set(grid.cells.map((el, i) => (el ? i : -1)).filter((i) => i >= 0));
  closeEditor();
  syncPicked();
}

function clearPicked() {
  const list = [...picked].filter((k) => song.beats[k] && song.beats[k].slots.some(Boolean));
  if (!list.length) return;
  remember('clear');
  for (const k of list) { song.beats[k] = emptyBeat(); grid.update(k); }
  closeEditor();
  changed(false);
  syncPicked();
  toast(`清掉 ${list.length} 格`);
}

// ---------- undo ----------
// Every change to the song is undoable: a snapshot is kept before it.

const past = [];
const future = [];
let editedBeat = null;     // typing into one beat counts as one change

// ---------- the edit log ----------
// Every change goes to the local server as one line: what kind of edit, and the bars it touched
// before and after (<songs folder>/.edits/<song>.jsonl), to learn from later. A change is logged when the
// next one starts or a moment after it ends, so typing into a beat is one entry.

let logged = null;        // the song as last logged (JSON of what edits can change)
let pendingEdit = null;   // { kind, extra } of the change being made
let editTimer = 0;
const editState = (x) => JSON.stringify({ beats: x.beats, markers: x.markers, rests: x.rests, singers: x.singers, startBar: x.startBar });

function noteEdit(kind, extra) {
  flushEdit();
  pendingEdit = { kind, extra };
}

function flushEdit() {
  clearTimeout(editTimer);
  const edit = pendingEdit;
  pendingEdit = null;
  if (!files.on || logged === null) { logged = editState(song); return; }
  const now = editState(song);
  if (now === logged) return;
  const before = JSON.parse(logged);
  logged = now;
  const lead = song.startBar || 0;
  const changedBeats = [];
  const n = Math.max(before.beats.length, song.beats.length);
  for (let i = 0; i < n; i++) {
    if (JSON.stringify(before.beats[i]) !== JSON.stringify(song.beats[i])) changedBeats.push(i);
  }
  // the bars touched, with one bar of context each side, as the grid text a model would read
  const bars = [...new Set(changedBeats.map((i) => Math.floor(i / BEATS_PER_BAR)))];
  const around = [...new Set(bars.flatMap((b) => [b - 1, b, b + 1]))].filter((b) => b >= 0).sort((a, b) => a - b);
  const text = (x) => around.map((b) => {
    const beats = [];
    for (let k = 0; k < BEATS_PER_BAR; k++) {
      const beat = x.beats[b * BEATS_PER_BAR + k];
      beats.push(beat && beat.slots.some(Boolean) ? beatToText(beat) : '_');
    }
    return `${lead + b + 1}: ${beats.join(' | ')}`;
  }).join('\n');
  const row = {
    song: files.id,
    kind: edit?.kind || 'other',
    ...(edit?.extra ? { extra: edit.extra } : {}),
    bars: bars.map((b) => lead + b + 1),
    beats: changedBeats.map((i) => ({ i, before: before.beats[i] || null, after: song.beats[i] || null })),
    before_text: text(before),
    after_text: text(song),
    ...(JSON.stringify(before.markers) !== JSON.stringify(song.markers) ? { markers: { before: before.markers, after: song.markers } } : {}),
    ...(JSON.stringify(before.rests) !== JSON.stringify(song.rests) ? { rests: { before: before.rests, after: song.rests } } : {}),
    ...(JSON.stringify(before.singers) !== JSON.stringify(song.singers) ? { singers: { before: before.singers, after: song.singers } } : {}),
  };
  if (!changedBeats.length && !row.markers && !row.rests && !row.singers) return;   // only colours or the like
  try {
    navigator.sendBeacon('/api/edits', new Blob([JSON.stringify(row)], { type: 'application/json' }));
  } catch { /* no server */ }
}

function remember(kind = 'edit', extra = null) {
  noteEdit(kind, extra);
  const snap = JSON.stringify(song);
  if (past[past.length - 1] !== snap) past.push(snap);
  if (past.length > 200) past.shift();
  future.length = 0;
  syncUndo();
}

function undo() {
  if (!past.length) return;
  noteEdit('undo');
  future.push(JSON.stringify(song));
  restore(past.pop());
  toast('已復原');
}

function redo() {
  if (!future.length) return;
  noteEdit('redo');
  past.push(JSON.stringify(song));
  restore(future.pop());
  toast('已重做');
}

function restore(snap) {
  song = normalizeSong(JSON.parse(snap));
  editedBeat = null;
  closeEditor();
  if (picked.size === 1) grid.select([...picked][0]);
  syncControls();
  changed();
  syncUndo();
}

function syncUndo() {
  $('#undo').disabled = !past.length;
  $('#redo').disabled = !future.length;
}

// ---------- grid ↔ track ----------

const gridToTrack = (i) => song.startBar * BEATS_PER_BAR + i;
const trackToGrid = (b) => b - song.startBar * BEATS_PER_BAR;
const inGrid = (b) => Math.floor(trackToGrid(b)) >= 0 && Math.floor(trackToGrid(b)) < song.beats.length;
const cueBeat = () => (song.cue === null ? gridToTrack(0) : song.cue);

function setCue(trackBeat) {
  song.cue = Math.max(0, trackBeat);
  const i = trackToGrid(song.cue);
  grid.setCue(inGrid(song.cue) ? Math.floor(i) : null);
  wave.setCue(beatStart(song, i));
  persist();
  updatePlayLabel();
  if (transport.playing) play();
}

function openEditor(i) {
  grid.select(i);
  syncVoices(i);
  editor.open(i, song.beats[i], grid.cellEl(i), song.startBar);
}

// Other voices in this beat (after a merge): make one the main line, or drop it.
function syncVoices(i) {
  const box = $('#editor .ed-voices');
  const over = song.beats[i].over || [];
  box.hidden = !over.length;
  box.replaceChildren();
  const who = (by) => (Number.isInteger(by) ? song.singers[by]?.name || '?' : '沒標');
  over.forEach((v, k) => {
    const row = document.createElement('div');
    row.className = 'ed-voice';
    const text = document.createElement('label');
    text.className = 'ev-text';
    text.innerHTML = '<span class="ev-who"></span><input class="ev-input" autocomplete="off" spellcheck="false">';
    text.querySelector('.ev-who').textContent = `第 ${k + 2} 層（${who(v.by)}）`;
    // type the other voice's words right here, the same way as the main line
    const input = text.querySelector('input');
    input.value = beatToText(v);
    input.placeholder = '打這一層的字';
    let typing = false;
    let composing = false;
    const apply = () => {
      if (!typing) { remember('voice-type'); typing = true; }
      const beat = song.beats[i];
      const layers = (beat.over || []).slice();
      layers[k] = { ...layers[k], slots: beatFromText(input.value, 1).slots };
      song.beats[i] = { ...beat, over: layers };
      grid.song = song;
      grid.update(i);
      changed(false);
    };
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; apply(); });
    input.addEventListener('input', (e) => { if (!e.isComposing && !composing) apply(); });
    input.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' || e.code === 'F2') { e.preventDefault(); closeEditor(); grid.select(i); }
    });
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'btn small';
    up.textContent = '換成主層';
    up.addEventListener('pointerdown', (e) => e.preventDefault());
    up.addEventListener('click', () => {
      remember('voice-swap');
      const beat = song.beats[i];
      const { over: _, ...main } = beat;
      const rest = over.filter((_x, n) => n !== k);
      const next = { ...v, over: [...rest, { slots: main.slots, ...(Number.isInteger(main.by) ? { by: main.by } : {}) }] };
      song.beats[i] = next;
      changed(false);
      grid.update(i);
      openEditor(i);
    });
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'btn small ghost';
    drop.textContent = '刪掉這層';
    drop.addEventListener('pointerdown', (e) => e.preventDefault());
    drop.addEventListener('click', () => {
      remember('voice-drop');
      const rest = over.filter((_x, n) => n !== k);
      const { over: _, ...main } = song.beats[i];
      song.beats[i] = rest.length ? { ...main, over: rest } : main;
      changed(false);
      grid.update(i);
      openEditor(i);
    });
    row.append(text, up, drop);
    box.append(row);
  });
}

function closeEditor() {
  editedBeat = null;
  editor.close();
  grid.select(null);
}

document.addEventListener('pointerdown', (e) => {
  if (editor.isOpen && !e.target.closest('#editor') && !e.target.closest('.cell')) closeEditor();
  // a press anywhere else lets go of the picked beats, except in what acts on them (.keeps-pick)
  if (!e.target.closest('.cell, #editor, .grid-foot, .toast, #agent-win, #agent-dot, #magic, #dock, .keeps-pick') && picked.size) { picked = new Set(); syncPicked(); }
});

// ---------- render & save ----------

function renderGrid() {
  grid.render(song);
  placeDot();
  syncPicked();
  grid.setCue(inGrid(cueBeat()) ? Math.floor(trackToGrid(cueBeat())) : null);
  requestAnimationFrame(() => water.measure());
}

function changed(structure = true, save = true) {
  grid.song = song;
  if (structure) renderGrid();
  if (save) persist();
  $('#draft').textContent = toFourBeatDraft(song) || '（還沒有詞）';
  syncRhymes();
  syncSingers();
  wave.setSong(song);
  wave.setCue(beatStart(song, trackToGrid(cueBeat())));
}

function syncControls() {
  $('#title').value = song.title;
  syncStatus();
  $('#bpm').value = fmt(song.bpm);
  for (const b of document.querySelectorAll('#rows button')) b.classList.toggle('on', Number(b.dataset.n) === song.beatsPerRow);
  const sixteenth = secPerBeat(song) / 4;
  const shift = Math.round(song.offset / sixteenth);
  $('#offset').textContent = shift === 0 ? '0' : `${shift > 0 ? '+' : '−'}${fraction(Math.abs(shift))} 拍`;
  $('.shift').classList.toggle('moved', shift !== 0);
  const bars = song.beats.length / BEATS_PER_BAR;
  $('#bars-count').textContent = `${bars} 小節`;
  updatePlayLabel();
}

function beatName(b) {
  const inBar = Math.round(((b % BEATS_PER_BAR) + 1) * 100) / 100;
  return `第 ${Math.floor(b / BEATS_PER_BAR) + 1} 小節第 ${inBar} 拍`;
}

function syncSelection() {
  $('#sel-info').textContent = selection ? `${beatName(selection[0])} → ${beatName(selection[1])}` : '雙擊後按住拖曳來選一段';
  $('#rest-mark').disabled = !selection;
  $('#sel-clear').disabled = !selection;
  $('#view-sel').disabled = !selection;
  wave.setSelection(selection);
}

// 6 sixteenths → "1 2/4"
function fraction(n) {
  const whole = Math.floor(n / 4);
  const rest = n % 4;
  const part = rest === 0 ? '' : rest === 2 ? '1/2' : `${rest}/4`;
  return whole && part ? `${whole} ${part}` : whole ? String(whole) : part;
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// ---------- controls ----------

$('#title').addEventListener('input', (e) => {
  song.title = e.target.value;
  persist();
});
$('#title').addEventListener('change', () => { clearTimeout(renameTimer); renameToTitle(); });

// The song's file (and so the tab's address) follows its title, wherever the title came from:
// typing it, an agent or another program writing the file, a paste or an import. Every save, every
// file reload and opening a song come through here; it renames once the title has settled.
let renameTimer = 0;
let filedTitle = null;   // the title the file name was last matched to
function followTitle(delay = 1500) {
  if (!files.on || !song.title.trim() || song.title === filedTitle) return;
  clearTimeout(renameTimer);
  renameTimer = setTimeout(renameToTitle, delay);
}
async function renameToTitle() {
  if (!files.on || !song.title.trim()) return;
  const title = song.title;
  await files.flush();
  try {
    const r = await fetch(`/api/songs/${encodeURIComponent(files.id)}/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: song.title }),
    });
    const out = await r.json();
    if (!r.ok) return;
    filedTitle = title;
    if (out.id === files.id) return;
    files.id = out.id;
    files.version = out.version;
    SongFiles.remember(out.id);
    history.replaceState(null, '', songUrl(out.id));
    document.title = `${song.title} · highflowlab`;
    toast(`檔名改成「${out.id}」`);
  } catch { /* the server will take the title at the next try */ }
}

function setBpm(v) {
  const bpm = Math.min(300, Math.max(30, Number(v)));
  if (!Number.isFinite(bpm)) return;
  song.bpm = Math.round(bpm * 100) / 100;
  syncControls();
  changed(false);
  if (transport.playing) play();
}
$('#bpm').addEventListener('change', (e) => setBpm(e.target.value));
$('#bpm').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    setBpm(song.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 1));
  }
});
$('#bpm-down').addEventListener('click', () => setBpm(song.bpm - 1));

// The beat's tempo, found from its audio on the local server (a few seconds).
async function detectBpm() {
  if (!files.on) { toast('要用 tools/serve.py 開的頁面才能偵測 BPM'); return; }
  const b = $('#bpm-detect');
  b.disabled = true;
  b.textContent = '偵測中…';
  try {
    const out = await (await fetch(`/api/beats/${encodeURIComponent(files.id)}/bpm`)).json();
    if (out.error) { toast(`BPM：${out.error}`); return; }
    if (Math.abs(out.bpm - song.bpm) < 0.01) { toast(`偵測到 ${fmt(out.bpm)} BPM，跟現在一樣（${out.note}）`); return; }
    remember('bpm', { from: song.bpm, to: out.bpm });
    setBpm(out.bpm);
    toast(`偵測到 ${fmt(out.bpm)} BPM，已套用（${out.note}；Ctrl+Z 回到原本的）`);
  } catch {
    toast('BPM 偵測失敗');
  } finally {
    b.disabled = false;
    b.textContent = '偵測';
  }
}
$('#bpm-detect').addEventListener('click', detectBpm);
$('#bpm-up').addEventListener('click', () => setBpm(song.bpm + 1));

for (const n of ROW_CHOICES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = n;
  b.dataset.n = n;
  b.addEventListener('click', () => {
    song.beatsPerRow = n;
    syncControls();
    closeEditor();
    changed();
  });
  $('#rows').append(b);
}

$('#add-bars').addEventListener('click', () => {
  remember('add-bars');
  song = withBars(song, song.beats.length / BEATS_PER_BAR + 4);
  syncControls();
  changed();
});

// shift the whole beat track against the grid, in sixteenths of a beat
for (const b of document.querySelectorAll('[data-shift]')) {
  b.addEventListener('click', () => {
    const step = secPerBeat(song) / 4;
    const n = Math.round(song.offset / step) + Number(b.dataset.shift);
    if (Math.abs(n) > 8) { toast('beat 位移最多半小節；整小節的差別直接選別的小節就好'); return; }
    song.offset = n * step;
    syncControls();
    changed(false);
    if (transport.playing) play();
  });
}
$('#shift-reset').addEventListener('click', () => {
  song.offset = 0;
  syncControls();
  changed(false);
  if (transport.playing) play();
});
for (const s of SNAPS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = s.label;
  b.dataset.snap = s.key;
  b.classList.toggle('on', s.key === wave.snap);
  b.addEventListener('click', () => {
    wave.snap = s.key;
    for (const x of document.querySelectorAll('#snap button')) x.classList.toggle('on', x === b);
    savePrefs();
  });
  $('#snap').append(b);
}
$('#view-all').addEventListener('click', () => wave.fitAll());
$('#view-sel').addEventListener('click', () => wave.fitSelection());
$('#zoom-in').addEventListener('click', () => wave.zoom(1 / 1.6));
$('#zoom-out').addEventListener('click', () => wave.zoom(1.6));

$('#sel-clear').addEventListener('click', () => { selection = null; syncSelection(); });
$('#to-start').addEventListener('click', () => setCue(0));

// ---------- section labels ----------

const markerEd = $('#marker-ed');
const mkName = markerEd.querySelector('.mk-name');
let mkBeat = null;

for (const name of MARKER_PRESETS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn small';
  b.textContent = name;
  b.addEventListener('pointerdown', (e) => e.preventDefault());
  b.addEventListener('click', () => { mkName.value = name; saveMarker(); closeMarker(); });
  markerEd.querySelector('.mk-presets').append(b);
}

function openMarker(beat, rect) {
  mkBeat = beat;
  const m = (song.markers || []).find((x) => x.beat === beat);
  mkName.value = m ? m.name : '';
  markerEd.hidden = false;
  const w = markerEd.offsetWidth;
  const left = Math.min(Math.max(8, rect.left + (rect.width || 0) / 2 - w / 2), window.innerWidth - w - 8);
  markerEd.style.left = `${left + window.scrollX}px`;
  markerEd.style.top = `${rect.bottom + window.scrollY + 12}px`;
  markerEd.style.setProperty('--arrow', `${Math.min(Math.max(rect.left + (rect.width || 0) / 2 - left, 20), w - 20)}px`);
  mkName.focus({ preventScroll: true });
  mkName.select();
}

function saveMarker() {
  if (mkBeat === null) return;
  const m = (song.markers || []).find((x) => x.beat === mkBeat);
  if (m && m.name !== (mkName.value.trim() || '段落')) remember('rename-label');
  song = renameMarker(song, mkBeat, mkName.value.trim() || '段落');
  changed();
}

function closeMarker() {
  markerEd.hidden = true;
  mkBeat = null;
}

mkName.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') { e.preventDefault(); saveMarker(); closeMarker(); }
  if (e.key === 'Escape') { e.preventDefault(); saveMarker(); closeMarker(); }
});
$('#mk-done').addEventListener('click', () => { saveMarker(); closeMarker(); });
$('#mk-delete').addEventListener('click', () => {
  remember('delete-label');
  song = removeMarker(song, mkBeat);
  closeMarker();
  changed();
});
document.addEventListener('pointerdown', (e) => {
  if (!markerEd.hidden && !e.target.closest('#marker-ed') && !e.target.closest('.section-tag') && !e.target.closest('#marker-add')) {
    saveMarker();
    closeMarker();
  }
});

$('#marker-add').addEventListener('click', () => {
  const beat = selection ? selection[0] : cueBeat();
  remember('add-label');
  song = addMarker(song, beat, '');
  changed();
  const tag = document.querySelector(`.section-tag[data-beat="${beat}"]`);
  openMarker(beat, (tag || $('#marker-add')).getBoundingClientRect());
});
$('#rest-mark').addEventListener('click', () => {
  if (!selection) return;
  // whole bars nearest to the selected stretch
  const a = Math.round(trackToGrid(selection[0]) / BEATS_PER_BAR);
  const b = Math.round(trackToGrid(selection[1]) / BEATS_PER_BAR) - 1;
  if (b < a) { toast('選的這段不到一小節，無人聲要以整小節標'); return; }
  remember('mark-rest');
  const next = addRest(song, a, b);
  if (!next) { toast('這段裡有詞，先把詞清掉才能標成無人聲'); return; }
  song = next;
  selection = null;
  closeEditor();
  syncSelection();
  changed();
  toast(`第 ${a + 1}–${b + 1} 小節標成無人聲`);
});

// mixer — remembered in this browser, like the snap
const PREFS_KEY = 'highflowlab:prefs';
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; }
}
function savePrefs() {
  const prefs = { metronome: transport.metronome, useBeat: transport.useBeat, click: transport.clickLevel, beat: transport.beatLevel, snap: wave.snap };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* no storage */ }
}
const click = $('#click-on');
const useBeat = $('#beat-on');
click.addEventListener('click', () => {
  transport.metronome = !transport.metronome;
  click.classList.toggle('on', transport.metronome);
  savePrefs();
});
useBeat.addEventListener('click', () => {
  transport.useBeat = !transport.useBeat;
  useBeat.classList.toggle('on', transport.useBeat);
  savePrefs();
  if (transport.playing) play();
});
$('#click-vol').addEventListener('input', (e) => { transport.setLevels(Number(e.target.value), transport.beatLevel); savePrefs(); });
$('#beat-vol').addEventListener('input', (e) => { transport.setLevels(transport.clickLevel, Number(e.target.value)); savePrefs(); });
{
  const prefs = loadPrefs();
  if (typeof prefs.metronome === 'boolean') transport.metronome = prefs.metronome;
  if (typeof prefs.useBeat === 'boolean') transport.useBeat = prefs.useBeat;
  const level = (v, d) => (Number.isFinite(v) && v >= 0 && v <= 1 ? v : d);
  transport.setLevels(level(prefs.click, transport.clickLevel), level(prefs.beat, transport.beatLevel));
  click.classList.toggle('on', transport.metronome);
  useBeat.classList.toggle('on', transport.useBeat);
  $('#click-vol').value = transport.clickLevel;
  $('#beat-vol').value = transport.beatLevel;
  if (SNAPS.some((x) => x.key === prefs.snap)) {
    wave.snap = prefs.snap;
    for (const x of document.querySelectorAll('#snap button')) x.classList.toggle('on', x.dataset.snap === prefs.snap);
  }
}

// ---------- beat file ----------

async function takeFile(file, fresh = true) {
  if (!file) return;
  toast(`讀取 ${file.name}…`);
  try {
    const buf = await transport.decode(await file.arrayBuffer());
    if (fresh) {
      const bpm = bpmFromName(file.name);
      if (bpm && bpm !== song.bpm) { song.bpm = bpm; toast(`從檔名讀到 ${bpm} BPM`); }
      saveBeat(file.name, file);
      song.beat = file.name;
      files.putBeat(file).then((ok) => {
        if (files.on && !ok) { toast('beat 沒存進歌的資料夾（伺服器沒接受）'); return; }
        checkStems();
        if (ok && !bpm) detectBpm();   // no tempo in the name: listen for it
      });
    }
    song = coverTrack(song, trackBars(song, buf.duration));   // the grid always spans the whole beat
    $('#track').classList.add('loaded');
    $('#beat-name').textContent = file.name;
    $('#beat-len').textContent = `${trackBars(song, buf.duration)} 小節`;
    wave.setBuffer(buf);
    syncControls();
    changed();
    if (!fresh) { toast(`已載入上次的 beat：${file.name}`); checkStems(); }
  } catch (err) {
    toast(`這個檔案讀不了（${err.message || err}）`);
  }
}

$('#beat-file').addEventListener('change', (e) => takeFile(e.target.files[0]));
$('#beat-pick').addEventListener('click', () => $('#beat-file').click());
const drop = $('#track');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  takeFile(e.dataTransfer.files[0]);
});

// ---------- rhymes ----------
// Pick a group, then sweep over syllables to put them in it; a syllable can be in several groups.
// The palette shows every group up to the highest one in use, plus one new group to start.

$('#rhyme-erase').addEventListener('click', () => setPaint(grid.paint === 'erase' ? 'none' : 'erase'));
$('#rhyme-pick').addEventListener('click', () => setPaint(grid.paint === 'pick' ? 'none' : 'pick'));
$('#rhyme-done').addEventListener('click', () => setPaint(null));

// A palette floating on the left leaves a gap of its own height, so the page does not jump.
function floatBar(bar, spacer, on) {
  if (on && !spacer.style.height) spacer.style.height = `${bar.offsetHeight + 10}px`;
  if (!on) spacer.style.height = '';
}

// ---------- cutting lines ----------
// Where each line (sentence) ends, for the rhyme rules: a bar each until the writer cuts or joins.
// While on, every line end shows as a short bar after its syllable and a pause as a faint one;
// pressing a syllable cuts or joins there, and a stretch (Shift-picked beats, or the whole song)
// can be set to lines of 2, 4 or 8 beats at once.
let splitFrom = null;    // while cutting lines: { at, pick } — the start of the stretch being Shift-picked and the pick it made
function setSplit(on) {
  if (on) { if (paintOpen) setPaint(null); if (grid.sing !== null) setSing(null); closeEditor(); }
  splitFrom = null;
  grid.split = on;
  document.body.classList.toggle('splitting', on);
  $('#dock [data-do="split"]').classList.toggle('on', on);
  const bar = $('#split-bar');
  bar.hidden = !on;
  if (on) placeFloat(bar); else clearFloat(bar);
  renderGrid();
}
$('#split-bar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'split-done') { setSplit(false); return; }
  const n = Number(b.dataset.n);
  const range = picked.size ? [Math.min(...picked), Math.max(...picked)] : [0, song.beats.length - 1];
  splitFrom = null;       // used: the next Shift-click starts a new stretch
  remember('lines');
  song = setLines(song, range[0], range[1], n);
  changed();
  toast(`${picked.size ? '選的這段' : '整首'}${n ? `改成每 ${n} 拍一句` : '回到一小節一句'}`);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && grid.split && !e.target.closest?.('input, textarea')) setSplit(false);
});

// value: a group, 'erase', 'none' (palette out but cells click as usual), or null (palette back).
let paintOpen = false;
let lastPicked = null;   // the group the eyedropper took last
const RECENT_KEY = 'highflowlab:rhymeRecent';
let rhymeRecent = (() => { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } })();
let rhymeMore = false;   // the groups not used lately, shown

function setPaint(value) {
  if (value === null && paintOpen) clearFloat($('#rhyme-bar'));
  paintOpen = value !== null;
  floatBar($('#rhyme-bar'), $('#rhyme-spacer'), paintOpen);
  grid.paint = value === 'none' ? null : value;
  if (Number.isInteger(value)) {
    rhymeRecent = [value, ...rhymeRecent.filter((g) => g !== value)].slice(0, 20);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(rhymeRecent)); } catch { /* no storage */ }
  }
  if (grid.paint !== null) { closeEditor(); if (grid.sing !== null) setSing(null); }
  if (!paintOpen) rhymeMore = false;
  document.body.classList.toggle('painting', paintOpen);
  document.body.classList.toggle('paint-idle', value === 'none' || value === 'pick');
  $('#rhyme-erase').classList.toggle('on', value === 'erase');
  $('#rhyme-pick').classList.toggle('on', value === 'pick');
  $('#rhyme-done').hidden = !paintOpen;
  $('#rhyme-tip').textContent = value === null
    ? '選一組顏色開始標 · 拖顏色到別組的位置＝換順序'
    : value === 'none'
      ? '不標：點格子照常選取、編輯 · 選一組再開始標'
      : value === 'pick'
        ? '吸管：點一個已經標過的字，就換成它那組（標韻時按住 Alt 點也一樣）· I 鍵'
      : value === 'erase'
      ? '拖過字＝拿掉它所有的組 · Esc 結束'
      : `拖過字＝加進 ${rhymeName(value)} 組（連著拖＝多押；在別組的字也可以再加）· 從已在這組的字開始拖＝拿出這組 · 1–9 換組、N 新的一組、0 橡皮擦 · Esc 結束`;
  placeDot();
  if (paintOpen) requestAnimationFrame(() => placeFloat($('#rhyme-bar')));
  syncDock();
  for (const el of grid.root.querySelectorAll('.slot.rh')) el.classList.remove('hot');
  if (Number.isInteger(value)) {
    for (const [i, beat] of song.beats.entries()) {
      beat.slots.forEach((tok, k) => { if (tok?.r?.includes(value)) grid.slotEl(i, k)?.classList.add('hot'); });
    }
  }
  syncRhymes();
}

let rhymeCount = 0;   // groups up to the highest one in use

function syncRhymes() {
  const groups = rhymeMembers(song);
  rhymeCount = groups.length;
  const shown = Math.max(groups.length, Number.isInteger(grid.paint) ? grid.paint + 1 : 0);
  const box = $('#rhymes');
  box.replaceChildren();
  if (paintOpen) {
    // 'none': the palette stays out, cells click as usual
    const idle = document.createElement('button');
    idle.type = 'button';
    idle.className = `rhyme idle${grid.paint === null ? ' on' : ''}`;
    idle.innerHTML = '<span class="rh-dot"></span><span class="rh-name">不標</span>';
    idle.title = '不標：點格子照常選取、編輯，工具列留著';
    idle.addEventListener('click', () => setPaint('none'));
    box.append(idle);
  }
  // floating, only the five groups used last show (and the one being marked); the rest fold away
  const lately = new Set(rhymeRecent.filter((g) => g < shown).slice(0, 5));
  for (let n = 0; n < shown && lately.size < 5; n++) lately.add(n);   // fewer used lately: fill up from A
  let folded = 0;
  for (let n = 0; n <= shown; n++) {
    const list = groups[n] || [];
    const fresh = n === shown;
    const b = document.createElement('button');
    b.type = 'button';
    const extra = paintOpen && !fresh && grid.paint !== n && !lately.has(n);
    if (extra) folded++;
    b.className = `rhyme${list.length ? ' used' : ''}${fresh ? ' add' : ''}${grid.paint === n ? ' on' : ''}${extra ? ' extra' : ''}`;
    b.dataset.r = n;
    b.style.setProperty('--rh', rhymeColor(n, song));
    b.innerHTML = '<span class="rh-dot"></span><span class="rh-name"></span><span class="rh-count"></span>';
    b.querySelector('.rh-name').textContent = fresh ? `＋ ${rhymeName(n)}` : rhymeName(n);
    b.querySelector('.rh-count').textContent = list.length ? String(list.length) : '';
    const most = Math.max(0, ...list.map((m) => m.n));
    b.title = list.length
      ? `${rhymeName(n)} 組 ${list.length} 處${most > 1 ? `（最長 ${most} 押）` : ''}：${list.slice(0, 12).map((m) => m.text).join('、')}${list.length > 12 ? '…' : ''}`
      : fresh ? `開一組新的（${rhymeName(n)}）` : `${rhymeName(n)} 組（沒有字）`;
    b.querySelector('.rh-dot').title = '換顏色';
    b.addEventListener('click', (e) => {
      if (rhymeDragged) { rhymeDragged = false; return; }
      if (e.target.closest('.rh-dot')) { openColors(n, b); return; }
      setPaint(grid.paint === n ? (paintOpen ? 'none' : null) : n);
    });
    box.append(b);
  }
  if (folded) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'rhyme more';
    more.textContent = rhymeMore ? '收起 ▴' : `其他 ${folded} 組 ▾`;
    more.addEventListener('click', () => { rhymeMore = !rhymeMore; syncRhymes(); });
    box.insertBefore(more, box.querySelector('.rhyme.add'));
  }
  box.classList.toggle('expanded', rhymeMore);
}

// Press a group's colour dot to pick its colour from the palette. A colour another group
// already has shows that group's letter, so two groups do not end up looking the same.
const colorPop = $('#color-pop');

function openColors(n, chip) {
  const count = Math.max(rhymeCount, n + 1);
  const owner = new Map();
  for (let g = 0; g < count; g++) if (g !== n) owner.set(rhymeColor(g, song), g);
  const mine = rhymeColor(n, song);
  colorPop.replaceChildren();
  const head = document.createElement('div');
  head.className = 'cp-head';
  head.textContent = `${rhymeName(n)} 組的顏色`;
  const grid_ = document.createElement('div');
  grid_.className = 'cp-grid';
  for (const c of RHYME_PALETTE_ROWS.flatMap((row) => [...row, ...Array(12 - row.length).fill(null)])) {
    if (!c) { grid_.append(document.createElement('span')); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `cp-swatch${c === mine ? ' on' : ''}`;
    b.style.setProperty('--c', c);
    if (owner.has(c)) { b.textContent = rhymeName(owner.get(c)); b.classList.add('taken'); b.title = `${rhymeName(owner.get(c))} 組在用`; }
    b.addEventListener('click', () => setRhymeColor(n, c));
    grid_.append(b);
  }
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn small ghost';
  reset.textContent = '用預設顏色';
  reset.disabled = !song.rhymeColors?.[n];
  reset.addEventListener('click', () => setRhymeColor(n, null));
  const mixHead = document.createElement('div');
  mixHead.className = 'cp-head';
  mixHead.textContent = '或自己調';
  colorPop.append(head, grid_, mixHead, makeMixer(mine, (c) => setRhymeColor(n, c)), reset);
  colorPop.hidden = false;
  const r = chip.getBoundingClientRect();
  const w = colorPop.offsetWidth;
  colorPop.style.left = `${Math.min(Math.max(8, r.left), window.innerWidth - w - 8) + window.scrollX}px`;
  colorPop.style.top = `${r.bottom + window.scrollY + 8}px`;
}

function closeColors() {
  colorPop.hidden = true;
}

function setRhymeColor(n, c) {
  const colors = (song.rhymeColors || []).slice();
  while (colors.length <= n) colors.push(null);
  if ((colors[n] || null) === c) { closeColors(); return; }
  remember('rhyme-color');
  colors[n] = c;
  while (colors.length && !colors[colors.length - 1]) colors.pop();
  song = { ...song, rhymeColors: colors };
  closeColors();
  changed();
}

document.addEventListener('pointerdown', (e) => {
  if (!colorPop.hidden && !e.target.closest('#color-pop, .rh-dot')) closeColors();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !colorPop.hidden) { e.stopImmediatePropagation(); closeColors(); } });

// Drag a group onto another one's place to reorder: it takes that letter and colour, the
// groups in between shift over by one. Dragging the new (empty) group in puts an empty group there.
let rhymeDragged = false;
$('#rhymes').addEventListener('dragstart', (e) => e.preventDefault());
$('#rhymes').addEventListener('pointerdown', (e) => {
  const chip = e.target.closest('.rhyme');
  if (!chip || e.button !== 0) return;
  const from = Number(chip.dataset.r);
  const x0 = e.clientX;
  const y0 = e.clientY;
  let ghost = null;
  let over = null;
  const move = (ev) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      ghost = chip.cloneNode(true);
      ghost.classList.add('rhyme-ghost');
      document.body.append(ghost);
      chip.classList.add('dragging');
    }
    ghost.style.transform = `translate(${ev.clientX - 20}px, ${ev.clientY - 14}px)`;
    const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('#rhymes .rhyme');
    const next = target && target !== chip && !target.classList.contains('add') ? target : null;
    if (next !== over) {
      over?.classList.remove('drop-here');
      next?.classList.add('drop-here');
      over = next;
    }
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    chip.classList.remove('dragging');
    if (!ghost) return;
    ghost.remove();
    rhymeDragged = true;
    setTimeout(() => { rhymeDragged = false; }, 0);
    if (!over) return;
    const to = Number(over.dataset.r);
    over.classList.remove('drop-here');
    remember('rhyme-order', { from, to });
    // every group keeps the colour it shows now, wherever it ends up
    const count = Math.max(rhymeCount, from + 1, to + 1);
    song = { ...song, rhymeColors: Array.from({ length: count }, (_, g) => rhymeColor(g, song)) };
    const moved = moveRhymeGroup(song, from, to);
    song = moved.song;
    changed();
    const fresh = chip.classList.contains('add');
    if (fresh) setPaint(to);                       // a new group put in place: start marking it
    else if (Number.isInteger(grid.paint)) setPaint(moved.map(grid.paint));
    rhymeRecent = rhymeRecent.map(moved.map);
    toast(`${rhymeName(from)} 組移到 ${rhymeName(to)}，中間的往後挪一格（Ctrl+Z 可復原）`);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});
setPaint(null);

// ---------- singers ----------
// Pick a singer, then sweep over beats to mark that they sing them. The dot opens their name,
// colour and removal.

$('#singer-erase').addEventListener('click', () => setSing(grid.sing === 'erase' ? null : 'erase'));
$('#singer-done').addEventListener('click', () => setSing(null));

function setSing(value) {
  if (value === null && grid.sing !== null) clearFloat($('#singer-bar'));
  floatBar($('#singer-bar'), $('#singer-spacer'), value !== null);
  grid.sing = value;
  if (value !== null) { closeEditor(); if (paintOpen) setPaint(null); }
  document.body.classList.toggle('singing', value !== null);
  $('#singer-erase').classList.toggle('on', value === 'erase');
  $('#singer-done').hidden = value === null;
  $('#singer-tip').textContent = value === null
    ? (song.singers.length ? '選一位開始標 · 點色塊改名字和顏色' : '先按「＋ 演唱者」加人')
    : value === 'erase'
      ? '拖過格子＝不標是誰唱 · Esc 結束'
      : `拖過格子＝${song.singers[value]?.name || ''} 唱 · 從已經是他唱的格子開始拖＝取消 · Esc 結束`;
  placeDot();
  if (value !== null) requestAnimationFrame(() => placeFloat($('#singer-bar')));
  syncDock();
  for (const el of grid.root.querySelectorAll('.cell.sung')) {
    el.classList.toggle('hot-who', Number.isInteger(value) && song.beats[Number(el.dataset.beat)]?.by === value);
  }
  syncSingers();
}

function syncSingers() {
  const box = $('#singers');
  box.replaceChildren();
  const counts = song.singers.map(() => 0);
  for (const beat of song.beats) {
    if (Number.isInteger(beat.by)) counts[beat.by]++;
    for (const v of beat.over || []) if (Number.isInteger(v.by)) counts[v.by]++;
  }
  song.singers.forEach((x, n) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `rhyme singer used${grid.sing === n ? ' on' : ''}`;
    b.style.setProperty('--rh', singerColor(n, song));
    b.innerHTML = '<span class="rh-dot" title="改名字、顏色"></span><span class="rh-name"></span><span class="rh-count"></span>';
    b.querySelector('.rh-name').textContent = x.name;
    b.querySelector('.rh-count').textContent = counts[n] ? String(counts[n]) : '';
    b.title = `${x.name}：${counts[n]} 拍`;
    b.addEventListener('click', (e) => {
      if (e.target.closest('.rh-dot')) { openSinger(n, b); return; }
      setSing(grid.sing === n ? null : n);
    });
    box.append(b);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'rhyme singer add';
  add.style.setProperty('--rh', singerColor(song.singers.length, song));
  add.innerHTML = '<span class="rh-dot"></span><span class="rh-name">＋ 演唱者</span>';
  add.addEventListener('click', () => openSinger(song.singers.length, add));
  box.append(add);
}

// Name, colour, removal of one singer (n === singers.length adds a new one).
const singerPop = $('#singer-pop');

function openSinger(n, chip) {
  const fresh = n >= song.singers.length;
  const current = song.singers[n] || { name: '' };
  let color = current.color || null;
  singerPop.replaceChildren();
  const head = document.createElement('div');
  head.className = 'cp-head';
  head.textContent = fresh ? '新的演唱者' : '演唱者';
  const input = document.createElement('input');
  input.className = 'ed-text';
  input.maxLength = 30;
  input.placeholder = '名字';
  input.value = current.name;
  input.autocomplete = 'off';
  input.spellcheck = false;
  // a saved person (people/) can be picked: the singer then points at them
  let person = current.person || '';
  const known = document.createElement('div');
  known.className = 'pp-chips';
  const syncKnown = () => { for (const c of known.children) c.classList.toggle('on', c.dataset.id === person); };
  for (const p of peopleList) {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'pp-chip';
    c.dataset.id = p.id;
    c.textContent = p.name;
    c.title = '選這位已存的人物';
    c.addEventListener('click', () => { person = person === p.id ? '' : p.id; if (person) input.value = p.name; syncKnown(); });
    known.append(c);
  }
  syncKnown();
  input.addEventListener('input', () => { if (person && input.value.trim() !== peopleList.find((p) => p.id === person)?.name) { person = ''; syncKnown(); } });
  const grid_ = document.createElement('div');
  grid_.className = 'cp-grid';
  const taken = new Map(song.singers.map((x, k) => [singerColor(k, song), k]).filter(([, k]) => k !== n));
  const shown = () => color || singerColor(n, song);
  const swatches = [];
  for (const c of RHYME_PALETTE_ROWS.flatMap((row) => [...row, ...Array(12 - row.length).fill(null)])) {
    if (!c) { grid_.append(document.createElement('span')); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cp-swatch';
    b.style.setProperty('--c', c);
    if (taken.has(c)) { b.classList.add('taken'); b.textContent = (song.singers[taken.get(c)].name || '?').slice(0, 1); }
    b.addEventListener('click', () => { color = c; for (const x of swatches) x.classList.toggle('on', x === b); });
    swatches.push(b);
    grid_.append(b);
  }
  for (const x of swatches) x.classList.toggle('on', x.style.getPropertyValue('--c') === shown());
  const mixHead = document.createElement('div');
  mixHead.className = 'cp-head';
  mixHead.textContent = '或自己調（調好按「用這個顏色」，再按完成）';
  const mixer = makeMixer(shown(), (c) => {
    color = c;
    for (const x of swatches) x.classList.remove('on');
    mixHead.textContent = `選了 ${c}，按完成存起來`;
  });
  const actions = document.createElement('div');
  actions.className = 'sg-actions';
  if (!fresh) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn small ghost danger';
    del.textContent = '刪掉這位';
    del.addEventListener('click', () => removeSinger(n));
    actions.append(del);
  }
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn small ghost';
  cancel.textContent = '取消';
  cancel.addEventListener('click', closeSinger);
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'btn small primary';
  ok.textContent = fresh ? '加入' : '完成';
  const save = () => {
    const name = input.value.trim();
    if (!name) { input.focus(); toast('先打名字'); return; }
    remember('singer-edit');
    const singers = song.singers.map((x) => ({ ...x }));
    singers[n] = { name: name.slice(0, 30), ...(color ? { color } : {}), ...(person ? { person } : {}) };
    song = { ...song, singers };
    closeSinger();
    changed();
    if (fresh) setSing(n);
  };
  ok.addEventListener('click', save);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSinger(); }
  });
  actions.append(cancel, ok);
  const knownHead = document.createElement('div');
  knownHead.className = 'cp-head';
  knownHead.textContent = peopleList.length ? '或選已存的人物' : '';
  singerPop.append(head, input, ...(peopleList.length ? [knownHead, known] : []), grid_, mixHead, mixer, actions);
  singerPop.hidden = false;
  const r = chip.getBoundingClientRect();
  const w = singerPop.offsetWidth;
  singerPop.style.left = `${Math.min(Math.max(8, r.left), window.innerWidth - w - 8) + window.scrollX}px`;
  singerPop.style.top = `${r.bottom + window.scrollY + 8}px`;
  input.focus({ preventScroll: true });
}

function closeSinger() {
  singerPop.hidden = true;
}

// Remove a singer: their beats are no longer marked; the singers after them move up one.
function removeSinger(n) {
  remember('singer-remove');
  const fix = (x) => {
    if (!Number.isInteger(x.by)) return x;
    if (x.by === n) { const { by: _, ...rest } = x; return rest; }
    return x.by > n ? { ...x, by: x.by - 1 } : x;
  };
  const beats = song.beats.map((b) => {
    const out = fix(b);
    return b.over ? { ...out, over: b.over.map(fix) } : out;
  });
  song = { ...song, beats, singers: song.singers.filter((_x, k) => k !== n) };
  closeSinger();
  if (grid.sing !== null) setSing(null);
  changed();
}

document.addEventListener('pointerdown', (e) => {
  if (!singerPop.hidden && !e.target.closest('#singer-pop, #singers .rh-dot, #singers .add')) closeSinger();
});
setSing(null);

// ---------- merging another file of the same song ----------

$('#merge').addEventListener('click', () => $('#merge-file').click());
$('#merge-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let other;
  try {
    other = normalizeSong(JSON.parse(await f.text()));
  } catch {
    toast('這個檔案不是 highflowlab 的歌');
    return;
  }
  const merged = mergeSongs(song, other);
  if (!merged) { toast(`速度不同（這首 ${fmt(song.bpm)}、那個檔 ${fmt(other.bpm)} BPM），拍子對不上，沒有合併`); return; }
  remember('merge');
  song = merged.song;
  closeEditor();
  syncControls();
  changed();
  const { taken, same, layered, outside } = merged.stats;
  toast(`合併 ${f.name}：補進 ${taken} 拍、一樣的 ${same} 拍、兩邊不同疊成兩層 ${layered} 拍${outside ? `、${outside} 拍在格子前面放不進來` : ''}（Ctrl+Z 可復原）`);
});

// ---------- playback ----------

let raf = 0;
let lastRow = -1;

function updatePlayLabel() {
  const b = cueBeat();
  const inBar = Math.round(((b % BEATS_PER_BAR) + 1) * 100) / 100;
  $('#play-from').textContent = `第 ${Math.floor(b / BEATS_PER_BAR) + 1} 小節 · 第 ${inBar} 拍`;
}

function play() {
  transport.play(song, Math.max(0, beatStart(song, trackToGrid(cueBeat()))));
  $('#play').classList.add('on');
  showMini(true);
  lastRow = -1;
  cancelAnimationFrame(raf);
  loop();
}

function stop() {
  transport.stop();
  cancelAnimationFrame(raf);
  grid.setNow(null);
  wave.setPlayhead(null);
  $('#play').classList.remove('on');
  showMini(false);
}

// While playing, a thin bar stays at the top: stop, where we are, and the section labels to jump to.
const mini = $('#mini');
let miniAt = '';

// The rhyme counts pop up under the dock, which folds into a square while playing, in the lane
// the dock keeps clear beside the rows (keepClear). Under 700px the dock is a bottom bar: there the
// rows give up a narrow lane on the right while playing.
const pop = new RhymePop($('#rhyme-pop'), (key) => (key === 'triplet' ? TRIPLET_COLOR : rhymeColor(key, song)));
const TRIPLET_COLOR = '#62e3cc';
function placePop(on) {
  pop.clear();
  dock.classList.remove('open');
  document.body.classList.remove('rp-lane');
  const box = $('#rhyme-pop');
  for (const k of ['left', 'right', 'top', 'height']) box.style[k] = '';
  box.classList.remove('at-left');
  if (!on) return;
  if (narrow.matches) {
    const lane = box.offsetWidth + 2 * (window.innerWidth - box.getBoundingClientRect().right);
    document.body.style.setProperty('--rp-lane', `${lane}px`);
    if (song.beats.some((b) => b.slots.some((t) => t?.r?.length))) document.body.classList.add('rp-lane');
    return;
  }
  const d = dock.getBoundingClientRect();
  const atLeft = d.left + d.width / 2 < window.innerWidth / 2;
  box.classList.toggle('at-left', atLeft);
  if (atLeft) box.style.left = `${d.left}px`;
  else box.style.right = `${window.innerWidth - d.right + 10}px`;   // the letters lean right at the top
  const top = d.bottom + 14;
  box.style.top = `${top}px`;
  box.style.height = `${Math.max(160, Math.min(520, window.innerHeight - top - 24))}px`;
}

function showMini(on) {
  document.body.classList.toggle('playing', on);
  miniAt = '';
  placePop(on);
  if (!on) return;
  const list = $('#mini-tags');
  list.replaceChildren();
  for (const m of song.markers || []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mini-tag';
    b.dataset.beat = m.beat;
    b.textContent = m.name || '段落';
    b.title = `從${beatName(m.beat)}播`;
    b.addEventListener('click', () => setCue(m.beat));
    list.append(b);
  }
}

function syncMini(loc) {
  if (!loc) return;
  const b = gridToTrack(loc.beat);
  const at = `${Math.floor(b / BEATS_PER_BAR) + 1}:${Math.floor(b % BEATS_PER_BAR) + 1}`;
  if (at === miniAt) return;
  miniAt = at;
  $('#mini-pos').textContent = `第 ${Math.floor(b / BEATS_PER_BAR) + 1} 小節 · ${Math.floor(b % BEATS_PER_BAR) + 1}`;
  let current = null;
  for (const m of song.markers || []) if (m.beat <= b) current = m.beat;
  for (const el of mini.querySelectorAll('.mini-tag')) el.classList.toggle('on', Number(el.dataset.beat) === current);
}
$('#mini-stop').addEventListener('click', () => stop());

function loop() {
  const t = transport.position();
  if (t === null) return;
  if (transport.finished()) { stop(); return; }
  const loc = locate(song, t);
  const slot = grid.setNow(loc);
  syncMini(loc);
  pop.update(song, loc, rhymeRules);
  if (slot && !slot.classList.contains('rest')) {
    const r = slot.getBoundingClientRect();
    water.drop(r.left + r.width / 2, r.top + r.height / 2, 0.42);
  }
  if (loc && !editor.isOpen) follow(loc.beat);
  wave.setPlayhead(t);
  raf = requestAnimationFrame(loop);
}

// Following the playing row can be turned off (both 自動捲動 boxes, kept in step and remembered).
const FOLLOW_KEY = 'highflowlab:follow';
let autoFollow = localStorage.getItem(FOLLOW_KEY) !== 'off';
function syncFollowBoxes() {
  for (const box of document.querySelectorAll('.follow-on')) box.checked = autoFollow;
}
for (const box of document.querySelectorAll('.follow-on')) {
  box.addEventListener('change', (e) => {
    autoFollow = e.target.checked;
    localStorage.setItem(FOLLOW_KEY, autoFollow ? 'on' : 'off');
    syncFollowBoxes();
    if (autoFollow && transport.playing) lastRow = -1;   // catch up with the playing row at once
  });
}
syncFollowBoxes();

// The page turns while two rows are still left below the playing one, not on the last row.
const FOLLOW_ROWS_AHEAD = 2;
function follow(beat) {
  const row = Math.floor(beat / grid.beatsPerRow());
  if (row === lastRow) return;
  lastRow = row;
  placeDot();
  if (!autoFollow) return;
  const r = grid.cellEl(beat).getBoundingClientRect();
  // one row's real height on screen: from this row to the next (gaps and label strips included)
  const next = grid.cellEl(beat + grid.beatsPerRow());
  const pitch = next ? next.getBoundingClientRect().top - r.top : r.height;
  if (r.top < 90 || r.bottom + FOLLOW_ROWS_AHEAD * pitch > window.innerHeight - 60) {
    window.scrollBy({ top: r.top - window.innerHeight * 0.3, behavior: 'smooth' });
  }
}

$('#play').addEventListener('click', () => (transport.playing ? stop() : play()));
document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, [contenteditable]');
  if (e.key === 'Escape' && paintOpen && !typing && !picked.size) { setPaint(null); return; }
  if (e.key === 'Escape' && grid.sing !== null && !typing) { setSing(null); return; }
  if (grid.paint !== null && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const digit = /^(Digit|Numpad)([1-9])$/.exec(e.code);
    if (digit) { e.preventDefault(); setPaint(Math.min(Number(digit[2]) - 1, rhymeCount)); return; }
    if (e.code === 'KeyN') { e.preventDefault(); setPaint(rhymeCount); return; }
    if (e.code === 'KeyI') { e.preventDefault(); setPaint(grid.paint === 'pick' ? 'none' : 'pick'); return; }
    if (e.code === 'Digit0' || e.code === 'Numpad0') { e.preventDefault(); setPaint('erase'); return; }
  }
  if (e.key === 'Home' && !typing) { e.preventDefault(); setCue(0); }
  if (e.key === 'Delete' && e.shiftKey && !typing && picked.size) { e.preventDefault(); cutBeats('section'); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && picked.size) { e.preventDefault(); clearPicked(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !typing) { e.preventDefault(); pickAll(); }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !typing) {
    const key = e.key.toLowerCase();
    if (key === 'c' && picked.size) { e.preventDefault(); copyPicked(false); return; }
    if (key === 'x' && picked.size) { e.preventDefault(); copyPicked(true); return; }
    if (key === 'v' && picked.size) { e.preventDefault(); pasteCells(); return; }
  }
  if (e.key === 'Delete' && e.target.closest('#editor') && picked.size > 1) { e.preventDefault(); clearPicked(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest('textarea, .mk-name, #title, #bpm')) {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !e.target.closest('textarea, .mk-name, #title, #bpm')) {
    e.preventDefault();
    redo();
  }
  if (!typing && e.code === 'KeyO' && !e.ctrlKey && !e.metaKey && !e.altKey && picked.size && !paintOpen && grid.sing === null) {
    e.preventDefault();
    if (e.shiftKey) flipLayers(); else addLayer();
    return;
  }
  if (!typing && e.code === 'KeyJ' && !e.ctrlKey && !e.metaKey && !e.altKey && picked.size && !paintOpen && grid.sing === null) {
    e.preventDefault();
    toggleMerge();
    return;
  }
  if (!typing && e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey && picked.size && !paintOpen && grid.sing === null) {
    e.preventDefault();
    openMagic();
    return;
  }
  if (!typing && e.altKey && e.shiftKey && !e.ctrlKey && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
    e.preventDefault();
    slide(e.code === 'ArrowLeft' ? -1 : 1);
    return;
  }
  // Alt+←/→ on one picked cell: its first/last syllable steps into the beat next to it
  if (!typing && e.altKey && !e.ctrlKey && picked.size === 1 && !editor.isOpen && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
    e.preventDefault();
    stepWord([...picked][0], e.code === 'ArrowLeft' ? -1 : 1);
    return;
  }
  // one picked cell, editor closed: ←/→ move, ↑/↓ or a digit set how many slots, Enter opens it
  if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && picked.size === 1 && !editor.isOpen) {
    const i = [...picked][0];
    const code = e.code;   // physical key: still right when an input method is on
    if (code === 'ArrowLeft' || code === 'ArrowRight') {
      e.preventDefault();
      const dir = code === 'ArrowLeft' ? -1 : 1;
      let j = i + dir;
      while (j >= 0 && j < song.beats.length && !grid.cells[j]) j += dir;
      if (j >= 0 && j < song.beats.length) pickOne(j);
      return;
    }
    const k = SLOT_CHOICES.indexOf(song.beats[i].slots.length);
    let n = null;
    if (code === 'ArrowUp') n = SLOT_CHOICES[Math.min((k < 0 ? 0 : k) + 1, SLOT_CHOICES.length - 1)];
    if (code === 'ArrowDown') n = SLOT_CHOICES[Math.max((k < 0 ? 0 : k) - 1, 0)];
    const digit = /^(Digit|Numpad)([1-8])$/.exec(code);
    if (digit) n = Number(digit[2]);
    if (n !== null) {
      e.preventDefault();
      if (n < minSlots(song.beats[i])) { toast(`這一拍有 ${minSlots(song.beats[i])} 個音節，至少要拆 ${minSlots(song.beats[i])} 格`); return; }
      if (n !== song.beats[i].slots.length) {
        remember('slots', { n });
        song.beats[i] = setSlotCount(song.beats[i], n);
        grid.update(i);
        changed(false);
      }
      return;
    }
    if (code === 'Enter' || code === 'NumpadEnter' || code === 'F2') { e.preventDefault(); openEditor(i); return; }
    if (e.key === 'Escape') { picked = new Set(); grid.select(null); syncPicked(); return; }
  }
  if (e.code === 'Space' && !typing) {
    e.preventDefault();
    transport.playing ? stop() : play();
  }
});

// ---------- paste a draft ----------

const pasteBox = $('#paste');
const pasteText = $('#paste-text');
const pasteBar = $('#paste-bar');

function pasteStart() { return Math.max(1, Math.round(Number(pasteBar.value) || 1)); }

function pasteSummary() {
  const secs = parseDraft(pasteText.value);
  const n = secs.reduce((k, x) => k + x.bars.length, 0);
  const from = pasteStart();
  const words = secs.filter((x) => x.name).map((x) => x.name);
  $('#paste-sum').textContent = n
    ? `${n} 小節 → 第 ${from}–${from + n - 1} 小節${words.length ? `，段落：${words.join('、')}` : ''}`
    : '';
}

$('#paste-open').addEventListener('click', () => {
  closeEditor();
  // default: the start point's bar, or the first bar after a part without vocals at the top
  let bar = Math.floor(trackToGrid(cueBeat()) / BEATS_PER_BAR);
  const first = segments(song).find((x) => x.type === 'words');
  if (song.cue === null && first) bar = first.from;
  pasteBar.value = String(Math.max(0, bar) + 1);
  pasteBox.hidden = false;
  pasteSummary();
  pasteText.focus();
});
pasteText.addEventListener('input', pasteSummary);
pasteBar.addEventListener('input', pasteSummary);
$('#paste-bar-down').addEventListener('click', () => { pasteBar.value = String(Math.max(1, pasteStart() - 1)); pasteSummary(); });
$('#paste-bar-up').addEventListener('click', () => { pasteBar.value = String(pasteStart() + 1); pasteSummary(); });
$('#paste-cancel').addEventListener('click', () => { pasteBox.hidden = true; });
pasteBox.addEventListener('pointerdown', (e) => { if (e.target === pasteBox) pasteBox.hidden = true; });
$('#paste-go').addEventListener('click', () => {
  if (!parseDraft(pasteText.value).length) { toast('沒有讀到歌詞'); return; }
  remember('paste-draft');
  const r = importDraft(song, pasteText.value, pasteStart() - 1);
  song = r.song;
  pasteBox.hidden = true;
  syncControls();
  changed();
  setCue(gridToTrack(r.from * BEATS_PER_BAR));
  toast(`填入 ${r.bars} 小節（第 ${r.from + 1}–${r.to + 1} 小節）`);
  grid.cellEl(r.from * BEATS_PER_BAR)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !pasteBox.hidden) pasteBox.hidden = true;
});

// ---------- the agent: a dot that walks down the rows, a window to talk in ----------
// One-turn helpers (the accounts in local.env) read the grid and answer with bars; a room member is
// an agent with its own context, reached through the room, that edits the song file itself.

const agentLog = $('#agent-log');
const agentWin = $('#agent-win');
const agentDot = $('#agent-dot');
const AGENT_KEY = 'highflowlab:agent';
const agentPrefs = (() => { try { return JSON.parse(localStorage.getItem(AGENT_KEY)) || {}; } catch { return {}; } })();
const saveAgentPrefs = () => { try { localStorage.setItem(AGENT_KEY, JSON.stringify(agentPrefs)); } catch { /* no storage */ } };
let agentWho = agentPrefs.who || 'claude';
const agentProblemsShown = new Set();   // settings problems already told in the window
let agentChoices = [];   // [{key, label, ok, vendor?, models?, default?, room?, online?}]
let agentConvs = [];     // saved conversations, newest first
let agentConv = null;    // the conversation being continued, or null
let agentSingle = agentPrefs.single !== false;   // answer once and forget (the old way)
// The install helper (local stems, see below) is always a conversation: it needs the earlier steps.
let installNext = false;    // the next conversation to start is the install helper
function installing() { return agentConv ? agentConv.purpose === 'install' : installNext; }
function singleNow() { return agentSingle && !installing(); }
let agentRoomAfter = false;    // "save and put in the room": do the second half after the first reply
let agentKeepNext = false;     // "save" pressed before the first sentence: the conversation it starts is saved
let agentLoose = [];     // single-shot exchanges shown since the last conversation started: carried over when saving
agentPrefs.models ||= {};      // the model picked for each account
// The one place that says which model an account answers with now: the conversation going on under
// that account, else what was last picked for it, else its default. Every button and every send asks here.
const modelOf = (c) => {
  if (!c || c.room) return '';
  if (agentConv && agentConv.backend === c.key && agentConv.model) return agentConv.model;
  return agentPrefs.models[c.key] || c.default || '';
};
const modelLabel = (c, id) => (c?.models || []).find((m) => m.id === id)?.label || id;

function say(kind, text) {
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.textContent = text;
  agentLog.append(el);
  agentLog.scrollTop = agentLog.scrollHeight;
  keepAgentOnScreen();
  return el;
}

// The window grows as the log fills: move it up so its bottom (the send button) stays on screen.
function keepAgentOnScreen() {
  if (agentWin.hidden) return;
  const r = agentWin.getBoundingClientRect();
  if (r.bottom > window.innerHeight - 4) placeWin(r.left, r.top);
}
window.addEventListener('resize', keepAgentOnScreen);

// A small menu under a button, in the page's own style (no browser dropdowns).
function popMenu(anchor, items) {
  closePop();
  const pop = document.createElement('div');
  pop.className = 'song-menu aw-pop';
  for (const it of items) {
    if (it.head) {
      const h = document.createElement('div');
      h.className = 'aw-pop-head';
      h.textContent = it.head;
      pop.append(h);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `menu-item${it.on ? ' on' : ''}${it.indent ? ' sub' : ''}`;
    b.disabled = !!it.disabled;
    b.innerHTML = `<span class="mi-title"></span>${it.meta ? '<span class="mi-meta"></span>' : ''}`;
    b.querySelector('.mi-title').textContent = it.text;
    if (it.meta) b.querySelector('.mi-meta').textContent = it.meta;
    if (it.title) b.title = it.title;
    b.addEventListener('click', (e) => { e.stopPropagation(); closePop(); it.click(); });
    pop.append(b);
  }
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + window.scrollX}px`;
  pop.style.top = `${r.bottom + 6 + window.scrollY}px`;
  popMenu.open = pop;
}
function closePop() { popMenu.open?.remove(); popMenu.open = null; }
document.addEventListener('pointerdown', (e) => { if (popMenu.open && !e.target.closest('.aw-pop')) closePop(); }, true);

// A yes/no box in the page's own style; resolves to the chosen key, or null when dismissed.
function choiceBox(text, choices) {
  return new Promise((done) => {
    const layer = document.createElement('div');
    layer.className = 'aw-box-layer';
    const box = document.createElement('div');
    box.className = 'aw-box';
    const p = document.createElement('p');
    p.textContent = text;
    const row = document.createElement('div');
    row.className = 'aw-box-row';
    const finish = (v) => { layer.remove(); document.removeEventListener('keydown', esc, true); done(v); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
    for (const c of choices) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn${c.primary ? ' primary' : ''}`;
      b.textContent = c.text;
      b.addEventListener('click', () => finish(c.key));
      row.append(b);
    }
    layer.addEventListener('pointerdown', (e) => { if (e.target === layer) finish(null); });
    document.addEventListener('keydown', esc, true);
    box.append(p, row);
    layer.append(box);
    document.body.append(layer);
    row.querySelector('.primary, button')?.focus();
  });
}

const current = () => agentChoices.find((c) => c.key === agentWho);

function syncWho() {
  const c = current();
  // the member answering: a room member picked, or this conversation once it went into the room
  const member = agentConv?.room ? { label: agentConv.room.member, conv: agentConv } : c?.room ? { label: c.label, choice: c } : null;
  const accounts = agentChoices.filter((x) => !x.room && x.ok);
  const acct = (agentConv && accounts.find((x) => x.key === agentConv.backend))
    || (c && !c.room && c.ok ? c : accounts.find((x) => x.key === agentPrefs.account) || accounts[0]);
  const acctBtn = $('#aw-acct');
  acctBtn.textContent = acct ? `${acct.label} ▾` : '沒有可用的帳號';
  acctBtn.classList.toggle('on', !member && !!acct);
  acctBtn.disabled = !accounts.length;
  acctBtn.title = member ? '改用自己的帳號回（不找房間成員）' : '用哪個帳號回';
  const modelBtn = $('#aw-model');
  if (member) {
    const m = memberModel(member);
    modelBtn.textContent = `${m.text} ▾`;
    modelBtn.disabled = !m.can;
    modelBtn.title = m.can ? `換 ${member.label} 用的模型` : m.why;
  } else {
    const id = modelOf(acct);
    modelBtn.textContent = `${acct ? modelLabel(acct, id) || '預設' : '模型'} ▾`;
    modelBtn.disabled = !acct || !(acct.models || []).length;
    modelBtn.title = '這個帳號用哪個模型';
  }
  modelBtn.classList.toggle('on', !!member || !!acct);
  const memberBtn = $('#aw-member');
  memberBtn.hidden = !roomHere();
  memberBtn.textContent = member ? `@${member.label} ▾` : '房間成員 ▾';
  memberBtn.classList.toggle('on', !!member);
  memberBtn.classList.toggle('off', installing());   // the install helper answers with an account only
  memberBtn.title = installing() ? '安裝助手只用你自己的帳號；要找房間成員先開新對話' : member
    ? `房間裡的 ${member.label}：有自己的上下文，直接改歌檔${member.choice && !member.choice.online ? '（現在下線，訊息會留著）' : ''}`
    : `改找 ${roomHere()?.name || '房間'} 裡的成員`;
  // the conversation button
  const conv = $('#aw-conv');
  const name = agentConv ? agentConv.name : '新對話';
  conv.textContent = `${name.length > 10 ? `${name.slice(0, 10)}…` : name}${unsaved() ? '（未存）' : ''} ▾`;
  conv.title = unsaved() ? `還沒存的對話：${agentConv.name}（按「存成對話」留下來）`
    : agentConv ? `對話：${agentConv.name}（點開換別的對話）` : '之前的對話';
  conv.disabled = !!c?.room && !agentConv;
  // single-shot toggle and the save button
  $('#aw-single').checked = singleNow();
  $('#aw-single').disabled = !!c?.room || !!agentConv?.room || installing();
  const saveMain = $('#aw-save-main');
  const saveArrow = $('#aw-save-arrow');
  const forRoom = !!c?.room || !!agentConv?.room;
  const kept = !!agentConv && !unsaved();
  saveMain.disabled = forRoom || (kept && !roomHere());
  saveArrow.hidden = kept;
  saveArrow.disabled = forRoom || !roomHere();
  saveMain.textContent = kept ? (agentConv.room ? '已在房間' : '叫進房間') : '存成對話';
  saveMain.title = forRoom ? '房間成員本來就有自己的對話'
    : kept ? `把這個對話叫進 ${roomHere()?.name || '房間'}，之後在房間裡 @ 它`
      : unsaved() ? '把現在這段對話存起來，之後從「之前的對話」接回'
        : '從下一句開始記住前面聊過的，並存成對話（剛才單次的內容會帶過去）';
}
const unsaved = () => !!agentConv && agentConv.kept === false;
const roomHere = () => (agentChoices.roomInfo?.id ? agentChoices.roomInfo : null);

const vendorOf = (key) => agentChoices.find((x) => !x.room && x.key === key)?.vendor || '';
// true / false when the room says; undefined when it cannot (no answer, or it does not list it)
const memberOnline = (name) => {
  const m = agentChoices.roomInfo?.members?.find((x) => x.name === name);
  return m ? !!m.online : undefined;
};

function acctMenu() {
  if (busyNow()) return;
  // online in the room, a conversation keeps its vendor: the other vendor's accounts are greyed
  // not knowing is treated like online: only a member the room reports offline may change vendor
  const state = agentConv?.room ? memberOnline(agentConv.room.member) : false;
  const locked = state !== false ? vendorOf(agentConv.backend) : '';
  const items = agentChoices.filter((x) => !x.room && x.ok).map((c) => ({
    text: c.label, on: c.key === (agentConv ? agentConv.backend : agentWho),
    meta: locked && c.vendor !== locked ? (state === undefined ? '查不到它在房間的狀態：等一下再試' : '它在房間裡上線中：先下線才能換廠商')
      : modelLabel(c, modelOf(c)) || '',
    disabled: !!locked && c.vendor !== locked,
    click: () => pickAccount(c, modelOf(c)) }));
  popMenu($('#aw-acct'), items);
}

function modelMenu() {
  if (busyNow()) return;
  const c = current();
  const member = agentConv?.room ? { label: agentConv.room.member, conv: agentConv } : c?.room ? { label: c.label, choice: c } : null;
  if (member) {
    const m = memberModel(member);
    if (!m.can) return;
    popMenu($('#aw-model'), m.models.map((x) => ({ text: x.label, on: x.id === m.id, click: () => setMemberModel(member, x.id) })));
    return;
  }
  const acct = c && !c.room ? c : null;
  if (!acct) return;
  popMenu($('#aw-model'), (acct.models || []).map((m) => ({ text: m.label, on: modelOf(acct) === m.id, click: () => pickAccount(acct, m.id) })));
}

function memberMenu() {
  if (busyNow()) return;
  const members = agentChoices.filter((x) => x.room);
  if (!members.length) { popMenu($('#aw-member'), [{ text: '房間裡沒有成員', disabled: true }]); return; }
  popMenu($('#aw-member'), members.map((c) => ({ text: c.label, meta: c.online ? '' : '下線中，訊息會留著',
    on: (c.key === agentWho && !agentConv) || agentConv?.room?.member === c.label, click: () => pickRoom(c) })));
}

// The model a room member answers with, and whether this page may change it.
function memberModel(member) {
  const info = member.conv ? { account: roomAccountOf(member.conv), model: member.conv.model }
    : agentChoices.roomInfo?.members?.find((m) => m.name === member.label) || {};
  const acct = agentChoices.find((x) => !x.room && x.key === (member.conv ? member.conv.backend : info.account_key));
  const models = acct?.models || [];
  const pending = memberModelSet.get(member.label);
  if (pending && (pending.model === (info.model || "") || Date.now() - pending.at > 60000)) memberModelSet.delete(member.label);
  const id = memberModelSet.get(member.label)?.model ?? info.model ?? '';
  const text = id ? (acct ? modelLabel(acct, id) : id) : '帳號預設';
  if (!member.conv && !info.background) return { text: '在它自己的視窗裡選', can: false, why: `${member.label} 是自己開視窗的對話：在它的視窗裡換模型（/model）`, models, id };
  if (!models.length) return { text, can: false, why: '這台電腦沒有它那個帳號的模型清單', models, id };
  return { text, can: true, why: '', models, id };
}
const roomAccountOf = (conv) => conv.backend;
// member -> {model, at}: a model just set, shown until the room reports it (it refreshes every few seconds)
const memberModelSet = new Map();

async function setMemberModel(member, model) {
  if (busyNow()) return;
  try {
    const url = member.conv ? `/api/agent/convs/${member.conv.id}/model` : '/api/agent/room/model';
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, name: member.label }) });
    const out = await res.json();
    if (!res.ok) { say('err', `沒有換成：${out.error}`); return; }
    if (member.conv) await takeConv(out);
    else memberModelSet.set(member.label, { model, at: Date.now() });
    say('it', `${member.label} 改用 ${model}，下一輪開始用`);
    await loadAgents();
  } catch (err) {
    say('err', `沒有換成：${err.message || err}`);
  }
}

// The one place a conversation the server sent back is taken in: the conversation going on, its line
// in the list, a warning it carries, and (by default) the room's view of it (online or not).
// The one place the conversation going on changes. What is typed in the box belongs to the
// conversation it was typed for: it stays with it, and comes back when that conversation does.
// Any conversation other than the install helper ends the helper; commands proposed by any other
// conversation than the one now going on are retired.
const drafts = new Map();   // conversation id, or 'new' / 'install' before one exists → what was typed
const draftKey = () => agentConv?.id || (installNext ? 'install' : 'new');
function setConv(v) {
  moveDraft(() => {
    agentConv = v;
    if (v?.purpose !== 'install') installNext = false;
  });
  retireRuns();
}
// Every change of whom the box is for goes through here: the draft of the one left is kept, the
// draft of the one taken up comes back.
function moveDraft(change) {
  const box = $('#agent-msg');
  const before = draftKey();
  drafts.set(before, box.value);
  change();
  const after = draftKey();
  if (after !== before) box.value = drafts.get(after) || '';
}

async function takeConv(conv, { refresh = true } = {}) {
  const { warning, ...clean } = conv;
  setConv(clean);
  agentConvs = [clean, ...agentConvs.filter((v) => v.id !== clean.id)];
  if (warning) say('err', warning);
  if (refresh) await loadAgents();
  syncWho();
}

// Anything that changes who answers or which conversation goes on waits while it answers.
let roomPosting = false;   // a message to a room member is on its way (until the room acknowledges it)
function busyNow() {
  const busy = agentBusy || roomPosting;
  if (busy) say('err', '它還在回，等回完再換');
  return busy;
}

async function leaveUnsaved() {
  if (busyNow()) return false;
  if (!unsaved()) return 'none';
  const pick = await choiceBox(`「${agentConv.name}」還沒存成對話。離開的話：`, [
    { key: 'save', text: '存成對話', primary: true }, { key: 'drop', text: '捨棄' }, { key: null, text: '取消' }]);
  if (pick === null) return false;
  try {
    if (pick === 'save') {
      const res = await fetch(`/api/agent/convs/${agentConv.id}/keep`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error((await res.json()).error);
      say('it', `存成對話「${agentConv.name}」，從「之前的對話」可以接回`);
    } else {
      const res = await fetch(`/api/agent/convs/${agentConv.id}/drop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error((await res.json()).error);
      agentConvs = agentConvs.filter((v) => v.id !== agentConv.id);
      say('it', `捨棄了「${agentConv.name}」`);
    }
  } catch (err) {
    say('err', `${pick === 'save' ? '沒有存到' : '沒有捨棄'}：${err.message || err}`);
    return false;
  }
  delete agentPrefs.unsaved;
  saveAgentPrefs();
  await loadAgents();
  return pick === 'save' ? 'saved' : 'dropped';
}

async function pickAccount(c, model) {
  if (busyNow()) return;
  if (agentConv && agentConv.backend === c.key && model && model !== agentConv.model) {
    // same account, another model: the conversation itself changes model (failing, nothing changes)
    try {
      const res = await fetch(`/api/agent/convs/${agentConv.id}/model`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
      const out = await res.json();
      if (!res.ok) { say('err', `沒有換成：${out.error}`); return; }
      await takeConv(out);
    } catch (err) {
      say('err', `沒有換成：${err.message || err}`);
      return;
    }
  }
  if (agentConv && agentConv.backend !== c.key) {
    if (vendorOf(agentConv.backend) === c.vendor) {
      // same vendor: the same conversation goes on under the other login (in the room: re-adopted)
      try {
        const res = await fetch(`/api/agent/convs/${agentConv.id}/account`, { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: c.key, model }) });
        const out = await res.json();
        if (!res.ok) { say('err', `沒有換成：${out.error}`); return; }
        say('it', `接下來用 ${c.label} 接著同一段對話`);
        await takeConv(out);
      } catch (err) {
        say('err', `沒有換成：${err.message || err}`);
        return;
      }
    } else if (agentConv.room) {
      // the other vendor cannot go on with it: online in the room it stays; offline it leaves the room
      const state = memberOnline(agentConv.room.member);
      if (state !== false) { say('err', state === undefined ? '查不到它在房間的狀態：等一下再試' : '它在房間裡上線中：先讓它下線才能換廠商'); return; }
      const pick = await choiceBox(`換到 ${c.label} 會把 @${agentConv.room.member} 移出房間，並開一段新對話（兩家的對話紀錄不相通）。`, [
        { key: 'go', text: '換', primary: true }, { key: null, text: '取消' }]);
      if (pick === null) return;
      const res = await fetch(`/api/agent/convs/${agentConv.id}/leave`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) { say('err', `移不出房間：${(await res.json()).error}`); return; }
      leaveConv();
      say('it', `移出房間了；換成 ${c.label}，接下來是新的對話`);
    } else {
      if (!(await leaveUnsaved())) return;
      leaveConv();
      say('it', `換成 ${c.label}，接下來是新的對話（兩家的對話紀錄不相通）`);
    }
  }
  agentPrefs.models[c.key] = model;
  agentPrefs.account = c.key;
  agentWho = c.key;
  agentPrefs.who = c.key;
  saveAgentPrefs();
  syncWho();
}

async function pickRoom(c) {
  if (busyNow()) return;
  if (installing()) { toast('安裝助手只用你自己的帳號；要找房間成員先開新對話'); return; }
  if (agentConv) {
    if (!(await leaveUnsaved())) return;
    leaveConv();
  }
  agentWho = c.key;
  agentPrefs.who = c.key;
  saveAgentPrefs();
  syncWho();
}

function leaveConv() {
  setConv(null); agentRoomAfter = false; agentKeepNext = false; agentLoose = [];
  delete agentPrefs.unsaved;
  saveAgentPrefs();
}

function convMenu() {
  if (busyNow()) return;
  const items = [{ text: '新對話', meta: '從頭開始', on: !agentConv && !installNext, click: async () => {
    if (agentConv || installNext) {
      if (agentConv && !(await leaveUnsaved())) return;
      leaveConv();                                    // also ends an install helper not yet started
      say('it', '開始新的對話');
    }
    syncWho();
  } }];
  for (const v of agentConvs.filter((x) => x.kept !== false)) {
    const who = agentChoices.find((c) => c.key === v.backend);
    items.push({ text: v.name, on: agentConv?.id === v.id,
      meta: v.room ? `在房間：${v.room.member}` : `${who?.label || v.backend} · ${modelLabel(who, v.model) || '預設'} · ${v.updated.slice(5, 16).replace('T', ' ')}`,
      click: async () => {
        if (agentConv?.id !== v.id && !(await leaveUnsaved())) return;
        useConv(v);
      } });
  }
  popMenu($('#aw-conv'), items);
}

function useConv(v) {
  setConv(v);
  agentRoomAfter = false;
  agentLoose = [];
  agentPrefs.account = v.backend;
  if (v.model) agentPrefs.models[v.backend] = v.model;
  if (!v.room) {
    agentWho = v.backend;
    agentPrefs.who = v.backend;
    agentSingle = false;
    agentPrefs.single = false;
  }
  saveAgentPrefs();
  say('it', v.room ? `「${v.name}」在房間裡叫 ${v.room.member}，接下來的話送到房間給它`
    : `接回${v.kept === false ? '還沒存的' : ''}對話「${v.name}」（前面聊過的它記得，這裡不重播）`);
  syncWho();
}

async function loadAgents() {
  // until the list is here there is nothing to pick: an early click would open an empty menu
  for (const id of ['#aw-acct', '#aw-model', '#aw-member']) $(id).disabled = true;
  try {
    const d = await (await fetch('/api/agent')).json();
    agentChoices = (d.backends || []).map((b) => ({ ...b }));
    for (const msg of d.problems || []) if (!agentProblemsShown.has(msg)) { agentProblemsShown.add(msg); say('err', msg); }
    agentChoices.roomInfo = d.room || null;
    for (const m of d.room?.members || []) agentChoices.push({ key: `room:${m.name}`, label: m.name, ok: true, room: true, online: m.online });
    agentConvs = d.convs || [];
    if (agentConv) setConv(agentConvs.find((v) => v.id === agentConv.id) || agentConv);
    // a conversation that was going on, not saved, when the page was reloaded: carry on with it
    const left = !agentConv && agentPrefs.unsaved && agentConvs.find((v) => v.id === agentPrefs.unsaved && v.kept === false);
    if (left) useConv(left);
    $('#agent-state').textContent = d.room?.id ? `在 ${d.room.name}（${d.room.id}）` : '';
  } catch {
    agentChoices = [];
    $('#agent-state').textContent = '要用 tools/serve.py 開伺服器才有 agent';
  }
  if (!agentChoices.some((c) => c.key === agentWho && c.ok)) agentWho = agentChoices.find((c) => c.ok)?.key || agentWho;
  $('#aw-member').disabled = false;
  syncWho();
}

$('#aw-acct').addEventListener('click', acctMenu);
$('#aw-model').addEventListener('click', modelMenu);
$('#aw-member').addEventListener('click', memberMenu);
$('#aw-conv').addEventListener('click', convMenu);
$('#aw-single').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (busyNow()) { e.target.checked = !on; return; }
  // turning "single" back on leaves the conversation: one that was not saved asks first
  if (on && agentConv && !agentConv.room) {
    e.target.checked = false;
    const left = await leaveUnsaved();
    if (!left) return;
    e.target.checked = true;
    if (left === 'none') say('it', `離開對話「${agentConv.name}」（已存，從對話選單可以接回）`);
    leaveConv();
  }
  agentSingle = on;
  agentPrefs.single = on;
  saveAgentPrefs();
  syncWho();
});
$('#aw-save-main').addEventListener('click', () => (agentConv && !unsaved() ? callIntoRoom() : startSaving(false)));
$('#aw-save-arrow').addEventListener('click', () => popMenu($('#aw-save-arrow'), [
  { text: '存成對話', meta: '只存，不進房間', click: () => startSaving(false) },
  { text: '存成對話並放進房間', meta: roomHere() ? `回完第一句就進 ${roomHere().name}` : '這個寫歌器沒有接著房間', disabled: !roomHere(), click: () => startSaving(true) },
]));

async function startSaving(intoRoom) {
  if (busyNow()) return;
  if (unsaved()) {   // a conversation going on: save it now
    const res = await fetch(`/api/agent/convs/${agentConv.id}/keep`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const out = await res.json();
    if (!res.ok) { say('err', `沒有存到：${out.error}`); return; }
    await takeConv(out);
    delete agentPrefs.unsaved;
    saveAgentPrefs();
    say('it', `存成對話「${out.name}」`);
    await loadAgents();
    if (intoRoom) await callIntoRoom();
    return;
  }
  agentKeepNext = true;
  agentSingle = false;
  agentPrefs.single = false;
  saveAgentPrefs();
  agentRoomAfter = intoRoom;
  say('it', `下一句開始存成對話${agentLoose.length ? '（剛才單次的內容會一起帶過去）' : ''}${intoRoom ? '，回完就叫進房間' : ''}`);
  syncWho();
}

async function callIntoRoom() {
  if (!agentConv || agentConv.room) return;
  if (installing()) { say('err', '安裝助手的對話不放進房間（它要你在這台電腦按執行）'); agentRoomAfter = false; return; }
  try {
    const res = await fetch(`/api/agent/convs/${agentConv.id}/room`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const out = await res.json();
    if (!res.ok) { say('err', `進不了房間：${out.error}`); return; }
    await takeConv(out);
    say('it', `「${out.name}」進了 ${roomHere()?.name || '房間'}，叫 ${out.room.member}；接下來的話送到房間給它`);
    await loadAgents();
  } catch (err) {
    say('err', `進不了房間：${err.message || err}`);
  }
}

function syncSelectionNote() {
  const list = [...picked].sort((a, b) => a - b);
  $('#aw-sel').innerHTML = list.length
    ? `會附上選的 <b>${list.length} 格</b>（${beatName(gridToTrack(list[0]))}${list.length > 1 ? ` → ${beatName(gridToTrack(list[list.length - 1]))}` : ''}）`
    : '沒有選格子：它會看整首';
}

function openAgent() {
  agentWin.hidden = false;
  agentDot.classList.remove('unread');
  placeWin(agentPrefs.x ?? 24, agentPrefs.y ?? window.innerHeight - agentWin.offsetHeight - 16);
  syncSelectionNote();
  const loaded = loadAgents();
  $('#agent-msg').focus({ preventScroll: true });
  return loaded;
}

function placeWin(x, y) {
  const w = agentWin.offsetWidth || 420;
  const h = agentWin.offsetHeight || 300;
  const left = Math.min(Math.max(4, x), window.innerWidth - w - 4);
  // all of it on screen (the send button is at the bottom), as far as the screen is tall enough
  const top = Math.max(4, Math.min(y, window.innerHeight - h - 4));
  agentWin.style.left = `${left}px`;
  agentWin.style.top = `${top}px`;
  return [left, top];
}

agentDot.addEventListener('click', () => (agentWin.hidden ? openAgent() : (agentWin.hidden = true)));
$('#aw-close').addEventListener('click', () => { agentWin.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !agentWin.hidden && e.target.closest('#agent-win')) agentWin.hidden = true; });

// drag the window by its head; it stays where it was left
$('.aw-head').addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  e.preventDefault();
  const r = agentWin.getBoundingClientRect();
  const dx = e.clientX - r.left;
  const dy = e.clientY - r.top;
  const move = (ev) => { [agentPrefs.x, agentPrefs.y] = placeWin(ev.clientX - dx, ev.clientY - dy); };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    saveAgentPrefs();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

// The dot sits left of a row: the one playing, else the picked one, else the first one in view.
function placeDot() {
  cancelAnimationFrame(placeDot.raf);
  placeDot.raf = requestAnimationFrame(() => {
    if (!grid.cells) return;
    let row = null;
    const at = transport.playing && grid.now ? grid.now.beat : picked.size ? Math.min(...picked) : null;
    if (at !== null) row = grid.cellEl(at)?.closest('.row');
    if (!row) {
      for (const el of document.querySelectorAll('#grid .row')) {
        if (el.getBoundingClientRect().bottom > 70) { row = el; break; }
      }
    }
    if (!row) return;
    const r = row.getBoundingClientRect();
    const dot = $('#agent-dot');   // (also called from early in the page's start)
    dot.style.left = `${Math.max(12, r.left - 12) + window.scrollX}px`;
    dot.style.top = `${r.top + r.height / 2 + window.scrollY}px`;
  });
}
window.addEventListener('scroll', () => { if (!transport.playing && !picked.size) placeDot(); }, { passive: true });
window.addEventListener('resize', placeDot);

let agentBusy = false;
$('#agent-send').addEventListener('click', sendAgent);
$('#agent-msg').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); sendAgent(); }
});

async function sendAgent() {
  const text = $('#agent-msg').value.trim();
  if (!text || busyNow()) return;
  // a saved conversation that went into the room is a room member now
  const choice = agentConv?.room ? { key: `room:${agentConv.room.member}`, label: agentConv.room.member, ok: true, room: true, online: true }
    : agentChoices.find((c) => c.key === agentWho);
  if (!choice?.ok) { say('err', '先選一個 agent'); return; }
  const install = installing();     // the install helper: no grid, it proposes commands
  if (install && choice.room) { say('err', '安裝助手只用你自己的帳號，不交給房間成員：先在帳號鈕選一個帳號'); return; }
  const selection = install ? '' : selectionText(song, picked);
  say('me', text + (selection ? `\n（附上選的 ${picked.size} 格）` : ''));
  $('#agent-msg').value = '';
  if (choice.room) { await sendToRoom(choice, text, selection); return; }
  const model = modelOf(choice);
  const single = singleNow();
  // single-shot writing turns carried into a conversation that starts now (not into the install helper)
  const history = !single && !install && !agentConv && agentLoose.length ? agentLoose.join('\n') : '';
  agentBusy = true;
  agentDot.classList.add('busy');
  $('#agent-send').disabled = true;
  const wait = say('wait', install ? `${choice.label} 在看結果` : `${choice.label} 在看格子`);
  const sentConv = agentConv?.id || '';
  // a pasted draft (several lines, or section headers) goes as lyrics; a short line is an instruction
  const looksLikeDraft = !install && (text.split('\n').length >= 4 || /^(hook|verse|v\d|pre-?hook)/im.test(text));
  const started = performance.now();
  try {
    const res = await fetch('/api/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backend: choice.key, model, grid: install ? '' : gridText(song), selection,
        ...(install ? { purpose: 'install' } : {}),
        message: looksLikeDraft ? '' : text, lyrics: looksLikeDraft ? text : '',
        single, conv: agentConv?.id || '', history, keep: agentKeepNext }),
    });
    const out = await res.json();
    wait.remove();
    if (sentConv && agentConv?.id !== sentConv) return;   // the page moved on while it answered
    if (out.dropped) { say('err', out.error); leaveConv(); syncWho(); return; }   // dropped elsewhere meanwhile
    if (out.conv && !single) {
      const fresh = !agentConv;
      takeConv(out.conv, { refresh: false });
      if (!install) agentLoose = [];
      agentKeepNext = false;
      if (fresh && out.conv.kept !== false) say('it', `存成對話「${out.conv.name}」`);
      if (out.conv.kept === false) agentPrefs.unsaved = out.conv.id;
      else delete agentPrefs.unsaved;
      saveAgentPrefs();
      syncWho();
    }
    if (!out.ok) { say('err', `${install ? '沒有回答' : '沒有改'}：${out.error}`); return; }
    if (install) {
      sayReply(out.result.reply || '（沒有回答）');
      if (agentWin.hidden) agentDot.classList.add('unread');
      return;
    }
    remember('agent', { who: choice.key, message: text });
    const r = applyAgent(song, out.result);
    song = r.song;
    syncControls();
    changed();
    const secs = Math.round((performance.now() - started) / 1000);
    say('it', `${out.result.reply || '改好了'}\n（${choice.label} · ${modelLabel(choice, model) || '預設'}，改了 ${r.bars} 小節，${secs} 秒；不要的話按 Ctrl+Z）`);
    if (single) agentLoose.push(`使用者：${text}`, `助手：${out.result.reply || '（改了格子）'}`);
    if (agentRoomAfter && agentConv && !agentConv.room) { agentRoomAfter = false; await callIntoRoom(); }
    if (agentWin.hidden) agentDot.classList.add('unread');
  } catch (err) {
    wait.remove();
    say('err', `連不上 agent：${err.message || err}`);
  } finally {
    agentBusy = false;
    agentDot.classList.remove('busy');
    $('#agent-send').disabled = false;
  }
}

// A room member answers in the room, maybe minutes later: watch for its posts after ours.
const roomShown = new Set();   // room posts already shown in the window (by seq)
async function sendToRoom(choice, text, selection) {
  const name = choice.label;
  let seq;
  roomPosting = true;   // from here until the room has it: saving the song first is part of sending
  try {
    await files.flush();   // it reads the file: let it see what is on screen
    const res = await fetch('/api/agent/room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, message: text, song: files.id, selection }),
    });
    const out = await res.json();
    if (!res.ok) { say('err', out.error || '送不到房間'); return; }
    seq = out.seq;
  } catch (err) {
    say('err', `送不到房間：${err.message || err}`);
    return;
  } finally {
    roomPosting = false;
  }
  const wait = say('wait', `已送到房間，等 ${name} 回${choice.online ? '' : '（它現在下線，上線後才會看到）'}`);
  // One watcher per member: messages sent while it is still answering wait in line, and each of
  // its answers (by room seq, shown once) settles the oldest one, however the answers arrive.
  let w = roomWatch.get(name);
  if (!w) { w = { since: seq, waits: [] }; roomWatch.set(name, w); }
  w.waits.push(wait);
  w.until = Date.now() + 30 * 60 * 1000;
  keepWatches();
  agentDot.classList.add('busy');
  if (!w.running) { w.running = true; setTimeout(() => watchRoom(name), 3000); }
}

const roomWatch = new Map();   // member name -> {since, waits: [elements], until, running}
// Kept across a reload: a page reloaded right after sending still picks up the answers.
function keepWatches() {
  const out = {};
  for (const [name, w] of roomWatch) out[name] = { since: w.since, n: w.waits.length, until: w.until };
  localStorage.setItem('hfl-room-watch', JSON.stringify(out));
}
function resumeWatches() {
  let kept = {};
  try { kept = JSON.parse(localStorage.getItem('hfl-room-watch') || '{}'); } catch { /* none */ }
  for (const [name, k] of Object.entries(kept)) {
    if (!(k.n > 0) || Date.now() > k.until || roomWatch.has(name)) continue;
    const waits = Array.from({ length: k.n }, () => say('wait', `等 ${name} 回（重新整理前送出的）`));
    roomWatch.set(name, { since: k.since, waits, until: k.until, running: true });
    agentDot.classList.add('busy');
    watchRoom(name);
  }
}
async function watchRoom(name) {
  const w = roomWatch.get(name);
  try {
    const d = await (await fetch(`/api/agent/room?name=${encodeURIComponent(name)}&since=${w.since}`)).json();
    for (const r of d.replies || []) {
      w.since = Math.max(w.since, r.seq);
      if (roomShown.has(r.seq)) continue;
      roomShown.add(r.seq);
      w.waits.shift()?.remove();
      say('it', `${name}：${r.text.replace(/^@\S+\s*/, '')}`);
      if (agentWin.hidden) agentDot.classList.add('unread');
      // one answer may cover several messages: the rest wait a little longer, not half an hour
      if (w.waits.length) w.until = Math.min(w.until, Date.now() + 5 * 60 * 1000);
    }
    keepWatches();
  } catch { /* keep trying */ }
  if (w.waits.length && Date.now() < w.until) { setTimeout(() => watchRoom(name), 3000); return; }
  if (w.waits.length) say('err', `${name} 沒有再回，房間裡看得到後續`);
  for (const el of w.waits) el.remove();
  roomWatch.delete(name);
  keepWatches();
  if (![...roomWatch.values()].length) agentDot.classList.remove('busy');
}
resumeWatches();

// ---------- save / load files ----------

// The copy to hand on is one .hfl: the song and its beat together. Without the local server
// there is no beat file to pack, so it is the song alone (.hfl.json).
$('#export').addEventListener('click', async () => {
  const name = (song.title || 'highflowlab').replace(/[\\/:*?"<>|]/g, '_');
  if (!files.on) { download(`${name}.hfl.json`, JSON.stringify(song, null, 1)); return; }
  await files.flush();
  const a = document.createElement('a');
  a.href = `/api/bundle/${encodeURIComponent(files.id)}`;
  a.download = `${name}.hfl`;
  document.body.append(a);
  a.click();
  a.remove();
  toast(`下載 ${name}.hfl（歌＋beat 一包）`);
});
$('#import').addEventListener('click', () => $('#import-file').click());
// A song file from disk becomes a new song of its own; the one open stays as it is.
// (Without the local server there is only one song, so it replaces it, one Ctrl+Z away.)
$('#import-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  // a .hfl (zip: the song and its beat) goes to the server whole and comes back as a new song
  const head = new Uint8Array(await f.slice(0, 2).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (!files.on) { toast('.hfl 要用 tools/serve.py 開的頁面才打得開'); return; }
    toast(`讀取 ${f.name}…`);
    try {
      const r = await fetch(`/api/bundle?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      const out = await r.json();
      if (!r.ok) { toast(out.error || '打不開這個檔案'); return; }
      toast(`開成新的一首：${out.id}${out.beat ? '（含 beat）' : ''}`);
      switchSong(out.id);
    } catch (err) {
      toast(`打不開：${err.message || err}`);
    }
    return;
  }
  let opened;
  try {
    opened = normalizeSong(JSON.parse(await f.text()));
  } catch {
    toast('這個檔案不是 highflowlab 的歌');
    return;
  }
  if (files.on) {
    const title = opened.title || f.name.replace(/\.hfl\.json$|\.json$/i, '');
    try {
      const made = await files.create(title, opened);
      toast(`開成新的一首：${made.id}`);
      switchSong(made.id);
    } catch (err) {
      toast(`沒有開成：${err.message || err}`);
    }
    return;
  }
  remember('import-file');
  song = opened;
  closeEditor();
  syncControls();
  changed();
  toast(`已開啟 ${f.name}（Ctrl+Z 回到原本的）`);
});
$('#copy-draft').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(toFourBeatDraft(song));
    toast('四拍稿已複製');
  } catch {
    toast('瀏覽器不讓複製，請手動選取');
  }
});

// ---------- song files on the local server ----------

function persist() {
  saveSong(song);
  files.save(song);
  followTitle();
  clearTimeout(editTimer);
  editTimer = setTimeout(flushEdit, 1500);
}

// Open the song's file (moving the song this browser had into a file the first time),
// then its beat. Without the server everything stays in the browser.
async function connectFiles() {
  const list = await files.list();
  if (!list) {
    const saved = await loadBeat();
    if (saved?.blob) takeFile(new File([saved.blob], saved.name), false);
    return;
  }
  // the tab's address names its song (?song=…), so tabs can each have their own;
  // without one, the song this browser had open last
  const asked = new URLSearchParams(location.search).get('song');
  if (asked && !list.some((s) => s.id === asked)) toast(`找不到「${asked}」這首，先開上次的`);
  let id = asked && list.some((s) => s.id === asked) ? asked : SongFiles.current();
  let moved = false;
  if (!id || !list.some((s) => s.id === id)) {
    // a song kept only in this browser moves into a file the first time, when there are none yet
    if (browserSong && !list.length) {
      id = (await files.create(song.title || '未命名', song)).id;
      moved = true;
    } else if (list.length) {
      id = list[0].id;
    } else {
      id = (await files.create('未命名', song)).id;
    }
  }
  const got = await files.open(id);
  if (!got) { toast('打不開歌的檔案，先用瀏覽器裡的'); return; }
  history.replaceState(null, '', songUrl(id));
  watchTabs(id);
  song = normalizeSong(got);
  document.title = `${song.title || id} · highflowlab`;
  followTitle(0);   // a song filed before its title arrived (e.g. 未命名 with a title) gets its name now
  logged = editState(song);
  syncControls();
  changed(true, false);
  syncSongMenu(list, id);
  const blob = await files.beat();
  if (blob) {
    takeFile(new File([blob], song.beat || 'beat'), false);
  } else if (moved) {
    const saved = await loadBeat();   // the beat this browser kept for the song it had
    if (saved?.blob) {
      const file = new File([saved.blob], saved.name);
      if (await files.putBeat(file)) song.beat = saved.name;
      takeFile(file, false);
    }
  }
  if (moved) toast(`這首歌搬進檔案了：${id}.hfl.json`);
}

// ---------- where the song is (status) ----------

// ---------- people: the song's owners, and who sings, from one list (people/ beside the songs) ----------

let peopleList = [];
// ---------- rhyme rules ----------
// Which kinds of rhyme the playing page counts and what it calls them (rhymerules.js). One set for
// every song: in a file beside the songs when the page has its server, else in this browser.
const RULES_KEY = 'highflowlab:rhyme-rules';
let rhymeRules = useRules(readStoredRules());
let rulesOnServer = false;
function readStoredRules() {
  try { return JSON.parse(localStorage.getItem(RULES_KEY) || 'null'); } catch { return null; }
}
async function loadRules() {
  try {
    const r = await fetch('/api/rhyme-rules');
    if (!r.ok) return;
    rulesOnServer = true;
    const stored = (await r.json()).rules;
    if (stored && Object.keys(stored).length) rhymeRules = useRules(stored);
  } catch { /* no server: this browser's copy */ }
}
let rulesSaving = Promise.resolve();
function setRules(rules) {
  rhymeRules = rules;
  const kept = savedRules(rules);
  try { localStorage.setItem(RULES_KEY, JSON.stringify(kept)); } catch { /* no storage */ }
  if (!rulesOnServer) return;
  rulesSaving = rulesSaving.then(async () => {
    const r = await fetch('/api/rhyme-rules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: kept }) });
    if (!r.ok) toast(`押法規則沒存到：${(await r.json().catch(() => ({}))).error || r.status}`);
  }).catch(() => toast('押法規則沒存到：連不到寫歌器的伺服器'));
}
function showRules() {
  openRules($('#rules'), rhymeRules, setRules, async (text) => (await choiceBox(text, [{ key: 'no', text: '取消' }, { key: 'yes', text: '確定', primary: true }])) === 'yes', () => setSplit(true));
}

async function loadPeople() {
  try {
    const r = await fetch('/api/people');
    if (r.ok) peopleList = (await r.json()).people || [];
  } catch { /* no server: no list */ }
  syncOwner();
}
async function savePerson(person) {
  const r = await fetch('/api/people', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ person }) });
  const out = await r.json();
  if (!r.ok) throw new Error(out.error || '存不了');
  peopleList = [...peopleList.filter((p) => p.id !== out.id), out].sort((x, y) => x.name.localeCompare(y.name));
  return out;
}
const personName = (id) => peopleList.find((p) => p.id === id)?.name || id;

function syncOwner() {
  const b = $('#owner');
  b.textContent = song.owner ? `${personName(song.owner)}${song.others.length ? ` +${song.others.length}` : ''}` : '所有者';
  b.classList.toggle('set', !!song.owner);
  b.title = song.owner ? `這首歌是 ${[song.owner, ...song.others].map(personName).join('、')} 的（點一下改）` : '這首歌是誰的';
}

const ownerPop = $('#owner-pop');
function setOwners(owner, others) {
  remember('owner');
  song = { ...song, owner, others: others.filter((x) => x && x !== owner) };
  changed();
  syncOwner();
}

function openOwner(editing = null) {
  ownerPop.replaceChildren();
  const add = (cls, text) => { const el = document.createElement('div'); el.className = cls; el.textContent = text; ownerPop.append(el); return el; };
  if (editing) { personForm(editing); return; }
  add('cp-head', '主要所有者');
  const list = document.createElement('div');
  list.className = 'pp-list';
  for (const p of peopleList) {
    const row = document.createElement('div');
    row.className = 'pp-row';
    const main = document.createElement('button');
    main.type = 'button';
    main.className = `pp-main${song.owner === p.id ? ' on' : ''}`;
    main.textContent = p.name;
    main.title = '設成主要所有者';
    main.addEventListener('click', () => { setOwners(song.owner === p.id ? '' : p.id, song.others); openOwner(); });
    const also = document.createElement('label');
    also.className = 'pp-also';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = song.others.includes(p.id);
    box.disabled = song.owner === p.id;
    box.addEventListener('change', () => setOwners(song.owner, box.checked ? [...song.others, p.id] : song.others.filter((x) => x !== p.id)));
    also.append(box, ' 也是所有者');
    const links = document.createElement('span');
    links.className = 'pp-links';
    for (const l of p.links || []) {
      const a = document.createElement('a');
      a.href = l.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = l.label || new URL(l.url, location.href).hostname;
      links.append(a);
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn small ghost';
    edit.textContent = '編輯';
    edit.addEventListener('click', () => openOwner(p));
    row.append(main, also, links, edit);
    list.append(row);
  }
  if (!peopleList.length) { const none = document.createElement('div'); none.className = 'pp-none'; none.textContent = '還沒有人物：先新增'; list.append(none); }
  ownerPop.append(list);
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'btn small';
  plus.textContent = '＋ 新增人物';
  plus.addEventListener('click', () => openOwner({ name: '', links: [], rules: '' }));
  ownerPop.append(plus);
  add('cp-head', 'Credit');
  add('pp-credit', 'credit 的格式之後補上，這裡先留著');
  ownerPop.hidden = false;
}

// A person's name, links (one per line: label then the address) and where their own rules are.
function personForm(person) {
  const head = document.createElement('div');
  head.className = 'cp-head';
  head.textContent = person.id ? `編輯 ${person.name}` : '新的人物';
  const name = document.createElement('input');
  name.className = 'ed-text'; name.placeholder = '名字'; name.value = person.name; name.maxLength = 60;
  const links = document.createElement('textarea');
  links.className = 'pp-text'; links.rows = 3;
  links.placeholder = '連結，一行一個：標籤 網址\n例：YouTube https://youtube.com/@…';
  links.value = (person.links || []).map((l) => `${l.label ? `${l.label} ` : ''}${l.url}`).join('\n');
  const rules = document.createElement('input');
  rules.className = 'ed-text'; rules.placeholder = '他的規則放哪（路徑或網址，可不填）'; rules.value = person.rules || '';
  const actions = document.createElement('div');
  actions.className = 'sg-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.className = 'btn small ghost'; cancel.textContent = '取消';
  cancel.addEventListener('click', () => openOwner());
  const ok = document.createElement('button');
  ok.type = 'button'; ok.className = 'btn small primary'; ok.textContent = '存';
  ok.addEventListener('click', async () => {
    if (!name.value.trim()) { name.focus(); toast('先打名字'); return; }
    const parsed = links.value.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
      const m = /^(.*?)\s*(https?:\/\/\S+)$/.exec(line);
      return m ? { label: m[1].trim(), url: m[2] } : { label: '', url: line };
    });
    try {
      const saved = await savePerson({ ...(person.id ? { id: person.id } : {}), name: name.value.trim(), links: parsed, rules: rules.value.trim() });
      if (!song.owner) setOwners(saved.id, song.others);   // the first person added becomes the owner
      syncOwner();
      openOwner();
    } catch (err) {
      toast(`沒有存到：${err.message || err}`);
    }
  });
  actions.append(cancel, ok);
  ownerPop.append(head, name, links, rules, actions);
  ownerPop.hidden = false;
  name.focus();
}

$('#owner').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!ownerPop.hidden) { ownerPop.hidden = true; return; }
  const r = $('#owner').getBoundingClientRect();
  ownerPop.style.left = `${Math.max(8, r.left + window.scrollX - 120)}px`;
  ownerPop.style.top = `${r.bottom + window.scrollY + 8}px`;
  openOwner();
});
document.addEventListener('pointerdown', (e) => {
  if (!ownerPop.hidden && !e.target.closest('#owner-pop, #owner')) ownerPop.hidden = true;
});

const statusMenu = $('#status-menu');

// The audio is named by where the song is (beat / 歌曲 / 音檔) wherever the page shows it.
function syncAudioNames() {
  const name = audioKind(song.status).name;
  const kind = /^[a-z]/i.test(name) ? ` ${name} ` : name;   // a Latin word gets spaces around it
  $('#beat-on').textContent = name === 'beat' ? 'Beat' : name;
  $('#beat-vol').setAttribute('aria-label', `${kind}音量`.trim());
  $('#beat-pick').textContent = `選${kind}`.trim();
  if (!transport.buffer) $('#beat-name').textContent = `把${kind}拖進來，或按左邊選檔案`;
  $('#bpm-detect').title = `從${kind}的聲音偵測 BPM`;
}

// ---------- stems: a song split into beat and vocals (cloud by default; a local model if installed) ----------
// state: none → working → ready | failed. Open plays the two stems, closed the original; switching
// while playing carries on from the same moment. The server keeps the stems by the audio's content.
let stems = { state: 'none', open: false };
let stemsFor = '';          // the song id the stems state belongs to
let stemsPoll = null;

function syncStems() {
  if (stemsFor !== (files.id || '')) {   // another song now: what was split belongs to the last one
    stems = { state: 'none', open: false };
    transport.stems = null;
    if (transport.useStems) transport.setUseStems(false);
  }
  const isSong = audioKind(song.status).key === 'song' && !!transport.buffer && files.on;
  const b = $('#stems-btn');
  b.hidden = !isSong;
  b.textContent = stems.state === 'working' ? '分軌中…' : stems.open ? '收回' : '分軌';
  b.classList.toggle('on', stems.open);
  b.classList.toggle('working', stems.state === 'working');
  b.title = stems.open ? '收回：播原本的歌曲' : stems.state === 'ready' ? '展開 beat 和人聲兩軌' : '把歌曲拆成 beat 和人聲兩軌，各自調音量';
  $('#stems').hidden = !(isSong && stems.open);
  const failed = isSong && stems.state === 'failed';
  $('#stems-fail').hidden = !failed;
  if (failed) {
    $('#stems-fail span').textContent = stems.reason === 'input' ? `這個音檔沒辦法分軌：${stems.error}`
      : stems.reason === 'local' ? '本機分軌沒有成功，請稍後再試。' : '雲端分軌目前無法使用，請稍後再試。';
    $('#stems-install').hidden = stems.reason === 'input';
    $('#stems-install').textContent = stems.local ? '讓 AI 幫我檢查本機分軌模型' : '讓 AI 幫我安裝本機分軌模型';
    $('#stems-fail').title = stems.error || '';
  }
}

// The song or its audio changed: forget what was split for the last one, ask the server about this one.
async function checkStems() {
  clearTimeout(stemsPoll);
  transport.stems = null;
  if (transport.useStems) transport.setUseStems(false);
  stems = { state: 'none', open: false };
  stemsFor = files.id || '';
  syncStems();
  if (!stemsFor || !transport.buffer) return;
  await followStems(await stemsCall('GET'));
}

async function stemsCall(method) {
  try {
    const r = await fetch(`/api/stems/${encodeURIComponent(stemsFor)}`, { method });
    return r.ok ? await r.json() : { state: 'none' };
  } catch {
    return { state: 'none' };
  }
}

async function followStems(out) {
  const asked = stemsFor;
  if (asked !== files.id) return;
  if (out.state === 'ready') {
    try {
      const [beat, vocals] = await Promise.all(['beat', 'vocals'].map(async (w) =>
        transport.decodeOnly(await (await fetch(`/api/stems/${encodeURIComponent(asked)}/${w}`)).arrayBuffer())));
      if (asked !== files.id) return;
      transport.stems = { beat, vocals };
      const opening = stems.state === 'working';   // just split because the writer asked: show it
      stems = { state: 'ready', open: opening };
      if (opening) transport.setUseStems(true);
    } catch (err) {
      stems = { state: 'failed', reason: 'input', error: `分好的兩軌讀不了（${err.message || err}）` };
    }
  } else if (out.state === 'working') {
    stems = { ...stems, state: 'working' };
    stemsPoll = setTimeout(async () => followStems(await stemsCall('GET')), 2000);
  } else if (out.state === 'failed') {
    stems = { state: 'failed', open: false, reason: out.reason, error: out.error, local: out.local };
  } else {
    stems = { state: 'none', open: false };
  }
  syncStems();
}

$('#stems-btn').addEventListener('click', async () => {
  if (stems.state === 'working') return;
  if (stems.state === 'ready') {
    stems.open = !stems.open;
    transport.setUseStems(stems.open);
    syncStems();
    return;
  }
  stems = { state: 'working', open: false };
  syncStems();
  await followStems(await stemsCall('POST'));
});
for (const [id, which] of [['#stem-beat', 'beat'], ['#stem-vocal', 'vocals']]) {
  $(id).addEventListener('input', (e) => transport.setStemLevel(which, Number(e.target.value)));
}

// ---------- install helper: a new agent conversation with a prepared prompt, sent by the person ----------
const INSTALL_PROMPT = `我想在這台電腦裝本機的分軌模型，給寫歌器把歌曲拆成 beat 和人聲兩軌用。

請你一步一步帶我做：
1. 先查這台電腦的作業系統、顯示卡和 Python 環境。
2. 依查到的結果，選最適合的安裝方式。
3. 安裝分軌工具和人聲模型，裝完拿一段 30 秒的音檔測一次，確認拆得出 beat 和人聲兩個檔。
4. 最後告訴我裝好了、寫歌器會怎麼用到它。

要執行的指令一次給一個；會改動電腦的（安裝、下載）先說明會做什麼、大概多大。`;


$('#stems-install').addEventListener('click', async () => {
  const pick = await choiceBox('會打開 AI 對話，並放好一段請 AI 帶你安裝本機分軌模型的說明。\n說明不會自動送出：你看過、按「送出」才開始。AI 要執行的每一行指令，也都要你按「執行」才會跑。', [
    { key: 'go', text: '打開', primary: true }, { key: null, text: '取消' }]);
  if (pick !== 'go') return;
  await openAgent();                       // the account list first: the helper needs one of them
  if (agentConv) {
    if (!(await leaveUnsaved())) return;
    leaveConv();
  }
  // the helper is a conversation with one of the writer's own accounts, never a room member
  const accounts = agentChoices.filter((x) => !x.room && x.ok);
  const acct = accounts.find((x) => x.key === agentWho) || accounts.find((x) => x.key === agentPrefs.account) || accounts[0];
  if (!acct) { say('err', '安裝助手要用你自己的 Claude 或 Codex 帳號，這裡還沒有可用的帳號（見 README 的 agent 設定）'); return; }
  agentWho = acct.key;
  moveDraft(() => { installNext = true; });   // a conversation of its own: each step builds on the last one's result
  say('it', '新對話：安裝本機分軌模型（原本的對話留在「之前的對話」）');
  syncWho();
  if (!$('#agent-msg').value.trim()) $('#agent-msg').value = INSTALL_PROMPT;   // a draft left in the helper stays as it was
  $('#agent-msg').focus();
});

// In the install conversation, ```run blocks in a reply become a command with a 執行 button.
function sayReply(text) {
  if (!text.includes('```run')) return say('it', text);
  const conv = agentConv?.id || '';        // the install conversation this reply came from
  const el = say('it', '');
  for (const [k, part] of text.split(/```run[^\n]*\n?([\s\S]*?)```/).entries()) {
    if (k % 2 === 0) { if (part.trim()) el.append(part.trim()); continue; }
    const cmd = document.createElement('div');
    cmd.className = 'run-cmd';
    cmd.textContent = part.trim();
    const bar = document.createElement('div');
    bar.className = 'run-bar';
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'btn small primary';
    go.textContent = '執行';
    const state = document.createElement('span');
    state.className = 'run-state';
    state.textContent = '看過再按：會在這台電腦上執行';
    bar.dataset.conv = conv;
    go.addEventListener('click', () => runCommand(part.trim(), bar, state, el));
    bar.append(go, state);
    el.append(cmd, bar);
  }
  agentLog.scrollTop = agentLog.scrollHeight;
  keepAgentOnScreen();
  return el;
}

const RUN_HEADERS = { 'Content-Type': 'application/json', 'X-HFL-Run': '1' };
// Still the install conversation that proposed this command (not left, dropped or replaced)?
const runStillHere = (bar) => !!bar.dataset.conv && agentConv?.id === bar.dataset.conv && installing();

// Leaving a conversation retires its commands: they cannot run, and nothing goes back.
function retireRuns() {
  for (const bar of agentLog.querySelectorAll('.run-bar')) {
    if (runStillHere(bar)) continue;
    bar.querySelector('button.primary')?.remove();
    const note = bar.querySelector('.run-state');
    if (note && !note.dataset.done) note.textContent = '這段安裝對話已經離開，不能再執行';
  }
}

async function runCommand(cmd, bar, state, el) {
  if (busyNow()) { toast('等目前這一步做完'); return; }
  if (!runStillHere(bar)) { retireRuns(); return; }
  bar.querySelector('button').remove();
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.className = 'btn small ghost';
  stop.textContent = '停止';
  bar.prepend(stop);
  const out = document.createElement('div');
  out.className = 'run-out';
  el.append(out);
  agentBusy = true;
  agentDot.classList.add('busy');
  $('#agent-send').disabled = true;
  let run;
  try {
    const r = await fetch('/api/agent/run', { method: 'POST', headers: RUN_HEADERS, body: JSON.stringify({ cmd, conv: bar.dataset.conv }) });
    run = await r.json();
    if (!r.ok) throw new Error(run.error || r.status);
    stop.addEventListener('click', () => fetch(`/api/agent/run/${run.id}/stop`, { method: 'POST', headers: RUN_HEADERS, body: '{}' }));
    while (!run.done) {
      state.textContent = `執行中…（${run.seconds} 秒）`;
      out.textContent = run.out.slice(-4000) || '…';
      out.scrollTop = out.scrollHeight;
      await new Promise((ok) => setTimeout(ok, 1000));
      run = await (await fetch(`/api/agent/run/${run.id}`)).json();
    }
  } catch (err) {
    run = { out: `沒有執行：${err.message || err}`, code: null };
  } finally {
    agentBusy = false;
    agentDot.classList.remove('busy');
    $('#agent-send').disabled = false;
  }
  stop.remove();
  out.textContent = run.out.slice(-4000) || '（沒有輸出）';
  state.dataset.done = '1';
  const back = runStillHere(bar);          // left meanwhile: the result is shown, and goes nowhere
  state.textContent = run.code === null ? '沒有執行' : `結束碼 ${run.code}${back ? ' · 結果傳給 AI' : ' · 安裝對話已離開，結果沒有傳出'}`;
  agentLog.scrollTop = agentLog.scrollHeight;
  // the result goes back to the agent at once: it decides the next step
  const tail = run.out.length > 6000 ? `…（前面省略）\n${run.out.slice(-6000)}` : run.out;
  if (!back) return;
  $('#agent-msg').value = `指令：${cmd}\n${run.code === null ? '沒有執行' : `結束碼 ${run.code}`}\n輸出：\n\`\`\`\n${tail || '（沒有輸出）'}\n\`\`\``;
  await sendAgent();
}

function syncStatus() {
  syncAudioNames();
  syncStems();
  syncOwner();
  const st = STATUSES.find((x) => x.key === song.status);
  const b = $('#status');
  b.textContent = st ? st.name : '標狀態';
  b.className = `status-btn${st ? ` set st-${st.key}` : ''}`;
  b.title = st ? `${st.name}：${st.note}（點一下改）` : '這首歌做到哪了';
}

$('#status').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!statusMenu.hidden) { statusMenu.hidden = true; return; }
  statusMenu.replaceChildren();
  for (const st of [...STATUSES, { key: '', name: '不標', note: '拿掉狀態' }]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `menu-item${(song.status || '') === st.key ? ' on' : ''}`;
    b.innerHTML = '<span class="mi-title"></span><span class="mi-meta"></span>';
    b.querySelector('.mi-title').textContent = st.name;
    b.querySelector('.mi-meta').textContent = st.note;
    b.addEventListener('click', () => {
      statusMenu.hidden = true;
      if ((song.status || '') === st.key) return;
      remember('status', { status: st.key });
      song = { ...song, status: st.key };
      syncStatus();
      changed(false);
      toast(st.key ? `狀態：${st.name}` : '拿掉狀態了');
    });
    statusMenu.append(b);
  }
  const r = $('#status').getBoundingClientRect();
  statusMenu.hidden = false;
  statusMenu.style.left = `${Math.min(r.left, window.innerWidth - statusMenu.offsetWidth - 8) + window.scrollX}px`;
  statusMenu.style.top = `${r.bottom + window.scrollY + 8}px`;
});
document.addEventListener('pointerdown', (e) => {
  if (!statusMenu.hidden && !e.target.closest('#status-menu, #status')) statusMenu.hidden = true;
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') statusMenu.hidden = true; });

// ---------- narrow windows ----------
// Under 700px (a room's side panel, a phone) the dock is a bottom bar; under 760px a row shows
// at most four beats. Both only change the screen, not the song.

const narrow = window.matchMedia('(max-width: 700px)');
const roomy = window.matchMedia('(max-width: 760px)');
function fitWidth() {
  const want = roomy.matches ? 4 : 0;
  if ((grid.maxRowBeats || 0) !== want) { grid.maxRowBeats = want; renderGrid(); }
  for (const bar of [$('#rhyme-bar'), $('#singer-bar')]) if (bar.style.left) placeFloat(bar);
  keepClear();
}
narrow.addEventListener('change', fitWidth);
roomy.addEventListener('change', fitWidth);
grid.maxRowBeats = roomy.matches ? 4 : 0;

// ---------- the dock ----------
// A toolbar that stays where you drag it. The palettes for marking open next to it, so marking
// rhymes or adding a label never sends you back up the page.

const dock = $('#dock');
const DOCK_KEY = 'highflowlab:dock-right';   // (the dock used to start on the left, under another key)

function placeDock(x, y) {
  const w = dock.offsetWidth;
  const h = dock.offsetHeight;
  const left = Math.min(Math.max(4, x), window.innerWidth - w - 4);
  const top = Math.min(Math.max(4, y), window.innerHeight - h - 4);
  dock.style.left = `${left}px`;
  dock.style.top = `${top}px`;
  return [left, top];
}

{
  let at = null;
  try { at = JSON.parse(localStorage.getItem(DOCK_KEY)); } catch { /* none */ }
  placeDock(at?.[0] ?? window.innerWidth - dock.offsetWidth - 8, at?.[1] ?? 150);
  requestAnimationFrame(keepClear);
}
window.addEventListener('resize', () => {
  const r = dock.getBoundingClientRect();
  placeDock(r.left, r.top);
  for (const bar of [$('#rhyme-bar'), $('#singer-bar')]) if (bar.style.left) placeFloat(bar);
  keepClear();
});

dock.querySelector('.dock-grip').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const r = dock.getBoundingClientRect();
  const dx = e.clientX - r.left;
  const dy = e.clientY - r.top;
  const move = (ev) => {
    const at = placeDock(ev.clientX - dx, ev.clientY - dy);
    try { localStorage.setItem(DOCK_KEY, JSON.stringify(at)); } catch { /* no storage */ }
    if (paintOpen) placeFloat($('#rhyme-bar'));
    if (grid.sing !== null) placeFloat($('#singer-bar'));
    keepClear();
  };
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

// a marking palette opens beside the dock: above it when the dock is low, below when high;
// the grid moves over only when the palette sits over the rows' left edge
// a marking palette opens beside the (upright) dock: to its right, or to its left when the
// dock is near the right edge
function placeFloat(bar) {
  const d = $('#dock').getBoundingClientRect();
  if (narrow.matches) {
    // the dock is a bar along the bottom: the palette stands at the left, above it
    bar.style.transform = 'none';
    bar.style.left = '6px';
    bar.style.top = 'auto';
    bar.style.bottom = `${window.innerHeight - d.top + 6}px`;
    bar.style.maxHeight = `${d.top - 70}px`;
    keepClear();
    return;
  }
  bar.style.transform = 'none';
  bar.style.bottom = 'auto';
  const right = d.right + 6;
  bar.style.left = `${right + bar.offsetWidth < window.innerWidth - 4 ? right : Math.max(4, d.left - 6 - bar.offsetWidth)}px`;
  bar.style.maxHeight = `${window.innerHeight - 16}px`;
  bar.style.top = `${Math.min(Math.max(8, d.top), window.innerHeight - bar.offsetHeight - 8)}px`;
  keepClear();
}

function clearFloat(bar) {
  for (const k of ['left', 'top', 'bottom', 'transform', 'maxHeight']) bar.style[k] = '';
  requestAnimationFrame(keepClear);
}

// Whatever floats over the left or right edge of the rows (the dock, an open palette) pushes the
// rows aside by its width, so it never covers words. The dock's side also keeps room for the rhyme
// counts that pop up under it while playing.
const POP_WIDTH = 140;
function keepClear() {
  let left = 0;
  let right = 0;
  // (under 700px the line-cutting bar lies across the bottom, above the dock: it pushes nothing)
  for (const el of narrow.matches ? [$('#rhyme-bar'), $('#singer-bar')] : [$('#dock'), $('#rhyme-bar'), $('#singer-bar'), $('#split-bar')]) {
    if (getComputedStyle(el).position !== 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const isDock = el.id === 'dock';
    if (r.left <= 120) left = Math.max(left, Math.max(r.right, isDock ? r.left + POP_WIDTH : 0) + 34);   // and room for the agent dot beside it
    else if (r.right >= window.innerWidth - 120) right = Math.max(right, window.innerWidth - Math.min(r.left, isDock ? r.right - POP_WIDTH : r.left) + 16);
  }
  document.body.style.paddingLeft = left ? `${left}px` : '';
  document.body.style.paddingRight = right ? `${right}px` : '';
  $('#grid').style.paddingLeft = '';
  placeDot();
}

function syncDock() {   // (called from early in the page's start, before `dock` is set)
  const d = $('#dock');
  d.querySelector('[data-do="rhyme"]').classList.toggle('on', paintOpen);
  d.querySelector('[data-do="singer"]').classList.toggle('on', grid.sing !== null);
}

dock.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-do]');
  if (!b) return;
  const what = b.dataset.do;
  if (what === 'fold') { dock.classList.toggle('open'); return; }
  if (what === 'rules') { showRules(); return; }
  if (what === 'split') { setSplit(!grid.split); return; }
  if (what === 'rhyme') setPaint(paintOpen ? null : 'none');
  if (what === 'singer') {
    if (grid.sing !== null) setSing(null);
    else if (song.singers.length) setSing(0);
    else openSinger(0, b);
  }
  if (what === 'label') $('#marker-add').click();
  if (what === 'magic') openMagic();
  if (what === 'cut') cutBeats('section');
  if (what === 'merge') toggleMerge();
  if (what === 'layer') addLayer();
  if (what === 'flip') flipLayers();
  if (what === 'agent') (agentWin.hidden ? openAgent() : (agentWin.hidden = true));
});

// ---------- the song menu ----------

const songMenu = $('#song-menu');

// Two tabs on the same song write over each other: say so in both when it happens.
function watchTabs(id) {
  let channel;
  try { channel = new BroadcastChannel('highflowlab'); } catch { return; }
  channel.onmessage = (e) => {
    if (e.data?.song !== id) return;
    toast('另一個分頁也開著這首歌：兩邊都改會互相蓋掉，關掉一個比較安全');
    if (e.data.hello) channel.postMessage({ song: id });
  };
  channel.postMessage({ song: id, hello: true });
}

const songUrl = (id) => `${location.pathname}?song=${encodeURIComponent(id)}`;

// Each song is a link: a click opens it here, Ctrl/middle click (or the ↗) in a new tab.
function syncSongMenu(list, id) {
  songMenu.replaceChildren();
  for (const s of list.length ? list : [{ id, title: song.title || id }]) {
    const row = document.createElement('div');
    row.className = 'menu-row';
    const b = document.createElement('a');
    b.href = songUrl(s.id);
    b.className = `menu-item${s.id === id ? ' on' : ''}`;
    const when = s.changed ? new Date(s.changed * 1000).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    b.innerHTML = '<span class="mi-title"></span><span class="mi-meta"></span>';
    b.querySelector('.mi-title').textContent = s.title || s.id;
    b.querySelector('.mi-meta').textContent = [s.bpm ? `${s.bpm} BPM` : '', when].filter(Boolean).join(' · ');
    const st = STATUSES.find((x) => x.key === foldStatus(s.status));
    if (st) {
      const tag = document.createElement('span');
      tag.className = `mi-status st-${st.key}`;
      tag.textContent = st.name;
      b.querySelector('.mi-title').append(tag);
    }
    b.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;   // the browser opens a new tab
      e.preventDefault();
      switchSong(s.id);
    });
    const tab = document.createElement('a');
    tab.href = songUrl(s.id);
    tab.target = '_blank';
    tab.className = 'menu-tab';
    tab.title = '在新分頁開';
    tab.textContent = '↗';
    tab.addEventListener('click', () => { songMenu.hidden = true; });
    row.append(b, tab);
    songMenu.append(row);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'menu-item add';
  add.textContent = '＋ 新歌';
  add.addEventListener('click', async () => {
    const made = await files.create('未命名', newSong({ bpm: 90, bars: 8 }));
    switchSong(made.id);
  });
  songMenu.append(add);
}

async function switchSong(id) {
  songMenu.hidden = true;
  if (id === files.id) return;
  await files.flush();
  SongFiles.remember(id);
  location.href = songUrl(id);
}

$('#songs').addEventListener('click', async (e) => {
  e.stopPropagation();
  if (!songMenu.hidden) { songMenu.hidden = true; return; }
  const list = await files.list();
  if (!list) { toast('沒有連上本機伺服器，歌只存在這個瀏覽器'); return; }
  syncSongMenu(list, files.id);
  const r = $('#songs').getBoundingClientRect();
  songMenu.style.left = `${r.left + window.scrollX}px`;
  songMenu.style.top = `${r.bottom + window.scrollY + 8}px`;
  songMenu.hidden = false;
});
document.addEventListener('pointerdown', (e) => {
  if (!songMenu.hidden && !e.target.closest('#song-menu, #songs')) songMenu.hidden = true;
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') songMenu.hidden = true; });
window.addEventListener('pagehide', () => { flushEdit(); files.flush(); });

// ---------- toast ----------

let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------- start ----------

song.offset = Math.round(song.offset / (secPerBeat(song) / 4)) * (secPerBeat(song) / 4);  // older saves used seconds
syncControls();
changed();
syncUndo();
$('#undo').addEventListener('click', undo);
$('#pick-all').addEventListener('click', pickAll);
$('#pick-clear').addEventListener('click', clearPicked);
syncPicked();
$('#redo').addEventListener('click', redo);
connectFiles();
loadPeople();
loadRules();

// for tests and debugging in the console
window.highflowlab = { get song() { return song; }, transport, grid, wave, songEnd: () => songEnd(song) };
