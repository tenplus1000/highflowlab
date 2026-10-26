// Beat track view, worked like a DAW playlist:
//   wheel                   zoom around the mouse (the page does not scroll)
//   drag                    move left / right
//   double-click            set where playback starts (snapped to the chosen grid)
//   double-click and drag   select a stretch; playback starts at its left end

import { peaks } from './audio.js';
import { secPerBeat, BEATS_PER_BAR } from './model.js';

const BUCKETS = 8000;
const RULER = 22;      // px

export const SNAPS = [
  { key: 'bar', label: '小節', beats: BEATS_PER_BAR },
  { key: 'beat', label: '拍', beats: 1 },
  { key: 'quarter', label: '¼拍', beats: 0.25 },
  { key: 'off', label: '不對齊', beats: 0 },
];

export class WaveView {
  constructor(canvas, { onSelect, onCue, onMarker, onMoveMarker }) {
    this.onMoveMarker = onMoveMarker;
    this.dragFlag = null;   // { from, to } while a label is dragged
    this.canvas = canvas;
    this.onSelect = onSelect;
    this.onCue = onCue;
    this.onMarker = onMarker;
    this.flags = [];        // drawn section labels: { x0, x1, beat }
    this.lastFlag = null;
    this.sel = null;        // [fromBeat, toBeat] in track beats
    this.buffer = null;
    this.env = null;
    this.song = null;
    this.playhead = null;
    this.cue = null;        // track time
    this.snap = 'beat';
    this.t0 = 0;            // view start, seconds
    this.span = 1;          // view length, seconds
    this.bind();
    window.addEventListener('resize', () => this.draw());
  }

  setBuffer(buffer) {
    this.buffer = buffer;
    this.env = buffer ? peaks(buffer, BUCKETS) : null;
    this.fitAll();
  }

  setSong(song) { this.song = song; this.draw(); }
  setCue(t) { this.cue = t; this.draw(); }

  setPlayhead(t) {
    this.playhead = t;
    // keep the playhead in view while playing
    if (t !== null && this.buffer && (t < this.t0 || t > this.t0 + this.span * 0.92)) {
      this.t0 = this.clampStart(t - this.span * 0.1);
    }
    this.draw();
  }

  // a little room before the start and after the end, so both edges stay visible
  fitAll() {
    if (!this.buffer) return;
    this.span = this.buffer.duration * 1.04;
    this.t0 = -this.buffer.duration * 0.02;
    this.draw();
  }

  setSelection(sel) { this.sel = sel; this.draw(); }

  fitSelection() {
    if (!this.buffer || !this.song || !this.sel) return;
    const spb = secPerBeat(this.song);
    const a = this.song.offset + this.sel[0] * spb;
    const b = this.song.offset + this.sel[1] * spb;
    const pad = (b - a) * 0.1 + spb;
    this.span = Math.min(this.buffer.duration, b - a + pad * 2);
    this.t0 = this.clampStart(a - pad);
    this.draw();
  }

  zoom(factor, atTime) {
    if (!this.buffer) return;
    const min = secPerBeat(this.song) * 2;
    const span = Math.min(this.buffer.duration * 1.04, Math.max(min, this.span * factor));
    const at = atTime ?? this.t0 + this.span / 2;
    const rel = (at - this.t0) / this.span;
    this.span = span;
    this.t0 = this.clampStart(at - rel * span);
    this.draw();
  }

  clampStart(t) {
    const margin = this.span * 0.02;
    return Math.min(Math.max(t, -margin), Math.max(-margin, this.buffer.duration + margin - this.span));
  }

  barSec() { return secPerBeat(this.song) * BEATS_PER_BAR; }
  barTime(bar) { return this.song.offset + bar * this.barSec(); }

  timeAtX(clientX) {
    const r = this.canvas.getBoundingClientRect();
    return this.t0 + ((clientX - r.left) / r.width) * this.span;
  }

  xOf(t, w) {
    return ((t - this.t0) / this.span) * w;
  }

