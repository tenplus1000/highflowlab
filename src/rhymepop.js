// While a song plays, the marked rhymes pop up beside the lyrics, the way rap shows count them:
// 「雙押 ×1」, and the next time the group lands it jumps to ×2 where it stands. A new group pops in
// below and pushes the ones before it up a row; a group fades out once its last rhyme has been sung.
import { placeIn } from './model.js';
import { rhymeCues } from './rhymerules.js';

const MAX_ROWS = 4;           // older groups beyond this fade out early
const HOLD_MS = 900;          // how long a finished group stays after its last syllable
const FADE_MS = 520;
const JUMP_BEATS = 2;         // a jump further than this (a seek) starts the count display afresh

// The group's own colour, made louder: full saturation, mid lightness.
export function loudColor(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return '#ffd23f';
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0;
  if (max !== min) {
    const d = max - min;
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === min ? 0 : 1;
  let l = Math.min(0.62, Math.max(0.5, (max + min) / 2));
  while (l < 0.8 && luminance(h, s, l) < 0.26) l += 0.02;   // deep hues (blue, violet) lifted to read on the dark page
  return `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
}

function luminance(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(f(0)) + 0.7152 * lin(f(8)) + 0.0722 * lin(f(4));
}

export class RhymePop {
  // el: the stack's container; colorOf(key) → '#rrggbb' for a rhyme group's number or 'triplet'.
  constructor(el, colorOf) {
    this.el = el;
    this.colorOf = colorOf;
    this.rows = new Map();    // cue key → { el, end, finishing }
    this.cues = [];
    this.cuesFor = null;
    this.prev = null;
  }

  // Call on every frame while playing.
  // rules: the rhyme rules in use (rhymerules.js useRules).
  update(song, loc, rules) {
    if (!loc) return;
    if (song !== this.cuesFor || rules !== this.rulesFor) { this.cues = rhymeCues(song, rules); this.cuesFor = song; this.rulesFor = rules; }
    const prev = this.prev;
    this.prev = loc;
    if (!prev) return this.fire({ beat: loc.beat, slot: loc.slot - 0.5 }, loc);
    const back = loc.beat < prev.beat || (loc.beat === prev.beat && loc.slot < prev.slot);
    if (back || loc.beat - prev.beat > JUMP_BEATS) { this.clear(); this.prev = loc; return this.fire({ beat: loc.beat, slot: loc.slot - 0.5 }, loc); }
    this.fire(prev, loc);
  }

  fire(from, to) {
    for (const cue of this.cues) if (placeIn(cue, from, to)) this.show(cue);
    for (const [key, row] of this.rows) {
      if (row.end && !row.finishing && placeIn(row.end, null, to) && !(row.end.beat === to.beat && row.end.slot === to.slot)) {
        row.finishing = setTimeout(() => this.drop(key), HOLD_MS);
      }
    }
  }

  show(cue) {
    const before = this.positions();
    let row = this.rows.get(cue.key);
    if (row) {
      clearTimeout(row.finishing);
      row.finishing = null;
      row.el.classList.remove('out');
      row.el.querySelector('.rp-kind').textContent = cue.label;
      const count = row.el.querySelector('.rp-count');
      count.textContent = cue.tail || `×${cue.count}`;
      count.classList.toggle('tail', Boolean(cue.tail));
      restart(count, 'bump');
    } else {
      const el = document.createElement('div');
      el.className = 'rp-row';
      el.style.setProperty('--rp', loudColor(this.colorOf(cue.key)));
      el.innerHTML = '<div class="rp-badge"><span class="rp-kind"></span><span class="rp-count"></span></div>';
      el.querySelector('.rp-kind').textContent = cue.label;
      el.querySelector('.rp-count').textContent = cue.tail || `×${cue.count}`;
      el.querySelector('.rp-count').classList.toggle('tail', Boolean(cue.tail));
      this.el.append(el);
      row = { el };
      this.rows.set(cue.key, row);
    }
    row.end = cue.last ? cue.end : null;
    this.slide(before);
    const extra = [...this.rows.keys()].slice(0, Math.max(0, this.rows.size - MAX_ROWS));
    for (const k of extra) this.drop(k);
  }

  positions() {
    const at = new Map();
    for (const row of this.rows.values()) at.set(row.el, row.el.getBoundingClientRect().top);
    return at;
  }

  // Rows that moved glide from where they were.
  slide(before) {
    for (const row of this.rows.values()) {
      const was = before.get(row.el);
      if (was === undefined) continue;
      const dy = was - row.el.getBoundingClientRect().top;
      if (!dy) continue;
      row.el.style.transition = 'none';
      row.el.style.transform = `translateY(${dy}px)`;
      row.el.getBoundingClientRect();
      row.el.style.transition = '';
      row.el.style.transform = '';
    }
  }

  drop(key) {
    const row = this.rows.get(key);
    if (!row) return;
    clearTimeout(row.finishing);
    this.rows.delete(key);
    row.el.classList.add('out');
    setTimeout(() => {
      const before = this.positions();
      row.el.remove();
      this.slide(before);
    }, FADE_MS);
  }

  clear() {
    for (const row of this.rows.values()) clearTimeout(row.finishing);
    this.rows.clear();
    this.el.replaceChildren();
    this.prev = null;
  }
}

function restart(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
