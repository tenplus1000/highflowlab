// The grid: rows of bars, bars of beats, beats of slots. Plus the beat editor.

import {
  BEATS_PER_BAR, SLOT_CHOICES, filledCount, beatToText, beatFromText, minSlots, segments, markersInBars, spanOf, headOf, slotsInBeats,
  songLines, pausesAfter,
} from './model.js';

const DOUBLE_MS = 625;
const FIT_SLACK = 3;     // px a syllable may run over its slot (a joined word's hyphen sits on the edge)
const FIT_MIN = 8;       // px: the smallest a syllable shrinks to

const isLatin = (t) => /^[\p{Script=Latin}\d'’.,!?-]+$/u.test(t);

// Rhyme group colours. The first eight groups start with colours picked by hand; a later group
// starts with the palette colour farthest from every earlier group's. The writer can pick any
// palette colour for a group (song.rhymeColors).
const FIRST_COLORS = ['#ff8f8f', '#ffbe6b', '#eee86f', '#8ff0a4', '#6fd3ff', '#9aa6ff', '#e19dff', '#ff9fd2'];
const hex = (h, s, l) => {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};
// The picker's rows: the starting eight, then 12 hues in three tones (light to deep), then greys
const TONES = [0.84, 0.72, 0.62].map((l) => Array.from({ length: 12 }, (_, k) => hex(k * 30, 0.85, l)));
export const RHYME_PALETTE_ROWS = [FIRST_COLORS, ...TONES, ['#e7f0f0', '#a9b8bb']];

const rgb = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));
function farthest(used) {
  let best = TONES[0][0];
  let bestD = -1;
  for (const c of [...TONES[0], ...TONES[1]]) {   // the two lighter tones read best on the dark cells
    const [r, g, b] = rgb(c);
    const d = Math.min(...used.map((u) => { const [x, y, z] = rgb(u); return (r - x) ** 2 + (g - y) ** 2 + (b - z) ** 2; }));
    if (d > bestD) { bestD = d; best = c; }
  }
  return best;
}

// Singer colours: picked by the writer, or these in turn.
const SINGER_COLORS = ['#62e3cc', '#ffb86b', '#b9a4ff', '#ff8fb1', '#8fd3ff', '#e6e36f', '#9ff08f', '#ff9e7a'];
export function singerColor(n, song) {
  return song?.singers?.[n]?.color || SINGER_COLORS[n % SINGER_COLORS.length];
}

const colorCache = new WeakMap();
const NO_COLORS = [];
export function rhymeColor(n, song) {
  const picked = song?.rhymeColors || NO_COLORS;
  let list = colorCache.get(picked);
  if (!list) { list = []; colorCache.set(picked, list); }
  for (let g = list.length; g <= n; g++) {
    list[g] = picked[g] || FIRST_COLORS[g] || farthest(list);
  }
  return list[n];
}
// A, B, … Z, then AA, AB, …
export function rhymeName(n) {
  return n < 26 ? String.fromCharCode(65 + n) : rhymeName(Math.floor(n / 26) - 1) + String.fromCharCode(65 + (n % 26));
}

