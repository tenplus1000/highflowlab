// Beat track view, measured in bars instead of seconds.
// Top: the whole track cut into bars — drag across bars to choose the part the grid covers,
// drag an edge of the chosen part to move it, click to set where playback starts.
// Bottom: the chosen part up close, beat by beat — click to set where playback starts.

import { peaks } from './audio.js';
import { secPerBeat, BEATS_PER_BAR, barAt, trackBeatAt } from './model.js';

const BUCKETS = 6000;
const EDGE_HIT = 8;   // px

export class WaveView {
  constructor(overview, detail, { onRange, onCue }) {
    this.overview = overview;
    this.detail = detail;
    this.onRange = onRange;
    this.onCue = onCue;
    this.buffer = null;
    this.env = null;
    this.song = null;
    this.playhead = null;
    this.cue = null;          // track time
    this.draft = null;        // [a, b] while dragging a range
    this.bindOverview();
    this.bindDetail();
    window.addEventListener('resize', () => this.draw());
  }

  setBuffer(buffer) {
    this.buffer = buffer;
    this.env = buffer ? peaks(buffer, BUCKETS) : null;
    this.draw();
  }

  setSong(song) { this.song = song; this.draw(); }
  setPlayhead(t) { this.playhead = t; this.draw(); }
  setCue(t) { this.cue = t; this.draw(); }

  range() {
    const a = this.song.startBar || 0;
    return [a, a + this.song.beats.length / BEATS_PER_BAR - 1];
  }

  barSec() { return secPerBeat(this.song) * BEATS_PER_BAR; }
  barX(bar, w) { return ((this.song.offset + bar * this.barSec()) / this.buffer.duration) * w; }

  bindOverview() {
    const c = this.overview;
    let mode = null;      // 'new' | 'a' | 'b'
    let anchor = 0;
    let downX = 0;
    let moved = false;
    const timeAt = (e) => {
      const r = c.getBoundingClientRect();
      return (Math.min(Math.max(e.clientX - r.left, 0), r.width) / r.width) * this.buffer.duration;
    };
    const lastBar = () => Math.max(0, Math.ceil((this.buffer.duration - this.song.offset) / this.barSec()) - 1);
    const clampBar = (b) => Math.min(Math.max(b, 0), lastBar());

    c.addEventListener('pointermove', (e) => {
      if (!this.buffer || !this.song) return;
      if (mode) {
        if (Math.abs(e.clientX - downX) > 3) moved = true;
        if (!moved) return;
        const b = clampBar(barAt(this.song, timeAt(e)));
        this.draft = mode === 'a' ? [b, anchor] : mode === 'b' ? [anchor, b] : [anchor, b];
        this.draw();
        return;
      }
      c.style.cursor = this.edgeAt(e) ? 'ew-resize' : 'pointer';
    });
    c.addEventListener('pointerdown', (e) => {
      if (!this.buffer || !this.song) return;
      c.setPointerCapture(e.pointerId);
      downX = e.clientX;
      moved = false;
      const [a, b] = this.range();
      const edge = this.edgeAt(e);
      if (edge === 'a') { mode = 'a'; anchor = b; } else if (edge === 'b') { mode = 'b'; anchor = a; } else {
        mode = 'new';
        anchor = clampBar(barAt(this.song, timeAt(e)));
      }
    });
    const end = (e) => {
      if (!mode) return;
      if (moved && this.draft) {
        const [x, y] = this.draft;
        this.onRange(Math.min(x, y), Math.max(x, y));
      } else if (!moved) {
        this.onCue(trackBeatAt(this.song, timeAt(e)));
      }
      mode = null;
      this.draft = null;
      this.draw();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { mode = null; this.draft = null; this.draw(); });
  }

  edgeAt(e) {
    const r = this.overview.getBoundingClientRect();
    const x = e.clientX - r.left;
    const [a, b] = this.range();
    if (Math.abs(x - this.barX(a, r.width)) < EDGE_HIT) return 'a';
    if (Math.abs(x - this.barX(b + 1, r.width)) < EDGE_HIT) return 'b';
    return null;
  }

  detailSpan() {
    const [a, b] = this.range();
    const pad = this.barSec() * 0.25;
    return [this.song.offset + a * this.barSec() - pad, this.song.offset + (b + 1) * this.barSec() + pad];
  }

  bindDetail() {
    const c = this.detail;
    c.addEventListener('pointerdown', (e) => {
      if (!this.buffer || !this.song) return;
      const r = c.getBoundingClientRect();
      const [t0, t1] = this.detailSpan();
      const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
      this.onCue(trackBeatAt(this.song, t));
    });
  }

