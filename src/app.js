import {
  newSong, normalizeSong, locate, beatStart, songEnd, bpmFromName, barsToCover, withBars,
  toFourBeatDraft, BEATS_PER_BAR, ROW_CHOICES, secPerBeat,
} from './model.js';
import { Transport, firstOnset } from './audio.js';
import { Water } from './water.js';
import { WaveView } from './wave.js';
import { Grid, Editor } from './grid.js';
import { loadSong, saveSong, saveBeat, loadBeat, download } from './store.js';

const $ = (s) => document.querySelector(s);

let song = loadSong() || newSong({ bpm: 90, bars: 8 });
const transport = new Transport();
const water = new Water($('#water'), $('#grid'));
const wave = new WaveView($('#wave-all'), $('#wave-zoom'), (t) => setOffset(t));
let beatName = '';

const grid = new Grid($('#grid'), {
  onTap: (x, y, s) => water.drop(x, y, s),
  onSelect: (i) => openEditor(i),
});

const editor = new Editor($('#editor'), {
  onChange: (i, beat) => {
    song.beats[i] = beat;
    grid.update(i);
    changed(false);
  },
  onMove: (i) => {
    if (i < 0) return;
    if (i >= song.beats.length) {
      song = withBars(song, song.beats.length / BEATS_PER_BAR + 1);
      renderGrid();
    }
    openEditor(i);
    const r = grid.cellEl(i).getBoundingClientRect();
    if (r.bottom > window.innerHeight - 160 || r.top < 80) {
      window.scrollBy({ top: r.top - window.innerHeight / 3, behavior: 'smooth' });
      setTimeout(() => editor.isOpen && editor.place(grid.cellEl(i)), 350);
    }
  },
  onClose: () => closeEditor(),
});

function openEditor(i) {
  grid.select(i);
  editor.open(i, song.beats[i], grid.cellEl(i));
  updatePlayLabel();
}

function closeEditor() {
  editor.close();
  grid.select(null);
  updatePlayLabel();
}

document.addEventListener('pointerdown', (e) => {
  if (editor.isOpen && !e.target.closest('#editor') && !e.target.closest('.cell')) closeEditor();
});

// ---------- render & save ----------

function renderGrid() {
  grid.render(song);
  requestAnimationFrame(() => water.measure());
}

function changed(structure = true) {
  if (structure) renderGrid();
  saveSong(song);
  $('#draft').textContent = toFourBeatDraft(song) || '（還沒有詞）';
  wave.setSong(song);
}

function syncControls() {
  $('#title').value = song.title;
  $('#bpm').value = fmt(song.bpm);
  for (const b of document.querySelectorAll('#rows button')) b.classList.toggle('on', Number(b.dataset.n) === song.beatsPerRow);
  $('#offset').textContent = `${(song.offset * 1000).toFixed(0)} ms`;
  $('#bars-count').textContent = `${song.beats.length / BEATS_PER_BAR} 小節`;
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// ---------- controls ----------

$('#title').addEventListener('input', (e) => { song.title = e.target.value; saveSong(song); });

function setBpm(v) {
  const bpm = Math.min(300, Math.max(30, Number(v)));
  if (!Number.isFinite(bpm)) return;
  const pos = transport.position();
  song.bpm = Math.round(bpm * 100) / 100;
  syncControls();
  changed(false);
  if (transport.playing) restart(pos);
}
$('#bpm').addEventListener('change', (e) => setBpm(e.target.value));
$('#bpm').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    setBpm(song.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 1));
  }
});
$('#bpm-down').addEventListener('click', () => setBpm(song.bpm - 1));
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
  song = withBars(song, song.beats.length / BEATS_PER_BAR + 4);
  syncControls();
  changed();
});

function setOffset(t) {
  song.offset = Math.max(0, Math.round(t * 1000) / 1000);
  syncControls();
  changed(false);
}
for (const b of document.querySelectorAll('[data-nudge]')) {
  b.addEventListener('click', () => {
    const v = b.dataset.nudge;
    const d = v.endsWith('b') ? Number(v.slice(0, -1)) * secPerBeat(song) : Number(v) / 1000;
    const pos = transport.position();
    setOffset(song.offset + d);
    if (transport.playing) restart(pos);
  });
}
$('#onset').addEventListener('click', () => {
  if (transport.buffer) setOffset(firstOnset(transport.buffer));
});