export class Grid {
  constructor(root, { onTap, onSelect, onCue, onUnrest, onMarker, onDrop, onMoveMarker, onTrace, onPaint, onSing, onOpen, onPickGroup, onSplit }) {
    this.root = root;
    this.onSplit = onSplit;
    this.split = false;    // true while cutting lines: a press after a syllable cuts or joins there
    this.marks = null;     // while cutting lines: { ends, pauses } (model.songLines, pausesAfter)
    this.onPickGroup = onPickGroup;
    this.onOpen = onOpen;
    this.onPaint = onPaint;
    this.onSing = onSing;
    this.sing = null;      // a singer (0, 1, …) or 'erase' while marking who sings; null otherwise
    this.paint = null;     // a rhyme group (0, 1, …), 'erase' or 'pick' while marking rhymes; null otherwise
    this.onMoveMarker = onMoveMarker;
    this.onTrace = onTrace;
    this.onDrop = onDrop;
    this.drag = null;
    this.justDragged = false;
    this.onMarker = onMarker;
    this.onUnrest = onUnrest;
    this.onTap = onTap;
    this.onSelect = onSelect;
    this.onCue = onCue;
    this.cue = null;
    this.song = null;
    this.selected = null;
    this.now = null;
    // Chrome's own drag and drop (the "not allowed" cursor, then everything snaps back)
    // would take over a press-and-move here and cancel ours
    // widths change with the window and when a web font arrives after the first fit
    let refit = 0;
    const again = () => { cancelAnimationFrame(refit); refit = requestAnimationFrame(() => this.song && this.fitText()); };
    window.addEventListener('resize', again);
    document.fonts?.addEventListener?.('loadingdone', again);
    document.fonts?.ready?.then(again);
    root.addEventListener('dragstart', (e) => e.preventDefault());
    root.addEventListener('pointerdown', (e) => {
      const tag = e.target.closest('.section-tag');
      if (tag && !e.target.closest('.tag-edit')) { e.preventDefault(); this.startTagDrag(e, tag); return; }
      if (e.target.closest('.row-head, .section-head')) return;
      const cell = e.target.closest('.cell');
      if (!cell) return;
      if (this.paint !== null) { e.preventDefault(); this.startPaint(e); return; }
      if (this.split) {          // never a drag here; Shift-click picks beats (the click handler)
        e.preventDefault();
        const slot = e.target.closest('.slot');
        if (!e.shiftKey && slot && !slot.classList.contains('rest')) this.onSplit(Number(cell.dataset.beat), Number(slot.dataset.k));
        return;
      }
      if (this.sing !== null) { e.preventDefault(); this.startSing(e, cell); return; }
      const slot = e.target.closest('.slot') || nearestSlot(cell, e.clientX);
      const r = slot.getBoundingClientRect();
      this.onTap(r.left + r.width / 2, r.top + r.height / 2, 1);
      cell.classList.add('pressed');
      const voice = e.target.closest('.voice');
      this.startDrag(e, cell, voice ? Number(voice.dataset.layer) : null);
    });
    root.addEventListener('click', (e) => {
      if (this.justDragged) { this.justDragged = false; return; }
      if ((this.paint !== null || this.sing !== null || (this.split && !e.shiftKey)) && e.target.closest('.cell')) return;
      const tag = e.target.closest('.section-tag');
      if (tag) { this.onMarker(Number(tag.dataset.beat), e.target.closest('.tag-edit') ? 'edit' : 'cue', tag); return; }
      const x = e.target.closest('.rest-x');
      if (x) { this.onUnrest(Number(x.dataset.from)); return; }
      const head = e.target.closest('.row-head, .rest-box');
      if (head) { this.onCue(Number(head.dataset.beat)); return; }
      const cell = e.target.closest('.cell');
      if (!cell) return;
      const i = Number(cell.dataset.beat);
      // two clicks on one beat within DOUBLE_MS open it (a bit more forgiving than the system's
      // usual 500 ms); a third click starts over
      const now = performance.now();
      const again = this.lastClick && this.lastClick.i === i && now - this.lastClick.at < DOUBLE_MS;
      this.lastClick = again ? null : { i, at: now };
      this.onSelect(i, e);
      if (again && this.paint === null && this.sing === null && !this.split && !e.shiftKey && !e.ctrlKey && !e.metaKey) this.onOpen(i);
    });
    const open = (e) => {
      const cell = e.target.closest('.cell');
      if (!cell || this.paint !== null || this.sing !== null || this.split) return;
      e.preventDefault();
      this.onOpen(Number(cell.dataset.beat), e.type === 'contextmenu' ? 'context' : 'click');
    };
    root.addEventListener('contextmenu', open);
  }