  // Track time → track beat (from bar 1), snapped to the chosen grid.
  snapBeat(t) {
    const raw = (t - this.song.offset) / secPerBeat(this.song);
    const s = SNAPS.find((x) => x.key === this.snap).beats;
    return s ? Math.round(raw / s) * s : raw;
  }

  bind() {
    const c = this.canvas;
    let mode = null;        // 'pan' | 'select' | 'cue'
    let downX = 0;
    let downT0 = 0;
    let anchor = 0;
    let lastDown = { at: 0, x: -99 };

    const ready = () => this.buffer && this.song;
    // near the very start of the track counts as the start, whatever the snap
    const beatAt = (clientX) => {
      const r = c.getBoundingClientRect();
      if (((this.song.offset - this.t0) / this.span) * r.width + r.left > clientX - 10) return 0;
      return Math.max(0, this.snapBeat(this.timeAtX(clientX)));
    };

    c.addEventListener('wheel', (e) => {
      if (!ready()) return;
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.t0 = this.clampStart(this.t0 + (e.deltaX / c.clientWidth) * this.span);
        this.draw();
        return;
      }
      this.zoom(Math.pow(1.0018, e.deltaY), this.timeAtX(e.clientX));
    }, { passive: false });

    c.addEventListener('pointerdown', (e) => {
      if (!ready() || e.button !== 0) return;
      const flag = this.flagAt(e);
      if (flag) {
        // press a label: drag to move it; a click plays from it, two clicks edit it
        c.setPointerCapture(e.pointerId);
        mode = 'flag';
        downX = e.clientX;
        this.dragFlag = { from: flag.beat, to: flag.beat, moved: false };
        return;
      }
      c.setPointerCapture(e.pointerId);
      const top = e.clientY - c.getBoundingClientRect().top;
      // the ruler holds the start line: click to put it there, drag to move it.
      // Below the ruler the line never gets in the way of double-clicks.
      if (top < RULER) {
        mode = 'cue';
        this.cue = this.song.offset + beatAt(e.clientX) * secPerBeat(this.song);
        c.classList.add('dragging');
        this.draw();
        return;
      }
      const now = performance.now();
      const second = now - lastDown.at < 400 && Math.abs(e.clientX - lastDown.x) < 8;
      lastDown = second ? { at: 0, x: -99 } : { at: now, x: e.clientX };
      downX = e.clientX;
      downT0 = this.t0;
      if (second) {
        mode = 'select';
        anchor = beatAt(e.clientX);
        this.sel = null;
      } else {
        mode = 'pan';
        c.classList.add('grabbing');
      }
      this.draw();
    });

    c.addEventListener('pointermove', (e) => {
      if (!ready()) return;
      if (!mode) {
        const top = e.clientY - c.getBoundingClientRect().top;
        c.style.cursor = this.flagAt(e) ? 'grab' : top < RULER ? (this.nearCue(e.clientX) ? 'ew-resize' : 'pointer') : '';
        return;
      }
      if (mode === 'flag') {
        if (!this.dragFlag.moved && Math.abs(e.clientX - downX) < 4) return;
        this.dragFlag.moved = true;
        this.dragFlag.to = beatAt(e.clientX);
        c.style.cursor = 'grabbing';
        this.draw();
        return;
      }
      if (mode === 'cue') {
        this.cue = this.song.offset + beatAt(e.clientX) * secPerBeat(this.song);
        this.draw();
        return;
      }
      if (mode === 'pan') {
        this.t0 = this.clampStart(downT0 - ((e.clientX - downX) / c.clientWidth) * this.span);
        this.draw();
        return;
      }
      if (Math.abs(e.clientX - downX) < 4) return;
      const b = beatAt(e.clientX);
      this.sel = b === anchor ? null : [Math.min(anchor, b), Math.max(anchor, b)];
      this.draw();
    });