// mixer
const click = $('#click-on');
const useBeat = $('#beat-on');
click.addEventListener('click', () => {
  transport.metronome = !transport.metronome;
  click.classList.toggle('on', transport.metronome);
});
useBeat.addEventListener('click', () => {
  transport.useBeat = !transport.useBeat;
  useBeat.classList.toggle('on', transport.useBeat);
  if (transport.playing) restart(transport.position());
});
$('#click-vol').addEventListener('input', (e) => transport.setLevels(Number(e.target.value), transport.beatLevel));
$('#beat-vol').addEventListener('input', (e) => transport.setLevels(transport.clickLevel, Number(e.target.value)));

// ---------- beat file ----------

async function takeFile(file, remember = true) {
  if (!file) return;
  toast(`讀取 ${file.name}…`);
  try {
    const buf = await transport.decode(await file.arrayBuffer());
    beatName = file.name;
    const fresh = remember;
    if (fresh) {
      const bpm = bpmFromName(file.name);
      if (bpm && bpm !== song.bpm) { song.bpm = bpm; toast(`從檔名讀到 ${bpm} BPM`); }
      if (song.offset === 0) song.offset = Math.round(firstOnset(buf) * 1000) / 1000;
      const bars = Math.max(song.beats.length / BEATS_PER_BAR, barsToCover(song, buf.duration));
      song = withBars(song, bars);
      saveBeat(file.name, file);
    }
    $('#track').classList.add('loaded');
    $('#beat-name').textContent = file.name;
    $('#beat-len').textContent = `${Math.floor(buf.duration / 60)}:${String(Math.floor(buf.duration % 60)).padStart(2, '0')}`;
    wave.setBuffer(buf);
    syncControls();
    changed();
    if (!fresh) toast(`已載入上次的 beat：${file.name}`);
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

// ---------- playback ----------

let raf = 0;

function playFrom() {
  if (grid.selected !== null) {
    const bar = Math.floor(grid.selected / BEATS_PER_BAR);
    return beatStart(song, bar * BEATS_PER_BAR);
  }
  return transport.buffer ? 0 : song.offset;
}

function updatePlayLabel() {
  const sel = grid.selected;
  $('#play-from').textContent = transport.playing
    ? '播放中'
    : sel !== null ? `從第 ${Math.floor(sel / BEATS_PER_BAR) + 1} 小節` : '從頭';
}

function play() {
  transport.play(song, playFrom());
  $('#play').classList.add('on');
  updatePlayLabel();
  loop();
}

function restart(pos) {
  if (pos === null) return;
  transport.play(song, pos);
}

function stop() {
  transport.stop();
  cancelAnimationFrame(raf);
  grid.setNow(null);
  wave.setPlayhead(null);
  $('#play').classList.remove('on');
  updatePlayLabel();
}

function loop() {
  const t = transport.position();
  if (t === null) return;
  if (transport.finished()) { stop(); return; }
  const loc = locate(song, t);
  const slot = grid.setNow(loc);
  if (slot && !slot.classList.contains('rest')) {
    const r = slot.getBoundingClientRect();
    water.drop(r.left + r.width / 2, r.top + r.height / 2, 0.42);
  }
  if (loc && !editor.isOpen) follow(loc.beat);
  wave.setPlayhead(t);
  raf = requestAnimationFrame(loop);
}

let lastRow = -1;
function follow(beat) {
  const row = Math.floor(beat / song.beatsPerRow);
  if (row === lastRow) return;
  lastRow = row;
  const r = grid.cellEl(beat).getBoundingClientRect();
  if (r.top < 90 || r.bottom > window.innerHeight - 60) {
    window.scrollBy({ top: r.top - window.innerHeight * 0.3, behavior: 'smooth' });
  }
}

$('#play').addEventListener('click', () => (transport.playing ? stop() : play()));
document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, [contenteditable]');
  if (e.code === 'Space' && !typing) {
    e.preventDefault();
    transport.playing ? stop() : play();
  }
});

// ---------- save / load files ----------

$('#export').addEventListener('click', () => {
  const name = (song.title || 'highflowlab').replace(/[\\/:*?"<>|]/g, '_');
  download(`${name}.hfl.json`, JSON.stringify(song, null, 1));
});
$('#import').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    song = normalizeSong(JSON.parse(await f.text()));
    closeEditor();
    syncControls();
    changed();
    toast(`已開啟 ${f.name}`);
  } catch {
    toast('這個檔案不是 highflowlab 的歌');
  }
  e.target.value = '';
});
$('#copy-draft').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(toFourBeatDraft(song));
    toast('四拍稿已複製');
  } catch {
    toast('瀏覽器不讓複製，請手動選取');
  }
});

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

syncControls();
changed();
updatePlayLabel();
loadBeat().then((saved) => {
  if (saved?.blob) takeFile(new File([saved.blob], saved.name), false);
});

// for tests and debugging in the console
window.highflowlab = { get song() { return song; }, transport, grid, songEnd: () => songEnd(song) };
