// Beat track view, worked like a DAW playlist:
//   wheel            zoom around the mouse (the page does not scroll)
//   drag             move left / right
//   double-click     set where playback starts (snapped to the chosen grid)
//   drag on ruler    choose the bars the writing grid covers; drag an edge to move it

import { peaks } from './audio.js';
import { secPerBeat, BEATS_PER_BAR } from './model.js';

const BUCKETS = 8000;
const RULER = 22;      // px
const EDGE_HIT = 7;    // px

export const SNAPS = [
  { key: 'bar', label: '小節', beats: BEATS_PER_BAR },
  { key: 'beat', label: '拍', beats: 1 },
  { key: 'quarter', label: '¼拍', beats: 0.25 },
  { key: 'off', label: '不對齊', beats: 0 },
];

export class WaveView {
  constructor(canvas, { onRange, onCue }) {
    this.canvas = canvas;
    this.onRange = onRange;
    this.onCue = onCue;
    this.buffer = null;
    this.env = null;
    this.song = null;
    this.playhead = null;
    this.cue = null;        // track time
    this.draft = null;      // [a, b] bars while dragging on the ruler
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
    if (t !== null && (t < this.t0 || t > this.t0 + this.span * 0.92)) {
      this.t0 = this.clampStart(t - this.span * 0.1);
    }
    this.draw();
  }

  fitAll() {
    if (!this.buffer) return;
    this.t0 = 0;
    this.span = this.buffer.duration;
    this.draw();
  }

  fitRange() {
    if (!this.buffer || !this.song) return;
    const [a, b] = this.range();
    const bs = this.barSec();
    const pad = bs * 0.5;
    this.span = Math.min(this.buffer.duration, (b - a + 1) * bs + pad * 2);
    this.t0 = this.clampStart(this.barTime(a) - pad);
    this.draw();
  }

  zoom(factor, atTime) {
    if (!this.buffer) return;
    const min = secPerBeat(this.song) * 2;
    const span = Math.min(this.buffer.duration, Math.max(min, this.span * factor));
    const at = atTime ?? this.t0 + this.span / 2;
    const rel = (at - this.t0) / this.span;
    this.span = span;
    this.t0 = this.clampStart(at - rel * span);
    this.draw();
  }

  clampStart(t) {
    return Math.min(Math.max(t, 0), Math.max(0, this.buffer.duration - this.span));
  }

  range() {
    const a = this.song.startBar || 0;
    return [a, a + this.song.beats.length / BEATS_PER_BAR - 1];
  }

  barSec() { return secPerBeat(this.song) * BEATS_PER_BAR; }
  barTime(bar) { return this.song.offset + bar * this.barSec(); }
  lastBar() { return Math.max(0, Math.ceil((this.buffer.duration - this.song.offset) / this.barSec()) - 1); }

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
    let mode = null;        // 'pan' | 'new' | 'a' | 'b'
    let downX = 0;
    let downT0 = 0;
    let anchor = 0;

    const ready = () => this.buffer && this.song;
    const onRuler = (e) => e.clientY - c.getBoundingClientRect().top < RULER;
    const barAtX = (x) => Math.min(Math.max(Math.floor((this.timeAtX(x) - this.song.offset) / this.barSec()), 0), this.lastBar());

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
      c.setPointerCapture(e.pointerId);
      downX = e.clientX;
      downT0 = this.t0;
      if (onRuler(e)) {
        const edge = this.edgeAt(e.clientX);
        const [a, b] = this.range();
        if (edge === 'a') { mode = 'a'; anchor = b; } else if (edge === 'b') { mode = 'b'; anchor = a; } else {
          mode = 'new';
          anchor = barAtX(e.clientX);
          this.draft = [anchor, anchor];
        }
      } else {
        mode = 'pan';
        c.classList.add('grabbing');
      }
      this.draw();
    });

    c.addEventListener('pointermove', (e) => {
      if (!ready()) return;
      if (!mode) {
        c.style.cursor = onRuler(e) ? (this.edgeAt(e.clientX) ? 'ew-resize' : 'text') : 'grab';
        return;
      }
      if (mode === 'pan') {
        this.t0 = this.clampStart(downT0 - ((e.clientX - downX) / c.clientWidth) * this.span);
        this.draw();
        return;
      }
      this.draft = [anchor, barAtX(e.clientX)];
      this.draw();
    });

    const end = () => {
      if (mode && mode !== 'pan' && this.draft) {
        const [x, y] = this.draft;
        this.onRange(Math.min(x, y), Math.max(x, y));
      }
      mode = null;
      this.draft = null;
      c.classList.remove('grabbing');
      this.draw();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);

    c.addEventListener('dblclick', (e) => {
      if (!ready() || onRuler(e)) return;
      this.onCue(Math.max(0, this.snapBeat(this.timeAtX(e.clientX))));
    });
  }

  edgeAt(clientX) {
    const r = this.canvas.getBoundingClientRect();
    const x = clientX - r.left;
    const [a, b] = this.range();
    if (Math.abs(x - this.xOf(this.barTime(a), r.width)) < EDGE_HIT) return 'a';
    if (Math.abs(x - this.xOf(this.barTime(b + 1), r.width)) < EDGE_HIT) return 'b';
    return null;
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
      ruler: v('--ruler'), font: v('--mono'),
    };
  }

  draw() {
    const { ctx, w, h } = this.fit();
    ctx.clearRect(0, 0, w, h);
    if (!this.buffer || !this.song) return;
    const c = this.colors();
    const [a, b] = this.draft ? [Math.min(...this.draft), Math.max(...this.draft)] : this.range();
    const selFrom = this.barTime(a);
    const selTo = this.barTime(b + 1);
    const x = (t) => this.xOf(t, w);
    const body = h - RULER;

    // ruler
    ctx.fillStyle = c.ruler;
    ctx.fillRect(0, 0, w, RULER);
    ctx.fillStyle = c.sel;
    ctx.fillRect(x(selFrom), 0, x(selTo) - x(selFrom), h);
    ctx.fillStyle = c.accent;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(x(selFrom), RULER - 4, x(selTo) - x(selFrom), 4);
    ctx.globalAlpha = 1;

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

    // range edges
    ctx.fillStyle = c.accent;
    ctx.fillRect(Math.round(x(selFrom)) - 1, 0, 2, h);
    ctx.fillRect(Math.round(x(selTo)) - 1, 0, 2, h);

    // start marker
    if (this.cue !== null) {
      const cx = Math.round(x(this.cue));
      ctx.fillStyle = c.head;
      ctx.beginPath();
      ctx.moveTo(cx - 6, RULER - 9);
      ctx.lineTo(cx + 6, RULER - 9);
      ctx.lineTo(cx, RULER);
      ctx.fill();
      ctx.globalAlpha = 0.55;
      ctx.fillRect(cx, RULER, 1, body);
      ctx.globalAlpha = 1;
    }
    if (this.playhead !== null) {
      ctx.fillStyle = c.head;
      ctx.fillRect(Math.round(x(this.playhead)), 0, 2, h);
    }
  }
}