  fit(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: r.width, h: r.height };
  }

  colors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return {
      wave: v('--wave'), waveSel: v('--wave-sel'), bar: v('--wave-bar'), beat: v('--wave-beat'),
      sel: v('--sel'), accent: v('--accent'), head: v('--playhead'), label: v('--muted'), font: v('--mono'),
    };
  }

  draw() {
    if (!this.buffer || !this.song) {
      for (const c of [this.overview, this.detail]) { const { ctx, w, h } = this.fit(c); ctx.clearRect(0, 0, w, h); }
      return;
    }
    const range = this.draft
      ? [Math.min(...this.draft), Math.max(...this.draft)]
      : this.range();
    this.drawOverview(range);
    this.drawDetail();
  }

  waveform(ctx, w, h, t0, t1, selFrom, selTo, c) {
    const dur = this.buffer.duration;
    const mid = h / 2;
    for (let px = 0; px < Math.ceil(w); px++) {
      const ta = t0 + (px / w) * (t1 - t0);
      const tb = t0 + ((px + 1) / w) * (t1 - t0);
      if (tb < 0 || ta > dur) continue;
      const a = Math.max(0, Math.floor((ta / dur) * BUCKETS));
      const b = Math.min(BUCKETS, Math.max(a + 1, Math.ceil((tb / dur) * BUCKETS)));
      let lo = 0;
      let hi = 0;
      for (let i = a; i < b; i++) {
        lo = Math.min(lo, this.env[i * 2]);
        hi = Math.max(hi, this.env[i * 2 + 1]);
      }
      ctx.fillStyle = ta >= selFrom && ta < selTo ? c.waveSel : c.wave;
      const y0 = mid - hi * mid * 0.86;
      const y1 = mid - lo * mid * 0.86;
      ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
    }
  }

  drawOverview([a, b]) {
    const { ctx, w, h } = this.fit(this.overview);
    const c = this.colors();
    ctx.clearRect(0, 0, w, h);
    const dur = this.buffer.duration;
    const x = (t) => (t / dur) * w;
    const bs = this.barSec();
    const selFrom = this.song.offset + a * bs;
    const selTo = this.song.offset + (b + 1) * bs;

    ctx.fillStyle = c.sel;
    ctx.beginPath();
    ctx.roundRect(x(selFrom), 0, x(selTo) - x(selFrom), h, 6);
    ctx.fill();

    this.waveform(ctx, w, h, 0, dur, selFrom, selTo, c);

    // bar lines and numbers
    const pxPerBar = (bs / dur) * w;
    const step = [1, 2, 4, 8, 16, 32].find((s) => s * pxPerBar >= 30) || 64;
    ctx.font = `10px ${c.font}`;
    ctx.textBaseline = 'top';
    const total = Math.ceil((dur - this.song.offset) / bs);
    for (let bar = 0; bar <= total; bar++) {
      const bx = Math.round(x(this.song.offset + bar * bs));
      if (pxPerBar >= 4 || bar % 4 === 0) {
        ctx.fillStyle = bar % 4 === 0 ? c.bar : c.beat;
        ctx.fillRect(bx, bar % step === 0 ? 0 : h * 0.72, 1, bar % step === 0 ? h : h * 0.28);
      }
      if (bar % step === 0 && bar < total) {
        ctx.fillStyle = c.label;
        ctx.fillText(String(bar + 1), bx + 3, 3);
      }
    }

    // edges of the chosen part
    ctx.fillStyle = c.accent;
    ctx.fillRect(Math.round(x(selFrom)) - 1, 0, 3, h);
    ctx.fillRect(Math.round(x(selTo)) - 1, 0, 3, h);

    this.marks(ctx, h, x, c);
  }

  drawDetail() {
    const { ctx, w, h } = this.fit(this.detail);
    const c = this.colors();
    ctx.clearRect(0, 0, w, h);
    const [t0, t1] = this.detailSpan();
    const x = (t) => ((t - t0) / (t1 - t0)) * w;
    const [a, b] = this.range();
    const bs = this.barSec();
    const spb = secPerBeat(this.song);
    this.waveform(ctx, w, h, t0, t1, this.song.offset + a * bs, this.song.offset + (b + 1) * bs, c);

    const pxPerBeat = (spb / (t1 - t0)) * w;
    const pxPerBar = pxPerBeat * BEATS_PER_BAR;
    const step = [1, 2, 4, 8, 16].find((s) => s * pxPerBar >= 34) || 32;
    ctx.font = `10px ${c.font}`;
    ctx.textBaseline = 'top';
    for (let beat = a * BEATS_PER_BAR; beat <= (b + 1) * BEATS_PER_BAR; beat++) {
      const bx = Math.round(x(this.song.offset + beat * spb));
      const isBar = beat % BEATS_PER_BAR === 0;
      if (!isBar && pxPerBeat < 7) continue;
      ctx.fillStyle = isBar ? c.bar : c.beat;
      ctx.fillRect(bx, isBar ? 0 : h * 0.6, 1, isBar ? h : h * 0.4);
      const bar = beat / BEATS_PER_BAR;
      if (isBar && bar <= b && (bar - a) % step === 0) {
        ctx.fillStyle = c.label;
        ctx.fillText(String(bar + 1), bx + 3, 3);
      }
    }
    this.marks(ctx, h, x, c);
  }

  marks(ctx, h, x, c) {
    if (this.cue !== null) {
      const cx = Math.round(x(this.cue));
      ctx.fillStyle = c.head;
      ctx.beginPath();
      ctx.moveTo(cx - 5, 0);
      ctx.lineTo(cx + 5, 0);
      ctx.lineTo(cx, 7);
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.fillRect(cx, 0, 1, h);
      ctx.globalAlpha = 1;
    }
    if (this.playhead !== null) {
      ctx.fillStyle = c.head;
      ctx.fillRect(Math.round(x(this.playhead)), 0, 2, h);
    }
  }
}
