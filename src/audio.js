// Playback: the beat track and a metronome on one Web Audio clock. A song split into stems plays
// its beat and vocals instead of the original (each with its own level), from the same position.

import { beatStart, secPerBeat, songEnd, BEATS_PER_BAR } from './model.js';

const LOOKAHEAD = 0.12;   // seconds of clicks scheduled ahead
const TICK_MS = 25;

export class Transport {
  constructor() {
    this.ctx = null;
    this.buffer = null;
    this.timer = null;
    this.playing = false;
    this.metronome = true;
    this.useBeat = true;
    this.clickGain = null;
    this.beatGain = null;
    this.clickLevel = 0.6;
    this.beatLevel = 0.9;
    this.stems = null;          // {beat, vocals} AudioBuffers, once split
    this.useStems = false;      // open: play the stems; closed: the original
    this.stemLevels = { beat: 0.9, vocals: 0.9 };
    this.stemGains = {};
    this.sources = [];
  }

  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.clickGain = this.ctx.createGain();
      this.beatGain = this.ctx.createGain();
      this.clickGain.connect(this.ctx.destination);
      this.beatGain.connect(this.ctx.destination);
      for (const k of ['beat', 'vocals']) {
        this.stemGains[k] = this.ctx.createGain();
        this.stemGains[k].gain.value = this.stemLevels[k];
        this.stemGains[k].connect(this.beatGain);   // the song's own level still applies over both
      }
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

  setStemLevel(which, level) {
    this.stemLevels[which] = level;
    if (this.stemGains[which]) this.stemGains[which].gain.value = level;
  }

  // Switch between the original and the stems; while playing, carry on from where it is.
  setUseStems(on) {
    this.useStems = on;
    if (this.playing) this.play(this.song, this.from + (this.ctx.currentTime - this.startAt));
  }

  async decodeOnly(arrayBuffer) {
    return this.ensure().decodeAudioData(arrayBuffer);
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

    const tracks = this.useStems && this.stems
      ? [[this.stems.beat, this.stemGains.beat], [this.stems.vocals, this.stemGains.vocals]]
      : [[this.buffer, this.beatGain]];
    for (const [buffer, out] of tracks) {
      if (!this.useBeat || !buffer || this.from >= buffer.duration) continue;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(out);
      src.start(this.startAt, this.from);
      this.sources.push(src);
    }

    const spb = secPerBeat(song);
    this.nextBeat = Math.ceil((this.from - beatStart(song, 0)) / spb - 1e-6);   // grid index, may be < 0
    this.end = Math.max(songEnd(song), this.buffer && this.useBeat ? this.buffer.duration : 0);
    this.schedule();
    this.timer = setInterval(() => this.schedule(), TICK_MS);
  }

  schedule() {
    const { ctx, song } = this;
    const horizon = ctx.currentTime + LOOKAHEAD;
    for (;;) {
      const t = beatStart(song, this.nextBeat);
      const at = this.toCtx(t);
      if (at > horizon || t > this.end) break;
      const downbeat = ((this.nextBeat % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR === 0;
      if (this.metronome && at >= ctx.currentTime - 0.01) this.click(at, downbeat);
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
    for (const src of this.sources) {
      try { src.stop(); } catch { /* already stopped */ }
      src.disconnect();
    }
    this.sources = [];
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