    const end = (e) => {
      if (mode === 'flag') {
        const f = this.dragFlag;
        this.dragFlag = null;
        mode = null;
        c.style.cursor = '';
        if (f.moved) {
          if (e.type === 'pointerup' && f.to !== f.from) this.onMoveMarker(f.from, f.to);
          else this.draw();
          return;
        }
        const now = performance.now();
        const again = this.lastFlag && this.lastFlag.beat === f.from && now - this.lastFlag.at < 400;
        this.lastFlag = again ? null : { beat: f.from, at: now };
        this.onMarker(f.from, again ? 'edit' : 'cue', e.clientX);
        return;
      }
      if (mode === 'cue') {
        c.classList.remove('dragging');
        this.onCue(Math.max(0, (this.cue - this.song.offset) / secPerBeat(this.song)));
      }
      if (mode === 'select') {
        this.onSelect(this.sel);
        this.onCue(this.sel ? this.sel[0] : anchor);
      }
      mode = null;
      c.classList.remove('grabbing');
      this.draw();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  nearCue(clientX) {
    if (this.cue === null) return false;
    const r = this.canvas.getBoundingClientRect();
    return Math.abs(clientX - r.left - this.xOf(this.cue, r.width)) < 8;
  }

  flagAt(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (y > RULER) return null;
    return this.flags.find((f) => x >= f.x0 && x <= f.x1) || null;
  }

  fit() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  colors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return {
      wave: v('--wave'), waveSel: v('--wave-sel'), bar: v('--wave-bar'), beat: v('--wave-beat'),
      sel: v('--sel'), accent: v('--accent'), head: v('--playhead'), label: v('--muted'),
      ruler: v('--ruler'), rest: v('--rest'), font: v('--mono'), marker: v('--marker'), markerInk: v('--marker-ink'),
    };
  }

