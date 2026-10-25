// Beat track view: the whole track on top, a close-up around beat 1 below.
// Drag either one to move where the grid starts.

import { peaks } from './audio.js';
import { secPerBeat, BEATS_PER_BAR } from './model.js';

const BUCKETS = 6000;
const ZOOM_BEFORE = 0.4;   // seconds shown before beat 1 in the close-up
const ZOOM_SPAN = 2.4;     // seconds shown in the close-up

export class WaveView {
  constructor(overview, zoom, onOffset) {
    this.overview = overview;
    this.zoom = zoom;
    this.onOffset = onOffset;
    this.buffer = null;
    this.env = null;
    this.song = null;
    this.playhead = null;
    this.bind(overview, false);
    this.bind(zoom, true);
    window.addEventListener('resize', () => this.draw());
  }

  setBuffer(buffer) {
    this.buffer = buffer;
    this.env = buffer ? peaks(buffer, BUCKETS) : null;
    this.zoomFrom = null;
    this.draw();
  }

  setSong(song) {
    this.song = song;
    this.draw();
  }

  setPlayhead(t) {
    this.playhead = t;
    this.draw();
  }

  bind(canvas, isZoom) {
    let dragging = false;
    let startX = 0;
    let startOffset = 0;
    const toTime = (e) => {
      const r = canvas.getBoundingClientRect();
      const x = Math.min(Math.max(e.clientX - r.left, 0), r.width);
      if (!isZoom) return (x / r.width) * this.buffer.duration;
      return startOffset + ((e.clientX - startX) / r.width) * ZOOM_SPAN;
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.buffer || !this.song) return;
      dragging = true;
      startX = e.clientX;
      startOffset = this.song.offset;
      this.zoomFrom = isZoom ? this.song.offset - ZOOM_BEFORE : null;
      canvas.setPointerCapture(e.pointerId);
      if (!isZoom) this.onOffset(toTime(e));
    });
    canvas.addEventListener('pointermove', (e) => {
      if (dragging) this.onOffset(Math.max(0, toTime(e)));
    });
    const end = () => { dragging = false; this.zoomFrom = null; this.draw(); };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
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
    return { wave: v('--wave'), bar: v('--wave-bar'), beat: v('--wave-beat'), start: v('--accent'), head: v('--playhead') };
  }

  draw() {
    this.drawOne(this.overview, 0, this.buffer ? this.buffer.duration : 1);
    const off = this.song ? this.song.offset : 0;
    const from = this.zoomFrom ?? off - ZOOM_BEFORE;
    this.drawOne(this.zoom, from, from + ZOOM_SPAN);
  }

  drawOne(canvas, t0, t1) {
    const { ctx, w, h } = this.fit(canvas);
    ctx.clearRect(0, 0, w, h);
    if (!this.buffer || !this.song) return;
    const c = this.colors();
    const dur = this.buffer.duration;
    const x = (t) => ((t - t0) / (t1 - t0)) * w;
    const mid = h / 2;

    // waveform
    ctx.fillStyle = c.wave;
    const cols = Math.ceil(w);
    for (let px = 0; px < cols; px++) {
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
      const y0 = mid - hi * mid * 0.92;
      const y1 = mid - lo * mid * 0.92;
      ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
    }

    // beat lines from beat 1 onward
    const spb = secPerBeat(this.song);
    const pxPerBeat = (spb / (t1 - t0)) * w;
    const first = Math.max(0, Math.floor((t0 - this.song.offset) / spb));
    for (let i = first; ; i++) {
      const t = this.song.offset + i * spb;
      if (t > t1) break;
      const isBar = i % BEATS_PER_BAR === 0;
      if (!isBar && pxPerBeat < 6) continue;
      if (isBar && pxPerBeat * BEATS_PER_BAR < 5) continue;
      ctx.fillStyle = isBar ? c.bar : c.beat;
      ctx.fillRect(Math.round(x(t)), 0, 1, h);
    }

    // beat 1
    ctx.fillStyle = c.start;
    ctx.fillRect(Math.round(x(this.song.offset)) - 1, 0, 3, h);

    if (this.playhead !== null && this.playhead >= t0 && this.playhead <= t1) {
      ctx.fillStyle = c.head;
      ctx.fillRect(Math.round(x(this.playhead)), 0, 2, h);
    }
  }
}