  // Press a cell and move: the cell lifts and follows the pointer; let go over another cell
  // to move it there (the two swap when that one has words).
  // A press on a second voice drags that voice (fromLayer); dropping over another cell's voice line
  // lands on that voice (toLayer); null means the main line.
  startDrag(e, cell, fromLayer = null) {
    const from = Number(cell.dataset.beat);
    let toLayer = null;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let ghost = null;
    let over = null;
    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        const r = cell.getBoundingClientRect();
        ghost = (fromLayer !== null ? cell.querySelectorAll('.voice')[fromLayer] : cell.querySelector('.surface')).cloneNode(true);
        ghost.classList.add('drag-ghost');
        ghost.style.width = `${r.width}px`;
        ghost.style.height = `${r.height}px`;
        ghost.dataset.dx = String(x0 - r.left);
        ghost.dataset.dy = String(y0 - r.top);
        document.body.append(ghost);
        cell.classList.add('dragging');
        cell.classList.remove('pressed');
      }
      ghost.style.transform = `translate(${ev.clientX - Number(ghost.dataset.dx)}px, ${ev.clientY - Number(ghost.dataset.dy)}px) rotate(-2deg) scale(1.05)`;
      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const target = hit?.closest('.cell');
      const voice = hit?.closest('.voice');
      const layer = voice && target?.contains(voice) ? Number(voice.dataset.layer) : null;
      // the same cell counts when the layer differs (its two lines trade places)
      const next = target && (target !== cell || layer !== fromLayer) ? target : null;
      toLayer = next ? layer : null;
      if (next !== over) {
        over?.classList.remove('drop-target');
        next?.classList.add('drop-target');
        over = next;
      }
      for (const v of this.root.querySelectorAll('.voice.drop-target')) v.classList.remove('drop-target');
      if (next && toLayer !== null) voice.classList.add('drop-target');
      // scroll the page when dragging near the top or bottom
      if (ev.clientY > window.innerHeight - 50) window.scrollBy(0, 14);
      else if (ev.clientY < 50) window.scrollBy(0, -14);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      cell.classList.remove('pressed', 'dragging');
      if (!ghost) return;
      ghost.remove();
      this.justDragged = true;
      setTimeout(() => { this.justDragged = false; }, 0);
      if (over) {
        over.classList.remove('drop-target');
        const r = over.getBoundingClientRect();
        for (const v of this.root.querySelectorAll('.voice.drop-target')) v.classList.remove('drop-target');
        this.onDrop(from, Number(over.dataset.beat), r.left + r.width / 2, r.top + r.height / 2, fromLayer, toLayer);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // Marking rhymes: press a syllable and sweep over the ones after it to add them to the group
  // (they stay in any other group too). Starting on a syllable already in the group takes the
  // sweep out of it instead; the eraser takes syllables out of every group.
  startPaint(e) {
    const at = (x, y) => {
      const cell = document.elementFromPoint(x, y)?.closest('.cell');
      if (!cell || !this.root.contains(cell)) return null;
      const slot = document.elementFromPoint(x, y).closest('.slot') || nearestSlot(cell, x);
      return slot ? { i: Number(cell.dataset.beat), k: Number(slot.dataset.k) } : null;
    };
    const first = at(e.clientX, e.clientY);
    if (!first) return;
    const tok = this.song.beats[first.i]?.slots[first.k];
    // the eyedropper (or Alt): take the group of the syllable pressed instead of marking
    if (this.paint === 'pick' || e.altKey) { this.onPickGroup?.(tok?.r || []); return; }
    const value = this.paint === 'erase' ? { mode: 'clear' }
      : { g: this.paint, mode: tok?.r?.includes(this.paint) ? 'remove' : 'add' };
    const done = new Set();
    let started = false;
    const mark = (p) => {
      if (!p || done.has(`${p.i}:${p.k}`)) return;
      done.add(`${p.i}:${p.k}`);
      if (!this.song.beats[p.i]?.slots[p.k]) return;     // a rest has nothing to mark
      if (this.onPaint(p.i, p.k, value, started ? 'more' : 'start')) { started = true; this.update(p.i); }
    };
    mark(first);
    const move = (ev) => mark(at(ev.clientX, ev.clientY));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (started) this.onPaint(null, null, value, 'end');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // Marking who sings: press a beat and sweep over the next ones. Starting on a beat that singer
  // already has takes the sweep out of their voice.
  startSing(e, cell) {
    const first = Number(cell.dataset.beat);
    const value = this.sing === 'erase' || this.song.beats[first]?.by === this.sing ? null : this.sing;
    const done = new Set();
    let started = false;
    const mark = (i) => {
      if (i === null || done.has(i)) return;
      done.add(i);
      if (this.onSing(i, value, started ? 'more' : 'start')) { started = true; this.update(i); }
    };
    mark(first);
    const move = (ev) => {
      const c = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.cell');
      if (c && this.root.contains(c)) mark(Number(c.dataset.beat));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (started) this.onSing(null, value, 'end');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // Press a section label and move: let go over a cell to put the label on that beat.
  startTagDrag(e, tag) {
    const from = Number(tag.dataset.beat);
    const x0 = e.clientX;
    const y0 = e.clientY;
    let ghost = null;
    let over = null;
    getSelection()?.removeAllRanges();
    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        ghost = tag.cloneNode(true);
        ghost.classList.add('tag-ghost');
        document.body.append(ghost);
        tag.classList.add('dragging');
      }
      ghost.style.transform = `translate(${ev.clientX - 14}px, ${ev.clientY - 14}px)`;
      const target = this.beatUnder(ev.clientX, ev.clientY);
      if (target !== over) {
        over?.classList.remove('tag-target');
        target?.classList.add('tag-target');
        over = target;
      }
      if (ev.clientY > window.innerHeight - 50) window.scrollBy(0, 14);
      else if (ev.clientY < 50) window.scrollBy(0, -14);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      tag.classList.remove('dragging');
      this.onTrace?.('tag-drag', { end: ev.type, moved: !!ghost, over: over ? Number(over.dataset.beat) : null, from });
      if (!ghost) return;
      ghost.remove();
      this.justDragged = true;
      setTimeout(() => { this.justDragged = false; }, 0);
      if (over) {
        over.classList.remove('tag-target');
        const r = over.getBoundingClientRect();
        this.onMoveMarker(from, Number(over.dataset.beat), r.left, r.top + r.height / 2);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  // The cell a label lands on: only left-right matters, on the row of words nearest the
  // pointer (the label strip above a row counts as that row).
  beatUnder(x, y) {
    const hit = document.elementFromPoint(x, y)?.closest('.cell');
    if (hit) return hit;
    let row = null;
    let best = Infinity;
    for (const el of this.root.querySelectorAll('.row:not(.rest-row)')) {
      const r = el.getBoundingClientRect();
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      // the label strip sits above its row, so being just above a row is closer than just below one
      const score = y < r.top ? d * 0.6 : d;
      if (score < best) { best = score; row = el; }
    }
    if (!row || best > 120) return null;
    let cell = null;
    best = Infinity;
    for (const el of row.querySelectorAll('.cell')) {
      const r = el.getBoundingClientRect();
      const d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      if (d < best) { best = d; cell = el; }
    }
    return cell;
  }

  // Beats per row on screen: the song's choice, or fewer when the window is too narrow for it
  // (the song itself keeps its setting).
  beatsPerRow() {
    return Math.min(this.song.beatsPerRow, this.maxRowBeats || Infinity);
  }

  render(song) {
    this.song = song;
    this.marks = this.split ? { ends: songLines(song).ends, pauses: pausesAfter(song) } : null;
    this.cells = [];
    this.parts = [];                                      // merged cells over bar lines: one piece per bar
    this.restEls = [];
    const barsPerRow = this.beatsPerRow() / BEATS_PER_BAR;
    const frag = document.createDocumentFragment();
    for (const seg of segments(song)) {
      if (seg.type === 'rest') {
        this.sectionHead(frag, seg.from, seg.to);
        frag.append(this.restRow(seg));
        continue;
      }
      for (let first = seg.from; first <= seg.to; first += barsPerRow) {
        this.sectionHead(frag, first, Math.min(first + barsPerRow - 1, seg.to), barsPerRow);
        const row = document.createElement('div');
        row.className = 'row';
        row.append(this.head(first));
        const bars = document.createElement('div');
        bars.className = 'bars';
        bars.style.setProperty('--bars', barsPerRow);
        for (let bar = first; bar < first + barsPerRow && bar <= seg.to; bar++) {
          const barEl = document.createElement('div');
          barEl.className = `bar ${bar % 2 ? 'bar-b' : 'bar-a'}`;
          for (let k = 0; k < BEATS_PER_BAR; k++) {
            const i = bar * BEATS_PER_BAR + k;
            const h = headOf(song, i);
            // inside a merged cell: only where it comes over a bar line does it get another piece
            if (h !== i && k !== 0) continue;
            const span = spanOf(song, h);
            const from = i - h, to = Math.min(span, from + BEATS_PER_BAR - k);
            const cell = h === i && span === 1 ? this.cell(i) : this.piece(h, from, to);
            if (h === i) this.cells[i] = cell;
            (this.parts[h] ||= []).push(cell);
            barEl.append(cell);
          }
          bars.append(barEl);
        }
        row.append(bars);
        frag.append(row);
      }
    }
    const lead = (song.startBar || 0) * BEATS_PER_BAR;
    for (const m of song.markers || []) this.cells[Math.floor(m.beat - lead)]?.classList.add('section-start');
    this.root.replaceChildren(frag);
    this.fitText();
    if (this.selected !== null) for (const el of this.els(this.selected)) el.classList.add('sel');
    this.setCue(this.cue);
  }

  // Section labels that fall in these bars, shown above them.
  // On a row of words each label sits right above the beat it starts on.
  sectionHead(frag, from, to, barsPerRow = 0) {
    const marks = markersInBars(this.song, from, to);
    if (!marks.length) return;
    const head = document.createElement('div');
    head.className = 'section-head';
    let spots = null;
    if (barsPerRow) {
      head.classList.add('aligned');
      head.append(document.createElement('span'));
      const bars = document.createElement('div');
      bars.className = 'tag-bars';
      bars.style.setProperty('--bars', barsPerRow);
      spots = [];
      for (let b = 0; b < barsPerRow; b++) {
        const bar = document.createElement('div');
        bar.className = 'tag-bar';
        for (let k = 0; k < BEATS_PER_BAR; k++) {
          const spot = document.createElement('div');
          spot.className = 'tag-spot';
          spots.push(spot);
          bar.append(spot);
        }
        bars.append(bar);
      }
      head.append(bars);
    }
    const lead = (this.song.startBar || 0) * BEATS_PER_BAR;
    for (const m of marks) {
      const tag = document.createElement('span');
      tag.className = 'section-tag';
      tag.dataset.beat = m.beat;
      tag.draggable = false;
      tag.title = '點一下從這裡播 · 拖到別的格子換位置 · 按筆改名或刪除';
      const name = document.createElement('span');
      name.className = 'tag-name';
      name.textContent = m.name || '段落';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'tag-edit';
      edit.setAttribute('aria-label', '改段落名稱');
      edit.textContent = '✎';
      tag.append(name, edit);
      if (spots) spots[Math.min(Math.max(Math.floor(m.beat - lead) - from * BEATS_PER_BAR, 0), spots.length - 1)].append(tag);
      else head.append(tag);
    }
    frag.append(head);
  }

  head(bar) {
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'row-head';
    head.dataset.beat = bar * BEATS_PER_BAR;
    head.title = '從這一小節開始播';
    head.textContent = String((this.song.startBar || 0) + bar + 1);
    return head;
  }

  restRow(seg) {
    const row = document.createElement('div');
    row.className = 'row rest-row';
    row.append(this.head(seg.from));
    const box = document.createElement('div');
    box.className = 'rest-box';
    box.dataset.beat = seg.from * BEATS_PER_BAR;
    box.dataset.from = seg.from;
    box.dataset.to = seg.to;
    box.title = '從這裡開始播';
    const n = seg.to - seg.from + 1;
    const first = (this.song.startBar || 0) + seg.from + 1;
    box.innerHTML = `<span class="rest-fill"></span><span class="rest-name">無人聲</span>`
      + `<span class="rest-span">第 ${first}${n > 1 ? `–${first + n - 1}` : ''} 小節 · ${n} 小節</span>`
      + `<button type="button" class="rest-x" data-from="${seg.from}" title="取消無人聲">×</button>`;
    this.restEls.push(box);
    row.append(box);
    return row;
  }

  restFor(beat) {
    const bar = Math.floor(beat / BEATS_PER_BAR);
    return this.restEls.find((el) => bar >= Number(el.dataset.from) && bar <= Number(el.dataset.to)) || null;
  }

  // Mark the beat playback will start from (grid beat index, or null when outside the grid).
  setCue(i) {
    for (const el of this.root.querySelectorAll('.cell.cue')) el.classList.remove('cue');
    this.cue = i;
    if (i !== null && i >= 0) this.cells?.[i]?.classList.add('cue');
  }

  // The part of merged cell h that covers its beats from..to-1 (counted from h), in one bar.
  piece(h, from, to) {
    const cell = this.cell(h);
    const width = to - from, span = spanOf(this.song, h);
    if (span > 1) this.fill(cell, this.song.beats[h], from, to);
    cell.style.gridColumn = `span ${width}`;
    cell.classList.add('merged');
    cell.classList.toggle('cont', from > 0);              // goes on from the bar before
    cell.classList.toggle('more', to < span);             // goes on into the next bar
    cell.classList.remove('downbeat');
    if ((h + from) % BEATS_PER_BAR === 0) cell.classList.add('downbeat');
    cell.dataset.span = width;
    cell.style.setProperty('--span', width);
    return cell;
  }

  // A syllable wider than its slot (a long word, full-width punctuation, a narrow window) shrinks
  // until it fits, so it never runs into the next one; one that fits keeps its size. Below the
  // smallest readable size it is narrowed instead (its height stays). All slots are reset and read
  // before any is written, so the page lays out once.
  fitText(scope = this.root) {
    const slots = [...scope.querySelectorAll('.slot:not(.rest)')];
    for (const s of slots) { s.style.fontSize = ''; s.style.scale = ''; }
    const over = slots
      .filter((s) => s.clientWidth && s.scrollWidth > s.clientWidth + FIT_SLACK)
      .map((s) => [s, s.clientWidth / s.scrollWidth, parseFloat(getComputedStyle(s).fontSize)]);
    for (const [s, k, size] of over) {
      const want = size * k * 0.95;
      s.style.fontSize = `${Math.max(FIT_MIN, Math.floor(want))}px`;
      if (want < FIT_MIN) s.style.scale = `${(want / FIT_MIN).toFixed(3)} 1`;
    }
  }

  // Every element showing beat i: one, or one per bar for a merged cell over bar lines.
  els(i) {
    return this.parts?.[i] || (this.cells?.[i] ? [this.cells[i]] : []);
  }

  // The element of slot k of beat i, in whichever piece it sits.
  slotEl(i, k) {
    for (const el of this.els(i)) {
      const s = el.querySelector(`.slot[data-k="${k}"]`);
      if (s) return s;
    }
    return null;
  }

  cell(i) {
    const beat = this.song.beats[i];
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'cell';
    el.dataset.beat = i;
    if (i % BEATS_PER_BAR === 0) el.classList.add('downbeat');
    this.fill(el, beat);
    return el;
  }

  // from/to: for a merged cell, only its slots in those beats (counted from its head)
  fill(el, beat, from = null, to = null) {
    const n = beat.slots.length;
    const i = Number(el.dataset.beat);
    const span = spanOf(this.song, i);
    if (from === null && span > 1) { from = Number(el.dataset.from) || 0; to = Number(el.dataset.to) || span; }
    const keep = from === null ? null : new Set(slotsInBeats(this.song, i, from, to));
    if (from !== null) { el.dataset.from = from; el.dataset.to = to; }
    el.style.setProperty('--fill', filledCount(beat));
    const surface = document.createElement('span');
    surface.className = 'surface';
    // letters sized by syllables per beat, so a merged cell reads like its neighbours
    surface.dataset.n = Math.min(6, span > 1 ? Math.ceil(n / span) : n);
    beat.slots.forEach((tok, k) => {
      if (keep && !keep.has(k)) return;
      const s = document.createElement('span');
      s.className = 'slot';
      s.dataset.k = k;
      if (!tok) s.classList.add('rest');
      else {
        s.textContent = tok.t;
        if (tok.j) s.classList.add('join');
        if (tok.r?.length) {
          s.classList.add('rh');
          s.classList.toggle('hot', tok.r.includes(this.paint));
          s.style.setProperty('--rh', rhymeColor(tok.r[0], this.song));
          // one coloured line per group, stacked from the bottom
          s.style.setProperty('--lines', tok.r.map((g, n) => `inset 0 ${-3 * (n + 1)}px 0 ${rhymeColor(g, this.song)}`).join(', '));
          s.title = tok.r.map(rhymeName).join('、') + ' 組';
        }
        if (isLatin(tok.t) && tok.t.length > 3) s.classList.add('long');
        if (this.marks) {
          const key = `${i}:${k}`;
          s.classList.toggle('line-end', this.marks.ends.has(key));
          s.classList.toggle('line-hint', !this.marks.ends.has(key) && this.marks.pauses.has(key));
        }
      }
      surface.append(s);
    });
    el.replaceChildren(surface);
    // who sings it: a strip in their colour
    el.classList.toggle('sung', Number.isInteger(beat.by));
    if (Number.isInteger(beat.by)) {
      el.style.setProperty('--who', singerColor(beat.by, this.song));
      el.classList.toggle('hot-who', beat.by === this.sing);
    }
    // other voices in the same beat, one line each under the main one
    const first = !from;
    el.classList.toggle('layered', first && !!beat.over?.length);
    if (first && beat.over?.length) {
      const voices = document.createElement('span');
      voices.className = 'voices';
      for (const v of beat.over) {
        const line = document.createElement('span');
        line.className = 'voice';
        line.dataset.layer = beat.over.indexOf(v);
        line.style.setProperty('--who', Number.isInteger(v.by) ? singerColor(v.by, this.song) : 'var(--muted)');
        for (const tok of v.slots) {
          const x = document.createElement('span');
          x.className = `vslot${tok ? '' : ' rest'}`;
          x.textContent = tok ? tok.t : '';
          line.append(x);
        }
        voices.append(line);
      }
      el.append(voices);
    }
    el.setAttribute('aria-label', `第 ${(this.song.startBar || 0) + Math.floor(Number(el.dataset.beat) / BEATS_PER_BAR) + 1} 小節第 ${(Number(el.dataset.beat) % BEATS_PER_BAR) + 1} 拍 ${beatToText(beat) || '空'}`);
  }

  // Cells picked for deleting or moving together.
  setPicked(set) {
    for (const el of this.root.querySelectorAll('.cell.picked')) el.classList.remove('picked');
    for (const i of set) for (const el of this.els(i)) el.classList.add('picked');
  }

  update(i) {
    const list = this.els(i);
    if (!list.length) return;
    if (this.split) this.marks = { ends: songLines(this.song).ends, pauses: pausesAfter(this.song) };
    for (const el of list) this.fill(el, this.song.beats[i]);
    for (const el of list) this.fitText(el);
    if (this.now && this.now.beat === i) this.setNow(this.now, true);
  }

  select(i) {
    if (this.selected !== null) for (const el of this.els(this.selected)) el.classList.remove('sel');
    this.selected = i;
    if (i !== null) for (const el of this.els(i)) el.classList.add('sel');
  }

  // Light up the beat and slot being heard. Returns the slot element when it changed.
  setNow(loc, force = false) {
    const same = loc && this.now && loc.beat === this.now.beat && loc.slot === this.now.slot;
    if (same && !force) return null;
    if (this.now) {
      for (const old of this.els(this.now.beat)) {
        old.classList.remove('now');
        old.querySelector('.slot.on')?.classList.remove('on');
      }
    }
    this.now = loc;
    const rest = loc ? this.restFor(loc.beat) : null;
    for (const el of this.restEls) if (el !== rest) el.classList.remove('now');
    if (!loc) return null;
    if (rest) {
      const from = Number(rest.dataset.from) * BEATS_PER_BAR;
      const total = (Number(rest.dataset.to) + 1) * BEATS_PER_BAR - from;
      rest.classList.add('now');
      rest.style.setProperty('--progress', ((loc.beat - from + 1) / total).toFixed(4));
      return null;
    }
    const list = this.els(loc.beat);
    if (!list.length) return null;
    for (const el of list) el.classList.add('now');
    const slot = this.slotEl(loc.beat, loc.slot);
    slot?.classList.add('on');
    return slot || null;
  }

  cellEl(i) {
    return this.cells[i] || this.restFor(i);
  }
}

function nearestSlot(cell, x) {
  const slots = Array.from(cell.querySelectorAll('.slot'));
  let best = slots[0];
  let bestD = Infinity;
  for (const s of slots) {
    const r = s.getBoundingClientRect();
    const d = Math.abs(r.left + r.width / 2 - x);
    if (d < bestD) { best = s; bestD = d; }
  }
  return best;
}

// Floating editor for one beat: type the syllables, pick how many slots the beat has.
export class Editor {
  constructor(el, { onChange, onMove, onClose, onInsert, onStep, onSpace }) {
    this.el = el;
    this.onSpace = onSpace;
    this.onStep = onStep;
    this.onInsert = onInsert;
    this.onChange = onChange;
    this.onMove = onMove;
    this.onClose = onClose;
    this.where = el.querySelector('.ed-where');
    el.querySelector('.ed-close')?.addEventListener('click', () => this.onClose());
    this.input = el.querySelector('.ed-text');
    this.chips = el.querySelector('.ed-chips');
    this.i = null;
    this.n = 1;
    this.composing = false;

    for (const n of SLOT_CHOICES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = n;
      b.dataset.n = n;
      b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus in the text box
      b.addEventListener('click', () => { this.n = n; this.apply(); });
      this.chips.append(b);
    }

    // how many beats to insert (chips), then the push button does it
    this.insN = 1;
    const counts = [];
    for (const n of [1, 2, 3, 4]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = n;
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', () => { this.insN = n; syncCounts(); });
      counts.push(b);
      el.querySelector('.ins-n').append(b);
    }
    const syncCounts = () => { counts.forEach((b, k) => b.classList.toggle('on', k + 1 === this.insN)); };
    syncCounts();
    for (const b of el.querySelectorAll('.step-word button')) {
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', () => { if (this.i !== null) this.onStep(this.i, Number(b.dataset.dir)); });
    }
    for (const b of el.querySelectorAll('.ins-mode button')) {
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      b.addEventListener('click', () => { if (this.i !== null) this.onInsert(this.i, this.insN, b.dataset.mode); });
    }

    this.input.addEventListener('compositionstart', () => { this.composing = true; });
    this.input.addEventListener('compositionend', () => { this.composing = false; if (!this.spaceOnly()) this.apply(); });
    this.input.addEventListener('input', (e) => { if (!e.isComposing && !this.composing && !this.spaceOnly()) this.apply(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.isComposing || this.composing || this.i === null) return;
      // e.code still names the key when an input method reports it as "Process" (keyCode 229)
      const code = e.code;
      // Esc, F2 or Ctrl+Enter close the box (the beat stays picked); by e.code, so an input
      // method being on does not swallow them
      if (code === 'Escape' || code === 'F2' || ((code === 'Enter' || code === 'NumpadEnter') && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        this.onClose();
        return;
      }
      if (e.altKey && (code === 'ArrowLeft' || code === 'ArrowRight')) {
        e.preventDefault();
        this.onStep(this.i, code === 'ArrowLeft' ? -1 : 1);
        return;
      }
      // Space over the whole (just opened) text or an empty box plays or stops, instead of
      // typing over the beat; inside the text it still separates words
      const v = this.input.value;
      const all = this.input.selectionStart === 0 && this.input.selectionEnd === v.length;
      if ((code === 'Space' || e.key === ' ' || e.key === '\u3000') && !e.shiftKey && (all || !v.trim())) {
        e.preventDefault();
        this.spaceAt = performance.now();
        this.onSpace();
        return;
      }
      const atEnd = this.input.selectionStart === this.input.value.length && this.input.selectionEnd === this.input.value.length;
      const atStart = this.input.selectionStart === 0 && this.input.selectionEnd === 0;
      if ((code === 'ArrowRight' && atEnd) || (code === 'ArrowLeft' && atStart)) {
        e.preventDefault();
        this.onMove(this.i + (code === 'ArrowLeft' ? -1 : 1));
        return;
      }
      if (code === 'ArrowUp' || code === 'ArrowDown') {
        e.preventDefault();
        const k = SLOT_CHOICES.indexOf(this.n);
        const next = SLOT_CHOICES[Math.min(Math.max((k < 0 ? 0 : k) + (code === 'ArrowUp' ? 1 : -1), 0), SLOT_CHOICES.length - 1)];
        if (next >= minSlots(beatFromText(this.input.value, 1))) { this.n = next; this.apply(); }
        return;
      }
      if (e.keyCode === 229) return;
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        this.onMove(this.i + (e.shiftKey ? -1 : 1));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.onClose();
      } else if (/^[1-8]$/.test(e.key) && e.altKey) {
        e.preventDefault();
        this.n = Number(e.key);
        this.apply();
      }
    });
  }

  open(i, beat, anchor, firstBar = 0) {
    this.i = i;
    this.openedAt = performance.now();
    this.n = beat.slots.length;
    this.where.textContent = `第 ${firstBar + Math.floor(i / BEATS_PER_BAR) + 1} 小節 · 第 ${(i % BEATS_PER_BAR) + 1} 拍`;
    this.input.value = beatToText(beat);
    this.last = this.input.value;
    this.el.hidden = false;
    this.refreshChips(beat);
    this.place(anchor);
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  place(anchor) {
    const r = anchor.getBoundingClientRect();
    const w = this.el.offsetWidth;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    this.el.style.left = `${left + window.scrollX}px`;
    this.el.style.top = `${r.bottom + window.scrollY + 14}px`;
    const arrow = r.left + r.width / 2 - left;
    this.el.style.setProperty('--arrow', `${Math.min(Math.max(arrow, 20), w - 20)}px`);
  }

  // The box holding nothing but a space it did not hold before: a space bar press that an input
  // method typed in (it cannot be stopped at the key). Put the words back and play or stop.
  spaceOnly() {
    const v = this.input.value;
    if (!v || /[^\s\u3000]/.test(v) || /^[\s\u3000]*$/.test(this.last) && v === this.last) return false;
    this.input.value = this.last;
    this.input.select();
    if (performance.now() - (this.spaceAt || 0) > 400) this.onSpace();   // the key itself may already have
    return true;
  }

  apply() {
    if (this.i === null) return;
    this.last = this.input.value;
    const beat = beatFromText(this.input.value, this.n);
    this.n = beat.slots.length;
    this.refreshChips(beat);
    this.onChange(this.i, beat);
  }

  refreshChips(beat) {
    const min = minSlots(beat);
    for (const b of this.chips.children) {
      const n = Number(b.dataset.n);
      b.disabled = n < min;
      b.classList.toggle('on', n === beat.slots.length);
    }
  }

  close() {
    if (this.el.contains(document.activeElement)) document.activeElement.blur();
    this.el.hidden = true;
    this.i = null;
  }

  get isOpen() {
    return !this.el.hidden;
  }
}