  draw() {
    const { ctx, w, h } = this.fit();
    ctx.clearRect(0, 0, w, h);
    if (!this.buffer || !this.song) return;
    const c = this.colors();
    const x = (t) => this.xOf(t, w);
    const body = h - RULER;
    const spbSel = secPerBeat(this.song);
    const selFrom = this.sel ? this.song.offset + this.sel[0] * spbSel : -1;
    const selTo = this.sel ? this.song.offset + this.sel[1] * spbSel : -1;

    ctx.font = `10px ${c.font}`;
    ctx.textBaseline = 'middle';

    // ruler
    ctx.fillStyle = c.ruler;
    ctx.fillRect(0, 0, w, RULER);

    // parts without vocals
    for (const [ra, rb] of this.song.rests || []) {
      const xa = x(this.barTime(ra));
      const xb = x(this.barTime(rb + 1));
      if (xb < 0 || xa > w) continue;
      ctx.fillStyle = c.rest;
      ctx.fillRect(xa, RULER, xb - xa, body);
      ctx.fillStyle = c.label;
      ctx.globalAlpha = 0.8;
      ctx.fillText('無人聲', Math.max(xa, 0) + 6, h - 10);
      ctx.globalAlpha = 1;
    }

    // selection
    if (this.sel) {
      ctx.fillStyle = c.sel;
      ctx.fillRect(x(selFrom), 0, x(selTo) - x(selFrom), h);
      ctx.fillStyle = c.accent;
      ctx.fillRect(x(selFrom), RULER - 4, x(selTo) - x(selFrom), 4);
    }

    // waveform
    const dur = this.buffer.duration;
    const mid = RULER + body / 2;
    for (let px = 0; px < Math.ceil(w); px++) {
      const ta = this.t0 + (px / w) * this.span;
      const tb = this.t0 + ((px + 1) / w) * this.span;
      if (tb < 0 || ta > dur) continue;
      const i0 = Math.max(0, Math.floor((ta / dur) * BUCKETS));
      const i1 = Math.min(BUCKETS, Math.max(i0 + 1, Math.ceil((tb / dur) * BUCKETS)));
      let lo = 0;
      let hi = 0;
      for (let i = i0; i < i1; i++) {
        lo = Math.min(lo, this.env[i * 2]);
        hi = Math.max(hi, this.env[i * 2 + 1]);
      }
      ctx.fillStyle = ta >= selFrom && ta < selTo ? c.waveSel : c.wave;
      const y0 = mid - hi * (body / 2) * 0.88;
      const y1 = mid - lo * (body / 2) * 0.88;
      ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
    }

    // bars and beats
    const spb = secPerBeat(this.song);
    const pxPerBeat = (spb / this.span) * w;
    const pxPerBar = pxPerBeat * BEATS_PER_BAR;
    const step = [1, 2, 4, 8, 16, 32].find((s) => s * pxPerBar >= 34) || 64;
    ctx.font = `10px ${c.font}`;
    ctx.textBaseline = 'middle';
    const firstBeat = Math.floor((this.t0 - this.song.offset) / spb);
    const lastBeat = Math.ceil((this.t0 + this.span - this.song.offset) / spb);
    for (let beat = Math.max(0, firstBeat); beat <= lastBeat; beat++) {
      const bx = Math.round(x(this.song.offset + beat * spb));
      const isBar = beat % BEATS_PER_BAR === 0;
      const bar = beat / BEATS_PER_BAR;
      if (isBar) {
        const labelled = bar % step === 0;
        if (!labelled && pxPerBar < 5) continue;
        ctx.fillStyle = c.bar;
        ctx.globalAlpha = labelled ? 1 : 0.45;
        ctx.fillRect(bx, labelled ? 0 : RULER - 7, 1, labelled ? h : h - RULER + 7);
        ctx.globalAlpha = 1;
        if (labelled) {
          ctx.fillStyle = c.label;
          ctx.fillText(String(bar + 1), bx + 4, RULER / 2);
        }
      } else if (pxPerBeat >= 8) {
        ctx.fillStyle = c.beat;
        ctx.fillRect(bx, RULER, 1, body);
        if (pxPerBeat >= 40) {
          ctx.fillStyle = c.label;
          ctx.globalAlpha = 0.5;
          ctx.fillText(`.${(beat % BEATS_PER_BAR) + 1}`, bx + 3, RULER / 2);
          ctx.globalAlpha = 1;
        }
      }
    }

    if (this.sel) {
      ctx.fillStyle = c.accent;
      ctx.fillRect(Math.round(x(selFrom)) - 1, 0, 2, h);
      ctx.fillRect(Math.round(x(selTo)) - 1, 0, 2, h);
    }

    // section labels
    this.flags = [];
    ctx.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
    for (const m of this.song.markers || []) {
      const at = this.dragFlag && this.dragFlag.from === m.beat ? this.dragFlag.to : m.beat;
      const mx = Math.round(x(this.song.offset + at * spb));
      const label = m.name || '段落';
      const tw = ctx.measureText(label).width;
      const x0 = mx;
      const x1 = mx + tw + 12;
      if (x1 < 0 || x0 > w) continue;
      ctx.fillStyle = c.marker;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(mx, RULER, 1, body);
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.roundRect(x0, 2, x1 - x0, RULER - 4, [0, 6, 6, 0]);
      ctx.fill();
      ctx.fillStyle = c.markerInk;
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x0 + 6, RULER / 2 + 0.5);
      this.flags.push({ x0, x1, beat: m.beat });
    }

    // outside the file
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    if (x(0) > 0) ctx.fillRect(0, 0, x(0), h);
    if (x(dur) < w) ctx.fillRect(x(dur), 0, w - x(dur), h);

    // start line (drag it, or click the ruler)
    if (this.cue !== null) {
      const cx = Math.round(x(this.cue));
      ctx.fillStyle = c.head;
      ctx.fillRect(cx - 1, 0, 2, h);
      ctx.beginPath();
      ctx.moveTo(cx - 7, 0);
      ctx.lineTo(cx + 7, 0);
      ctx.lineTo(cx + 7, RULER - 8);
      ctx.lineTo(cx, RULER);
      ctx.lineTo(cx - 7, RULER - 8);
      ctx.closePath();
      ctx.fill();
    }
    if (this.playhead !== null) {
      ctx.fillStyle = c.head;
      ctx.fillRect(Math.round(x(this.playhead)), 0, 2, h);
    }
  }
}
