// Playback: the beat track and a metronome on one Web Audio clock.

import { beatStart, secPerBeat, songEnd, BEATS_PER_BAR } from './model.js';

const LOOKAHEAD = 0.12;   // seconds of clicks scheduled ahead
const TICK_MS = 25;

export class Transport {
  constructor() {
    this.ctx = null;
    this.buffer = null;
    this.source = null;
    this.timer = null;
    this.playing = false;
    this.metronome = true;
    this.useBeat = true;
    this.clickGain = null;
    this.beatGain = null;
    this.clickLevel = 0.6;
    this.beatLevel = 0.9;
  }

  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.clickGain = this.ctx.createGain();
      this.beatGain = this.ctx.createGain();
      this.clickGain.connect(this.ctx.destination);
      this.beatGain.connect(this.ctx.destination);
      this.setLevels(this.clickLevel, this.beatLevel);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  setLevels(click, beat) {
    this.clickLevel = click;
    this.beatLevel = beat;
    if (this.clickGain) this.clickGain.gain.value = click;
    if (this.beatGain) this.beatGain.gain.value = beat;
  }

  async decode(arrayBuffer) {
    const ctx = this.ensure();
    this.buffer = await ctx.decodeAudioData(arrayBuffer);
    return this.buffer;
  }

  get duration() {
    return this.buffer ? this.buffer.duration : 0;
  }

  // Start playing `song` from track time `from` (seconds).
  play(song, from) {
    this.stop();
    const ctx = this.ensure();
    this.song = song;
    this.from = Math.max(0, from);
    this.startAt = ctx.currentTime + 0.06;
    this.playing = true;

    if (this.useBeat && this.buffer && this.from < this.buffer.duration) {
      const src = ctx.createBufferSource();
      src.buffer = this.buffer;
      src.connect(this.beatGain);
      src.start(this.startAt, this.from);
      this.source = src;
    }

    const spb = secPerBeat(song);
    this.nextBeat = Math.max(0, Math.ceil((this.from - song.offset) / spb - 1e-6));
    this.end = Math.max(songEnd(song), this.buffer && this.useBeat ? this.buffer.duration : 0);
    this.schedule();
    this.timer = setInterval(() => this.schedule(), TICK_MS);
  }

  schedule() {
    const { ctx, song } = this;
    const horizon = ctx.currentTime + LOOKAHEAD;
    while (this.nextBeat < song.beats.length) {
      const at = this.toCtx(beatStart(song, this.nextBeat));
      if (at > horizon) break;
      if (this.metronome && at >= ctx.currentTime - 0.01) this.click(at, this.nextBeat % BEATS_PER_BAR === 0);
      this.nextBeat++;
    }
  }

  click(at, accent) {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.frequency.value = accent ? 1760 : 1175;
    env.gain.setValueAtTime(0.0001, at);
    env.gain.exponentialRampToValueAtTime(accent ? 0.9 : 0.55, at + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
    osc.connect(env).connect(this.clickGain);
    osc.start(at);
    osc.stop(at + 0.06);
  }

  toCtx(trackTime) {
    return this.startAt + (trackTime - this.from);
  }

  // Track time you are hearing right now (output latency taken off), or null.
  position() {
    if (!this.playing) return null;
    const lag = this.ctx.outputLatency || this.ctx.baseLatency || 0;
    const t = this.from + (this.ctx.currentTime - this.startAt) - lag;
    return t;
  }

  finished() {
    const t = this.position();
    return t !== null && t > this.end + 0.1;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.source) {
      try { this.source.stop(); } catch { /* already stopped */ }
      this.source.disconnect();
    }
    this.source = null;
    this.playing = false;
  }
}

// Peak envelope for drawing: `buckets` pairs of [min, max] across all channels.
export function peaks(buffer, buckets) {
  const chans = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const per = buffer.length / buckets;
  const out = new Float32Array(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    let lo = 0;
    let hi = 0;
    const a = Math.floor(b * per);
    const z = Math.min(buffer.length, Math.floor((b + 1) * per));
    const step = Math.max(1, Math.floor((z - a) / 256));
    for (const d of chans) {
      for (let i = a; i < z; i += step) {
        const v = d[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    out[b * 2] = lo;
    out[b * 2 + 1] = hi;
  }
  return out;
}

// First moment the track gets loud: a starting guess for where beat 1 lands.
export function firstOnset(buffer) {
  const d = buffer.getChannelData(0);
  let max = 0;
  for (let i = 0; i < d.length; i += 32) max = Math.max(max, Math.abs(d[i]));
  const th = max * 0.08;
  for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > th) return i / buffer.sampleRate;
  return 0;
}
