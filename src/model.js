// Song model: pure functions, no DOM, no audio.
//
// A song is a list of beats (4/4, so four beats make a bar). Each beat is split
// into slots; a slot holds one syllable token or null (a rest).
// Token: { t: text, j: joinsNext, r?: rhyme groups, e?: line end } — joinsNext marks a word split
// across slots ("Ex-plain"); r lists the rhyme groups (0, 1, …) the syllable is in: a syllable can
// rhyme one way with some lines and another way with others; e says where a line (a sentence) ends:
// 1 after this syllable, 0 not here, 2 wherever the bar lines say (see songLines).
// Beat: { slots, by?: singer, over?: [{ slots, by? }], span?: beats } — span > 1 makes the beat
// cover the next span-1 beats as one cell (it may run over bar lines), its slots spread evenly over all of them
// (2 + 3 slots merged: 5 even slots across two beats, which puts syllables off the beat). — by is who sings it (an index into
// song.singers); over holds other voices singing in the same beat (after two songs are merged).

export const BEATS_PER_BAR = 4;
export const ROW_CHOICES = [4, 8, 16];
export const SLOT_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8];
export const MAX_RHYMES = 100;

// Where a song is on its way out, in order. A song holds one key ('' = not marked yet).
export const STATUSES = [
  { key: 'beat-only', name: '只有 beat', note: '有 beat，還沒有詞' },
  { key: 'words-only', name: '只有詞', note: '有詞和想法，還沒有 beat、還沒編曲' },
  { key: 'unrecorded', name: '未錄音', note: '編好了，還沒錄' },
  { key: 'demo', name: 'demo', note: '錄了 demo' },
  { key: 'tracked', name: '過檔', note: '正式錄好，檔案過好了' },
  { key: 'mastered', name: '成品', note: '混音、母帶都完成' },
  { key: 'karaoke', name: 'kala', note: '卡拉格子對好了' },
  { key: 'released', name: '發行', note: '發了，有連結和字幕' },
  { key: 'hf-done', name: 'HF 成品', note: '全部都有，格式校正完' },
];

// Older songs may carry a status that was folded into another.
const STATUS_FOLDED = { unarranged: 'words-only' };
export const foldStatus = (status) => STATUS_FOLDED[status] || status;

// What the song's audio is, by where the song is: a beat to write on, the song itself, or just
// an audio file. It names the audio wherever the page shows it.
export function audioKind(status) {
  const at = STATUSES.findIndex((x) => x.key === status);
  if (status === 'beat-only' || status === 'unrecorded') return { key: 'beat', name: 'beat' };
  if (at >= STATUSES.findIndex((x) => x.key === 'demo')) return { key: 'song', name: '歌曲' };
  return { key: 'audio', name: '音檔' };
}

export function emptyBeat(n = 1) {
  return { slots: Array(n).fill(null) };
}

export function newSong({ bpm = 90, beatsPerRow = 8, bars = 8 } = {}) {
  return {
    version: 1,
    title: '',
    beat: '',           // file name of the beat track
    bpm,
    offset: 0,          // fine shift of the whole beat track, seconds (shown to the writer in beats)
    startBar: 0,        // bar of the beat track where the grid's first bar lands
    cue: null,          // track beat (from bar 1, may be fractional) where playback starts; null = grid start
    rests: [],          // [from, to] grid bars without vocals
    markers: [],        // { beat, name } section labels at track beats
    rhymeColors: [],    // colour the writer picked for each rhyme group ('#rrggbb'), or null for the default
    status: '',         // where the song is (a STATUSES key)
    owner: '',          // the main owner: a person id (people/<id>.json beside the songs)
    others: [],         // more owners, person ids
    credits: null,      // reserved: who did what (format to come)
    singers: [],        // { name, color? } who sings; a beat's `by` points here
    beatsPerRow,
    beats: Array.from({ length: bars * BEATS_PER_BAR }, () => emptyBeat()),
  };
}

// ---------- syllables ----------

const HAN = /[㐀-鿿豈-﫿\u{20000}-\u{2ffff}々〇]/u;
const KANA = /[぀-ヿ]/;
const BOPO = /[ㄅ-ㄯㆠ-ㆿ]/;
const TONE = /[ˊˇˋ˙]/;
const PUNCT = /[\p{P}\p{S}]/u;

function isWordy(token) {
  const c = Array.from(token.t)[0] || '';
  return !(HAN.test(c) || KANA.test(c) || BOPO.test(c));
}

// Text → tokens. Rules:
//   each Han / kana character is one syllable
//   a run of bopomofo up to its tone mark is one syllable (ㄉㄧㄡˇ)
//   a Latin word is one syllable unless split with "-" (Ex-plain)
//   "_" is a rest, "/" forces a break, punctuation sticks to the syllable before it
export function tokenize(text) {
  const out = [];
  let word = '';
  let bopo = '';
  const flushWord = (join = false) => {
    if (word) out.push({ t: word, j: join });
    word = '';
  };
  const flushBopo = () => {
    if (bopo) out.push({ t: bopo, j: false });
    bopo = '';
  };
  const flush = () => { flushWord(); flushBopo(); };
  const attach = (c) => {
    const last = out[out.length - 1];
    if (last) last.t += c;
  };

  for (const c of Array.from(text || '')) {
    if (/\s/.test(c) || c === '/') { flush(); continue; }
    if (c === '_') { flush(); out.push(null); continue; }
    if (c === '-' && word) { flushWord(true); continue; }
    if (BOPO.test(c)) { flushWord(); bopo += c; continue; }
    if (TONE.test(c)) {
      if (bopo) { bopo += c; flushBopo(); } else attach(c);
      continue;
    }
    if (HAN.test(c) || KANA.test(c)) { flush(); out.push({ t: c, j: false }); continue; }
    if (PUNCT.test(c) && c !== "'" && c !== '’') {
      if (word) word += c;
      else { flushBopo(); attach(c); }
      continue;
    }
    flushBopo();
    word += c;
  }
  flush();
  return out;
}

export function filledCount(beat) {
  return beat.slots.filter(Boolean).length;
}

// The smallest number of slots that keeps every syllable (trailing rests can go).
export function minSlots(beat) {
  let last = -1;
  beat.slots.forEach((s, i) => { if (s) last = i; });
  return Math.max(last + 1, 1);
}

// Text typed for one beat → beat. `n` is the subdivision the writer chose;
// it grows if the text has more syllables than that.
export function beatFromText(text, n = 1) {
  const tokens = tokenize(text);
  const size = Math.max(n, tokens.length, 1);
  return { slots: [...tokens, ...Array(size - tokens.length).fill(null)] };
}

// Beat → editable text (inverse of beatFromText, trailing rests dropped).
export function beatToText(beat) {
  const slots = beat.slots.slice(0, minSlots(beat));
  if (!slots.some(Boolean)) return '';
  let s = '';
  let prev = null;
  for (const tok of slots) {
    if (tok === null) { s += '_'; prev = null; continue; }
    if (prev && !prev.j && (isWordy(prev) || isWordy(tok))) s += ' ';
    s += tok.t + (tok.j ? '-' : '');
    prev = tok;
  }
  return s;
}

// ---------- rhymes ----------

// Retyping a beat makes new tokens; the syllables that are still there keep their rhyme groups
// and their line ends.
export function keepRhymes(old, beat) {
  const marked = (old?.slots || []).filter((tok) => tok && (tok.r?.length || tok.e !== undefined));
  if (!marked.length) return beat;
  let from = 0;
  const slots = beat.slots.map((tok) => {
    if (!tok) return tok;
    const olds = (old.slots || []).filter(Boolean);
    for (let k = from; k < olds.length; k++) {
      if (olds[k].t === tok.t) {
        from = k + 1;
        const kept = { ...tok };
        if (olds[k].r?.length) kept.r = olds[k].r.slice();
        if (olds[k].e !== undefined) kept.e = olds[k].e;
        return kept;
      }
    }
    return tok;
  });
  return { slots };
}

// ---------- lines ----------
// A line (a sentence) is where the singing comes to a close. By default every bar is one line;
// the writer cuts a line after any syllable (e: 1 on it) or joins two across a bar line (e: 0 on
// the bar's last syllable). Lines are counted over sung syllables only, so a bar of rests is no
// line. Kept on the syllables, the lines move with the words and do not change with how many beats
// a row shows.
const sungInOrder = (song) => {
  const out = [];
  song.beats.forEach((b, i) => b.slots.forEach((tok, k) => { if (tok) out.push({ beat: i, slot: k, tok }); }));
  return out;
};
const barOf = (beat) => Math.floor(beat / BEATS_PER_BAR);

// { of: 'beat:slot' → line number, ends: Set of 'beat:slot' closing a line, first/last: line →
// { beat, slot }, count }
export function songLines(song) {
  const sung = sungInOrder(song);
  const of = new Map();
  const ends = new Set();
  const first = new Map();
  const last = new Map();
  let line = 0;
  sung.forEach((x, n) => {
    const key = `${x.beat}:${x.slot}`;
    of.set(key, line);
    if (!first.has(line)) first.set(line, { beat: x.beat, slot: x.slot });
    last.set(line, { beat: x.beat, slot: x.slot });
    const next = sung[n + 1];
    const barLine = !next || barOf(next.beat) !== barOf(x.beat);
    if (x.tok.e === 1 || (x.tok.e !== 0 && barLine) || !next) { ends.add(key); line++; }
  });
  return { of, ends, first, last, count: line };
}

// Syllables followed by a rest: where a line might end (shown as a hint, never cut on its own).
export function pausesAfter(song) {
  const out = new Set();
  song.beats.forEach((b, i) => b.slots.forEach((tok, k) => {
    if (!tok) return;
    const next = k + 1 < b.slots.length ? b.slots[k + 1] : song.beats[i + 1]?.slots[0];
    if (next === null || (k + 1 >= b.slots.length && song.beats[i + 1] && !song.beats[i + 1].slots.some(Boolean))) out.add(`${i}:${k}`);
  }));
  return out;
}

// Once the writer has touched the lines, every syllable says whether it ends one (e: 1 or 0), so
// moving the bar lines (beats put in or taken out) moves no line end. A stretch the writer set back
// to a line a bar says so (e: 2) and keeps following the bar lines, whatever is cut elsewhere,
// until the writer cuts in it again.
function fixLines(song) {
  const { ends } = songLines(song);
  const beats = song.beats.map((b, i) => (b.slots.some((tok) => tok && tok.e === undefined)
    ? { ...b, slots: b.slots.map((tok, k) => (tok && tok.e === undefined ? { ...tok, e: ends.has(`${i}:${k}`) ? 1 : 0 } : tok)) }
    : b));
  return { ...song, beats };
}

function markEnd(song, beat, slot, e) {
  const slots = song.beats[beat].slots.slice();
  const tok = { ...slots[slot] };
  if (e === undefined) delete tok.e; else tok.e = e;
  slots[slot] = tok;
  const beats = song.beats.slice();
  beats[beat] = { ...beats[beat], slots };
  return { ...song, beats };
}

// Cut the line after this syllable, or join it to the next when one ends here.
export function toggleLineEnd(song, beat, slot) {
  if (!song.beats[beat]?.slots[slot]) return song;
  const fixed = fixLines(song);
  return markEnd(fixed, beat, slot, songLines(fixed).ends.has(`${beat}:${slot}`) ? 0 : 1);
}

// Lines of n beats over beats from..to, counted from the stretch's first beat; its last syllable
// ends a line. n = 0 sets the stretch back to a line a bar.
export function setLines(song, from, to, n) {
  const inside = (x) => x.beat >= from && x.beat <= to;
  if (!n) {
    let out = fixLines(song);
    for (const x of sungInOrder(out).filter(inside)) out = markEnd(out, x.beat, x.slot, 2);
    return out;
  }
  let out = fixLines(song);
  const sung = sungInOrder(out).filter(inside);
  sung.forEach((x, idx) => {
    const next = sung[idx + 1];
    const end = !next || Math.floor((next.beat - from) / n) !== Math.floor((x.beat - from) / n);
    out = markEnd(out, x.beat, x.slot, end ? 1 : 0);
  });
  return out;
}


// The rhyme groups up to the highest one in use: for each group, its members, a member being
// a run of syllables in a row that are all in that group (a 5-syllable run is one five-syllable
// rhyme). A rest inside a beat does not break a run; a whole beat of rest does. Member: { beat,
// slot, n, text, end }, end being where its last syllable is.
export function rhymeMembers(song) {
  const groups = [];
  const open = new Map();     // group → the member still growing
  song.beats.forEach((beat, i) => {
    if (!beat.slots.some(Boolean) && !(headOf(song, i) < i)) open.clear();   // a silent beat ends every run
    beat.slots.forEach((tok, k) => {
      if (!tok) return;
      const rs = tok.r || [];
      for (const g of [...open.keys()]) if (!rs.includes(g)) open.delete(g);
      for (const g of rs) {
        while (groups.length <= g) groups.push([]);
        const m = open.get(g);
        if (m) { m.n++; m.text += tok.t; m.end = { beat: i, slot: k }; continue; }
        const fresh = { beat: i, slot: k, n: 1, text: tok.t, end: { beat: i, slot: k } };
        groups[g].push(fresh);
        open.set(g, fresh);
      }
    });
  });
  return groups;
}

const RHYME_DIGITS = ['', '單', '雙', '三', '四', '五', '六', '七', '八', '九', '十'];
// 單押, 雙押 … 十押, then 11押 and on.
export function rhymeKind(n) {
  return `${RHYME_DIGITS[n] || n}押`;
}

// Whether the place `at` ({ beat, slot }) comes after `from` and no later than `to`.
export function placeIn(at, from, to) {
  const cmp = (a, b) => a.beat - b.beat || a.slot - b.slot;
  return (!from || cmp(at, from) > 0) && cmp(at, to) <= 0;
}

// Move rhyme group `from` to place `to`; the groups in between shift over by one.
// Returns the renumbering too, so other state (the group being marked) can follow.
export function moveRhymeGroup(song, from, to) {
  const map = (g) => {
    if (g === from) return to;
    if (from < to && g > from && g <= to) return g - 1;
    if (to < from && g >= to && g < from) return g + 1;
    return g;
  };
  const move = (slots) => slots.map((tok) => (tok?.r?.length ? { ...tok, r: tok.r.map(map) } : tok));
  const beats = song.beats.map((beat) => ({
    ...beat,
    slots: move(beat.slots),
    ...(beat.over ? { over: beat.over.map((x) => ({ ...x, slots: move(x.slots) })) } : {}),
  }));
  const colors = [];
  (song.rhymeColors || []).forEach((c, g) => { if (c) colors[map(g)] = c; });   // a group keeps its colour
  return { song: { ...song, beats, rhymeColors: Array.from(colors, (c) => c || null) }, map };
}

export function setSlotCount(beat, n) {
  const size = Math.max(n, minSlots(beat));
  const slots = beat.slots.slice(0, size);
  while (slots.length < size) slots.push(null);
  return { ...beat, slots };
}

// ---------- time ----------

export function secPerBeat(song) {
  return 60 / song.bpm;
}

// Track time of grid beat i.
export function beatStart(song, i) {
  return song.offset + ((song.startBar || 0) * BEATS_PER_BAR + i) * secPerBeat(song);
}

export function slotStart(song, i, k) {
  return beatStart(song, i) + (k * secPerBeat(song) * spanOf(song, i)) / song.beats[i].slots.length;
}

// ---------- merged beats ----------

// The most beats one merged cell may cover.
export const MAX_SPAN = 8 * BEATS_PER_BAR;

// How many beats beat i covers: its span, cut at the end of the song, at a bar without vocals,
// and at the first covered beat that is not empty (moving beats around can leave such a thing behind).
export function spanOf(song, i) {
  const want = Math.min(song.beats[i]?.span || 1, MAX_SPAN);
  if (want < 2) return 1;
  let k = 1;
  while (k < want && song.beats[i + k] && !song.beats[i + k].slots.some(Boolean) && !(song.beats[i + k].span > 1)
    && !((i + k) % BEATS_PER_BAR === 0 && restAt(song, (i + k) / BEATS_PER_BAR))) k++;
  return k;
}

// The beat whose cell beat i is in (itself unless a merged beat before it covers it).
export function headOf(song, i) {
  for (let h = i - 1; h >= Math.max(0, i - MAX_SPAN + 1); h--) {
    if (spanOf(song, h) > i - h) return h;
  }
  return i;
}

// Which of a merged cell's slots fall in its beats from..to-1 (counted from the head):
// slot j of n spread over span beats starts at beat j*span/n.
export function slotsInBeats(song, i, from, to) {
  const n = song.beats[i].slots.length, span = spanOf(song, i);
  const out = [];
  for (let j = 0; j < n; j++) {
    const at = Math.floor((j * span) / n + 1e-9);
    if (at >= from && at < to) out.push(j);
  }
  return out;
}

// Merge beats (grid indices, next to each other) into one cell: their slots one after
// another, spread over all of them. Returns { song } or { error }.
export function mergeBeats(song, list) {
  const heads = [...new Set(list.map((i) => headOf(song, i)))].sort((a, b) => a - b);
  // every beat the picked cells cover (a picked merged cell brings all of its beats)
  const beats = heads.flatMap((h) => Array.from({ length: spanOf(song, h) }, (_, n) => h + n));
  if (beats.length < 2) return { error: '選兩格以上（Shift 點選一段）才能合併' };
  if (beats.some((x, k) => k && x !== beats[k - 1] + 1)) return { error: '要合併的格子要連在一起' };
  if (beats.length > MAX_SPAN) return { error: `一次最多合併 ${MAX_SPAN} 格` };
  if (beats.some((i) => restAt(song, Math.floor(i / BEATS_PER_BAR)))) return { error: '無人聲的小節不能合併' };
  const out = song.beats.slice();
  const slots = heads.flatMap((i) => song.beats[i].slots);
  const head = song.beats[beats[0]];
  const { span: _, ...rest } = head;
  out[beats[0]] = { ...rest, slots, span: beats.length };
  for (const i of beats.slice(1)) out[i] = emptyBeat();
  return { song: { ...song, beats: out } };
}

// Split a merged beat back into its beats. Slots go back by where they start in time; when they
// divide evenly, each beat gets the same number.
export function splitBeat(song, i) {
  const k = spanOf(song, i);
  if (k < 2) return { error: '這格沒有合併' };
  const { span: _, ...head } = song.beats[i];
  const slots = head.slots;
  const parts = Array.from({ length: k }, () => []);
  slots.forEach((tok, j) => parts[Math.min(k - 1, Math.floor((j * k) / slots.length + 1e-9))].push(tok));
  const out = song.beats.slice();
  parts.forEach((p, n) => {
    out[i + n] = n === 0 ? { ...head, slots: p.length ? p : [null] } : { slots: p.length ? p : [null] };
  });
  return { song: { ...song, beats: out }, even: slots.length % k === 0 };
}

export function songEnd(song) {
  return beatStart(song, song.beats.length);
}

// Seconds on the beat track → { beat, slot }, or null outside the grid.
export function locate(song, t) {
  const x = (t - beatStart(song, 0)) / secPerBeat(song);
  if (x < 0) return null;
  const at = Math.floor(x);
  if (at >= song.beats.length) return null;
  const beat = headOf(song, at);
  const n = song.beats[beat].slots.length;
  const slot = Math.min(n - 1, Math.floor(((x - beat) / spanOf(song, beat)) * n));
  return { beat, slot };
}

// How many bars the beat track has (a last partial bar counts).
export function trackBars(song, seconds) {
  const span = seconds - song.offset;
  if (span <= 0) return 0;
  return Math.ceil(span / (secPerBeat(song) * BEATS_PER_BAR) - 1e-6);
}

// Track bar under a track time (can be past the end).
export function barAt(song, t) {
  return Math.floor((t - song.offset) / (secPerBeat(song) * BEATS_PER_BAR));
}

// Track beat (counted from track bar 1) nearest to a track time.
export function trackBeatAt(song, t) {
  return Math.round((t - song.offset) / secPerBeat(song));
}

// Make the grid cover track bars from..to (inclusive). Lyrics stay with the grid,
// so they move along when the start moves; filled bars are never dropped.
export function setRange(song, from, to) {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.max(from, to);
  return { ...withBars(song, b - a + 1), startBar: a };
}

export function withBars(song, bars) {
  const want = bars * BEATS_PER_BAR;
  const beats = song.beats.slice(0, Math.max(want, lastFilledBeat(song) + 1));
  while (beats.length < want) beats.push(emptyBeat());
  // keep whole bars
  while (beats.length % BEATS_PER_BAR) beats.push(emptyBeat());
  return { ...song, beats };
}

export function lastFilledBeat(song) {
  for (let i = song.beats.length - 1; i >= 0; i--) if (filledCount(song.beats[i])) return i;
  return -1;
}

// "1022 140 Fest.wav" → 140
export function bpmFromName(name) {
  const nums = String(name).replace(/\.[^.]+$/, '').match(/\d+(\.\d+)?/g) || [];
  for (const n of nums) {
    const v = Number(n);
    if (v >= 60 && v <= 200) return v;
  }
  return null;
}

// ---------- the whole track ----------

// Older saves could put "beat 1" many bars into the track. Whole bars of that belong
// to where the grid starts, so the shift itself stays under half a bar.
export function foldOffset(song) {
  const bar = secPerBeat(song) * BEATS_PER_BAR;
  const k = Math.round(song.offset / bar);
  if (!k) return song;
  return { ...song, offset: song.offset - k * bar, startBar: Math.max(0, (song.startBar || 0) + k) };
}

// Grid covers the whole track from bar 1; anything the grid used to start later keeps its place.
export function coverTrack(song, totalBars) {
  const lead = song.startBar || 0;
  const beats = [...Array.from({ length: lead * BEATS_PER_BAR }, () => emptyBeat()), ...song.beats];
  const rests = (song.rests || []).map(([a, b]) => [a + lead, b + lead]);
  const out = { ...song, beats, rests, startBar: 0 };
  return withBars(out, Math.max(totalBars, beats.length / BEATS_PER_BAR));
}

// ---------- parts without vocals (grid bars, inclusive) ----------

export function restAt(song, bar) {
  return (song.rests || []).find(([a, b]) => bar >= a && bar <= b) || null;
}

export function barHasWords(song, bar) {
  for (let k = 0; k < BEATS_PER_BAR; k++) {
    const beat = song.beats[bar * BEATS_PER_BAR + k];
    if (beat && filledCount(beat)) return true;
  }
  return false;
}

// Mark bars a..b as without vocals. Returns null when one of them has words.
export function addRest(song, a, b) {
  const bars = song.beats.length / BEATS_PER_BAR;
  const from = Math.max(0, Math.min(a, b));
  const to = Math.min(bars - 1, Math.max(a, b));
  if (to < from) return null;
  for (let bar = from; bar <= to; bar++) if (barHasWords(song, bar)) return null;
  const all = [...(song.rests || []), [from, to]].sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of all) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return { ...song, rests: merged };
}

export function removeRest(song, from) {
  return { ...song, rests: (song.rests || []).filter(([a]) => a !== from) };
}

// Bars split into runs of words and runs without vocals.
export function segments(song) {
  const bars = song.beats.length / BEATS_PER_BAR;
  const out = [];
  let bar = 0;
  while (bar < bars) {
    const r = restAt(song, bar);
    if (r) {
      out.push({ type: 'rest', from: bar, to: Math.min(r[1], bars - 1) });
      bar = r[1] + 1;
      continue;
    }
    let end = bar;
    while (end + 1 < bars && !restAt(song, end + 1)) end++;
    out.push({ type: 'words', from: bar, to: end });
    bar = end + 1;
  }
  return out;
}

// ---------- section labels (track beats) ----------

export const MARKER_PRESETS = ['前奏', '主歌', 'Pre-hook', '副歌', 'Hook', '間奏', 'Bridge', '尾奏'];

export function addMarker(song, beat, name) {
  const markers = (song.markers || []).filter((m) => Math.abs(m.beat - beat) > 1e-6);
  markers.push({ beat, name });
  markers.sort((x, y) => x.beat - y.beat);
  return { ...song, markers };
}

export function renameMarker(song, beat, name) {
  return { ...song, markers: (song.markers || []).map((m) => (m.beat === beat ? { ...m, name } : m)) };
}

export function removeMarker(song, beat) {
  return { ...song, markers: (song.markers || []).filter((m) => m.beat !== beat) };
}

// Labels whose beat falls in grid bars from..to (inclusive).
export function markersInBars(song, from, to) {
  const lead = (song.startBar || 0) * BEATS_PER_BAR;
  return (song.markers || []).filter((m) => {
    const bar = Math.floor((m.beat - lead) / BEATS_PER_BAR);
    return bar >= from && bar <= to;
  });
}

// ---------- the four-beat draft (one line = one bar) ----------

export function barToLine(song, bar) {
  let s = '';
  let prev = null;
  for (let b = bar * BEATS_PER_BAR; b < (bar + 1) * BEATS_PER_BAR && b < song.beats.length; b++) {
    for (const tok of song.beats[b].slots) {
      if (tok === null) { s += ' '; prev = null; continue; }
      if (prev && !prev.j && (isWordy(prev) || isWordy(tok))) s += ' ';
      s += tok.t;
      prev = tok;
    }
  }
  return s.replace(/\s+$/, '');
}

export function toFourBeatDraft(song) {
  const parts = [];
  for (const seg of segments(song)) {
    if (seg.type !== 'words') continue;
    const lines = [];
    for (let bar = seg.from; bar <= seg.to; bar++) lines.push(barToLine(song, bar));
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    while (lines.length && !lines[0].trim()) lines.shift();
    if (lines.length) parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

// ---------- pasting a four-beat draft ----------
//
// One line is one bar. Section headers ("Hook:", "V2:", "Verse1:") become labels;
// a line that is only "*2" repeats the section above it. Text in brackets is a note, not sung.
//
// Where each syllable sits inside the bar is not written down, so a bar is placed the way
// writers tend to write it: spaces split the line into phrases (Latin words stay together),
// a short last phrase (up to three syllables) is the pickup into the next bar and takes beat 4,
// leading spaces leave beat 1 empty, every phrase starts on its own beat, and a phrase that
// spans several beats leans to the front (6 syllables over 3 beats → 3, 2, 1).

const HEADER = /^(?:intro|outro|hook|verse|v\d|pre-?hook|post[ -]?chorus|chorus|bridge|前奏|主歌|副歌|間奏|尾奏|橋段)[\w\s*-]*[:：]?$|^[^\s].{0,24}[:：]$/i;

export function parseDraft(text) {
  const sections = [];
  let cur = null;
  for (const raw of String(text).replace(/\r/g, '').split('\n')) {
    const line = raw.replace(/[（(][^)）]*[)）]/g, '').replace(/\s+$/, '');
    if (!line.trim()) continue;
    const t = line.trim();
    const rep = t.match(/^\*\s*(\d+)$/);
    if (rep && cur) {
      const once = cur.bars.slice(cur.start ?? 0);
      for (let k = 1; k < Number(rep[1]); k++) cur.bars.push(...once);
      continue;
    }
    if (HEADER.test(t) && !/[\u3400-\u9fff].*\s.*[\u3400-\u9fff]/.test(t.replace(/[:：]$/, ''))) {
      cur = { name: t.replace(/[:：]$/, '').replace(/\*\s*\d+$/, '').trim(), bars: [] };
      sections.push(cur);
      continue;
    }
    if (!cur) { cur = { name: '', bars: [] }; sections.push(cur); }
    cur.bars.push(line);
  }
  return sections.filter((x) => x.bars.length);
}

export function barTokens(line) {
  const lead = (line.match(/^ +/) || [''])[0].length;
  const body = line.slice(lead).replace(/ {2,}/g, (sp) => ` ${'_'.repeat(sp.length - 1)} `);
  return tokenize('_'.repeat(lead) + ' ' + body);
}

// Phrases of a bar line: groups of syllables split by spaces; neighbouring Latin words stay together.
export function barPhrases(line) {
  const out = [];
  for (const word of line.trim().split(/\s+/).filter(Boolean)) {
    const toks = tokenize(word).filter(Boolean);
    if (!toks.length) continue;
    const latin = toks.every(isWordy);
    const last = out[out.length - 1];
    if (latin && last && last.latin) last.toks.push(...toks);
    else out.push({ toks, latin });
  }
  return out.map((p) => p.toks);
}

// n syllables over b beats, leaning to the front, at most three a beat until the last.
function spread(n, b) {
  const out = [];
  for (let i = 0; i < b; i++) {
    const left = b - i;
    const take = i === b - 1 ? n : n <= 0 ? 0 : Math.min(3, Math.max(1, n - (left - 1)));
    out.push(take);
    n -= take;
  }
  return out;
}

export function barBeats(line) {
  const phrases = barPhrases(line);
  const beats = Array.from({ length: BEATS_PER_BAR }, () => []);
  if (!phrases.length) return beats.map(() => ({ slots: [null] }));
  let first = /^ /.test(line) ? 1 : 0;
  let last = BEATS_PER_BAR - 1;
  if (phrases.length > 1 && phrases[phrases.length - 1].length <= 3) {
    beats[last] = phrases.pop();
    last--;
  }
  if (first > last) first = last;
  // merge phrases until they fit one beat each
  while (phrases.length > last - first + 1) {
    let k = 0;
    for (let i = 1; i < phrases.length - 1; i++) if (phrases[i].length + phrases[i + 1].length < phrases[k].length + phrases[k + 1].length) k = i;
    phrases.splice(k, 2, [...phrases[k], ...phrases[k + 1]]);
  }
  // one beat each, spare beats to the most crowded phrase (later one on a tie)
  const span = phrases.map(() => 1);
  for (let spare = last - first + 1 - phrases.length; spare > 0; spare--) {
    let k = 0;
    for (let i = 1; i < phrases.length; i++) if (phrases[i].length / span[i] >= phrases[k].length / span[k]) k = i;
    span[k]++;
  }
  let at = first;
  phrases.forEach((toks, i) => {
    let used = 0;
    for (const n of spread(toks.length, span[i])) {
      beats[at] = toks.slice(used, used + n);
      used += n;
      at++;
    }
  });
  return beats.map((slots) => ({ slots: slots.length ? slots : [null] }));
}

// Fill the grid from grid bar `startBar`; labels go on each section's first bar.
export function importDraft(song, text, startBar) {
  const sections = parseDraft(text);
  const total = sections.reduce((n, x) => n + x.bars.length, 0);
  let out = withBars(song, Math.max(song.beats.length / BEATS_PER_BAR, startBar + total));
  out = { ...out, beats: out.beats.slice() };
  let bar = startBar;
  const lead = (out.startBar || 0) * BEATS_PER_BAR;
  for (const sec of sections) {
    if (sec.name) out = addMarker(out, lead + bar * BEATS_PER_BAR, sec.name);
    for (const line of sec.bars) {
      barBeats(line).forEach((beat, k) => { out.beats[bar * BEATS_PER_BAR + k] = beat; });
      bar++;
    }
  }
  return { song: out, from: startBar, to: bar - 1, bars: total };
}

// ---------- making room ----------

// Last grid beat of the stretch that `i` is in: up to the next section label or the next
// part without vocals, whichever comes first.
export function sectionEnd(song, i) {
  const lead = (song.startBar || 0) * BEATS_PER_BAR;
  let end = song.beats.length - 1;
  for (const m of song.markers || []) {
    const b = Math.ceil(m.beat - lead - 1e-6);
    if (b > i && b - 1 < end) end = b - 1;
  }
  for (const [a] of song.rests || []) {
    const b = a * BEATS_PER_BAR;
    if (b > i && b - 1 < end) end = b - 1;
  }
  return end;
}

// Put `n` empty beats in front of grid beat `at`.
//   'section': what follows moves back up to the end of its section, eating empty beats
//              there; null when the end of the section has fewer than n empty beats.
//   'song':    this section grows by whole bars (n rounded up to a bar, the extra left
//              empty at its end), so every later section, label and part without vocals
//              moves back by whole bars and stays on the bar lines.
export function insertBeats(song, at, n, mode = 'section') {
  if (!(n > 0) || at < 0 || at > song.beats.length) return null;
  const blank = (k) => Array.from({ length: k }, () => emptyBeat());
  const end = sectionEnd(song, Math.max(0, at - 1));
  if (mode === 'section') {
    if (end - at + 1 < n) return null;
    for (let k = end - n + 1; k <= end; k++) if (filledCount(song.beats[k])) return null;
    const beats = [...song.beats.slice(0, at), ...blank(n), ...song.beats.slice(at, end - n + 1), ...song.beats.slice(end + 1)];
    return { ...song, beats };
  }
  const grow = Math.ceil(n / BEATS_PER_BAR) * BEATS_PER_BAR;
  const lead = (song.startBar || 0) * BEATS_PER_BAR;
  const beats = [...song.beats.slice(0, at), ...blank(n), ...song.beats.slice(at, end + 1), ...blank(grow - n), ...song.beats.slice(end + 1)];
  let extra = grow;
  while (extra > 0 && !filledCount(beats[beats.length - 1])) { beats.pop(); extra--; }
  while (beats.length % BEATS_PER_BAR) beats.push(emptyBeat());
  const markers = (song.markers || []).map((m) => (m.beat - lead >= at ? { ...m, beat: m.beat + grow } : m));
  const bars = grow / BEATS_PER_BAR;
  const rests = (song.rests || []).map(([a, b]) => (a * BEATS_PER_BAR > end ? [a + bars, b + bars] : [a, b]))
    .filter(([a]) => a < beats.length / BEATS_PER_BAR)
    .map(([a, b]) => [a, Math.min(b, beats.length / BEATS_PER_BAR - 1)]);
  return { ...song, beats, markers, rests };
}

// Take beats out (grid indices, one section) and pull what follows forward, the opposite of
// insertBeats.
//   'section': the rest of the section moves up; empty beats fill its end, the next section
//              stays where it is.
//   'song':    the section shrinks by the whole bars that came out (the part of a bar left over
//              becomes empty beats at its end), so every later section, label and part without
//              vocals moves up by whole bars and stays on the bar lines.
// Returns { song } or { error }.
export function removeBeats(song, list, mode = 'section') {
  const gone = [...new Set(list)].filter((i) => i >= 0 && i < song.beats.length).sort((a, b) => a - b);
  if (!gone.length) return { error: '先選要刪的格子' };
  const first = gone[0];
  const end = sectionEnd(song, first);
  if (gone[gone.length - 1] > end) return { error: '選的格子跨了段落，一次刪一段裡的' };
  const n = gone.length;
  const out = new Set(gone);
  const kept = [];
  for (let i = first; i <= end; i++) if (!out.has(i)) kept.push(song.beats[i]);
  const blank = (k) => Array.from({ length: k }, () => emptyBeat());
  const shrink = mode === 'song' ? Math.floor(n / BEATS_PER_BAR) * BEATS_PER_BAR : 0;
  const beats = [...song.beats.slice(0, first), ...kept, ...blank(n - shrink), ...song.beats.slice(end + 1)];
  if (!shrink) return { song: { ...song, beats } };
  while (beats.length % BEATS_PER_BAR) beats.push(emptyBeat());
  const lead = (song.startBar || 0) * BEATS_PER_BAR;
  const markers = (song.markers || []).map((m) => (m.beat - lead > end ? { ...m, beat: m.beat - shrink } : m));
  const bars = shrink / BEATS_PER_BAR;
  const rests = (song.rests || []).map(([a, b]) => (a * BEATS_PER_BAR > end ? [a - bars, b - bars] : [a, b]));
  // the song keeps its length (the grid spans the whole beat): empty bars come in at the end
  beats.push(...blank(shrink));
  return { song: { ...song, beats, markers, rests } };
}

// One syllable steps into the neighbouring beat: dir -1 sends beat i's first syllable to the
// end of beat i-1, dir +1 sends its last syllable to the front of beat i+1. Both beats change
// their number of slots to fit; a beat left with no syllable becomes one empty slot.
export function stepSyllable(song, i, dir) {
  const j = i + dir;
  if (j < 0 || j >= song.beats.length || !song.beats[i]) return null;
  const from = song.beats[i].slots.slice();
  const k = dir < 0 ? from.findIndex(Boolean) : from.length - 1 - [...from].reverse().findIndex(Boolean);
  if (k < 0 || !from[k]) return null;
  const tok = from[k];
  from.splice(k, 1);
  const to = song.beats[j].slots.filter((x, n, all) => all.some(Boolean));   // an empty beat takes just the syllable
  if (dir < 0) to.push(tok); else to.unshift(tok);
  const beats = song.beats.slice();
  beats[i] = { ...song.beats[i], slots: from.some(Boolean) ? from : [null] };
  beats[j] = { ...song.beats[j], slots: to };
  return { ...song, beats };
}

// Slide every syllable in beats from..to (grid indices, inclusive) one slot later (dir 1) or
// earlier (-1) along the slots, keeping how many slots each beat has: a word at the end of a
// beat moves to the start of the next one. Returns null when a syllable would fall off the
// range or into a part without vocals.
export function shiftSlots(song, from, to, dir) {
  const where = [];
  for (let i = from; i <= to; i++) song.beats[i].slots.forEach((_, k) => where.push([i, k]));
  const toks = where.map(([i, k]) => song.beats[i].slots[k]);
  if (dir > 0 ? toks[toks.length - 1] : toks[0]) return null;
  const moved = dir > 0 ? [null, ...toks.slice(0, -1)] : [...toks.slice(1), null];
  const beats = song.beats.slice();
  for (let i = from; i <= to; i++) beats[i] = { ...beats[i], slots: beats[i].slots.slice() };
  for (const [n, [i, k]] of where.entries()) {
    if (moved[n] && restAt(song, Math.floor(i / BEATS_PER_BAR))) return null;
    beats[i].slots[k] = moved[n];
  }
  return { ...song, beats };
}

// The magic number: put the syllables of beats `list` (grid indices, in order) back so beat k
// holds counts[k] of them, packed, nothing else changed. Two checks make it exact: one digit
// per beat, and the digits add up to the syllables. Returns { song } or { error }.
export function regroupBeats(song, list, counts) {
  const beats = [...list].sort((a, b) => a - b);
  const toks = beats.flatMap((i) => song.beats[i].slots.filter(Boolean));
  const sum = counts.reduce((a, b) => a + b, 0);
  if (counts.length !== beats.length) return { error: `選了 ${beats.length} 格，數字是 ${counts.length} 位` };
  if (sum !== toks.length) return { error: `這幾格有 ${toks.length} 個字，數字加起來是 ${sum}` };
  if (counts.some((n) => !Number.isInteger(n) || n < 0 || n > SLOT_CHOICES[SLOT_CHOICES.length - 1])) {
    return { error: `每一位要在 0 到 ${SLOT_CHOICES[SLOT_CHOICES.length - 1]} 之間` };
  }
  const out = song.beats.slice();
  let at = 0;
  beats.forEach((i, k) => {
    out[i] = { ...out[i], slots: counts[k] ? toks.slice(at, at + counts[k]) : [null] };
    at += counts[k];
  });
  return { song: { ...song, beats: out } };
}

// Move a section label to another track beat.
export function moveMarker(song, from, to) {
  const m = (song.markers || []).find((x) => x.beat === from);
  if (!m || from === to) return song;
  return addMarker(removeMarker(song, from), to, m.name);
}

// ---------- talking to the writing agent ----------

// The grid as text: one line per bar, beats split by " | ", "_" for an empty slot.
export function gridText(song) {
  const lead = (song.startBar || 0) * BEATS_PER_BAR;
  const lines = [];
  for (const seg of segments(song)) {
    if (seg.type === 'rest') { lines.push(`第 ${seg.from + 1}–${seg.to + 1} 小節：無人聲`); continue; }
    for (let bar = seg.from; bar <= seg.to; bar++) {
      for (const m of song.markers || []) {
        if (Math.floor((m.beat - lead) / BEATS_PER_BAR) === bar) {
          lines.push(`[段落「${m.name}」從第 ${bar + 1} 小節第 ${Math.floor(m.beat - lead - bar * BEATS_PER_BAR) + 1} 拍開始]`);
        }
      }
      const beats = [];
      for (let k = 0; k < BEATS_PER_BAR; k++) {
        const beat = song.beats[bar * BEATS_PER_BAR + k];
        beats.push(beat && beat.slots.some(Boolean) ? beatToText(beat).replace(/ /g, ' ') : '_');
      }
      lines.push(`${bar + 1}: ${beats.join(' | ')}`);
    }
  }
  return lines.join('\n');
}

// The bars holding the picked beats (grid indices), as gridText writes them, the picked beats
// in 【】. Empty when nothing is picked.
export function selectionText(song, picked) {
  const list = [...picked].filter((i) => song.beats[i]).sort((x, y) => x - y);
  if (!list.length) return '';
  const lead = song.startBar || 0;
  const bars = [...new Set(list.map((i) => Math.floor(i / BEATS_PER_BAR)))];
  const lines = bars.map((bar) => {
    const beats = [];
    for (let k = 0; k < BEATS_PER_BAR; k++) {
      const i = bar * BEATS_PER_BAR + k;
      const beat = song.beats[i];
      const text = beat && beat.slots.some(Boolean) ? beatToText(beat) : '_';
      beats.push(picked.has(i) ? `【${text}】` : text);
    }
    return `${lead + bar + 1}: ${beats.join(' | ')}`;
  });
  return lines.join('\n');
}

// Apply the agent's answer: rewritten bars, new labels, new parts without vocals (all 1-based).
export function applyAgent(song, result) {
  let out = { ...song, beats: song.beats.slice() };
  const bars = Array.isArray(result?.bars) ? result.bars : [];
  const top = Math.max(0, ...bars.map((b) => Number(b.bar) || 0));
  if (top > out.beats.length / BEATS_PER_BAR) out = withBars(out, top);
  let changed = 0;
  for (const b of bars) {
    const bar = Number(b.bar) - 1;
    if (!Number.isInteger(bar) || bar < 0 || !Array.isArray(b.beats)) continue;
    b.beats.slice(0, BEATS_PER_BAR).forEach((text, k) => {
      const t = String(text ?? '').trim();
      out.beats[bar * BEATS_PER_BAR + k] = t === '_' || !t ? emptyBeat() : beatFromText(t, 1);
    });
    changed++;
  }
  const lead = (out.startBar || 0) * BEATS_PER_BAR;
  for (const m of Array.isArray(result?.markers) ? result.markers : []) {
    const bar = Number(m.bar) - 1;
    const beat = Math.min(Math.max(Number(m.beat) || 1, 1), BEATS_PER_BAR) - 1;
    if (Number.isInteger(bar) && bar >= 0 && m.name) out = addMarker(out, lead + bar * BEATS_PER_BAR + beat, String(m.name).slice(0, 40));
  }
  for (const r of Array.isArray(result?.rests) ? result.rests : []) {
    const next = addRest(out, Number(r.from) - 1, Number(r.to) - 1);
    if (next) out = next;
  }
  return { song: out, bars: changed };
}

// ---------- singers and merging ----------

// Put beats (grid indices) in singer `by`'s voice, or nobody's (null). Other voices stay.
export function setSinger(song, list, by) {
  const beats = song.beats.slice();
  for (const i of list) {
    const { by: _, ...rest } = beats[i];
    beats[i] = by === null ? rest : { ...rest, by };
  }
  return { ...song, beats };
}

const sameSlots = (a, b) => JSON.stringify(a.slots.map((t) => t && t.t)) === JSON.stringify(b.slots.map((t) => t && t.t));

// Merge another writer's file of the same track into this song. Beats line up by track position;
// a beat only one of them has words in is taken as it is, the same words count once (unless two
// different singers sing them), and where both have different words the other one becomes a
// second voice in that beat (`over`).
// Singers are matched by name; the other file's rhyme groups come after this one's.
// Returns null when the tempo differs (the beats would not line up).
export function mergeSongs(song, other) {
  if (Math.abs(song.bpm - other.bpm) > 0.01) return null;
  const singers = song.singers.map((x) => ({ ...x }));
  const whoMap = other.singers.map((x) => {
    const k = singers.findIndex((y) => y.name === x.name);
    if (k >= 0) return k;
    singers.push({ ...x });
    return singers.length - 1;
  });
  let groups = 0;
  for (const beat of song.beats) for (const tok of beat.slots) for (const g of tok?.r || []) groups = Math.max(groups, g + 1);
  groups = Math.max(groups, (song.rhymeColors || []).length);
  const moveTok = (tok) => (tok?.r?.length ? { ...tok, r: tok.r.map((g) => g + groups) } : tok);
  const voice = (x) => ({ slots: x.slots.map(moveTok), ...(Number.isInteger(x.by) ? { by: whoMap[x.by] } : {}) });

  const lead = song.startBar * BEATS_PER_BAR;
  const otherLead = other.startBar * BEATS_PER_BAR;
  const lastOther = lastFilledBeat(other) + otherLead;   // track beat
  let out = { ...song, singers };
  if (lastOther - lead + 1 > out.beats.length) out = withBars(out, Math.ceil((lastOther - lead + 1) / BEATS_PER_BAR));
  const beats = out.beats.slice();
  const stats = { taken: 0, same: 0, layered: 0, outside: 0 };
  other.beats.forEach((b, k) => {
    if (!b.slots.some(Boolean)) return;
    const i = k + otherLead - lead;
    if (i < 0) { stats.outside++; return; }
    const mine = beats[i];
    const theirs = voice(b);
    const extra = (b.over || []).map(voice);
    if (!mine.slots.some(Boolean)) {
      beats[i] = { ...theirs, ...(extra.length ? { over: extra } : {}) };
      stats.taken++;
    } else if (sameSlots(mine, theirs) && (mine.by ?? theirs.by ?? null) === (theirs.by ?? mine.by ?? null)) {
      // the same words, and no two different singers: one beat (taking the singer one side named)
      if (!Number.isInteger(mine.by) && Number.isInteger(theirs.by)) beats[i] = { ...mine, by: theirs.by };
      stats.same++;
    } else {
      beats[i] = { ...mine, over: [...(mine.over || []), theirs, ...extra] };
      stats.layered++;
    }
  });
  out.beats = beats;
  // bars the other file sings in are no longer without vocals
  out.rests = (out.rests || []).flatMap(([a, b]) => {
    const parts = [];
    let from = a;
    for (let bar = a; bar <= b; bar++) {
      if (barHasWords(out, bar)) { if (bar > from) parts.push([from, bar - 1]); from = bar + 1; }
    }
    if (from <= b) parts.push([from, b]);
    return parts;
  });
  const colors = (song.rhymeColors || []).slice();
  while (colors.length < groups) colors.push(null);
  out.rhymeColors = [...colors, ...(other.rhymeColors || [])];
  while (out.rhymeColors.length && !out.rhymeColors[out.rhymeColors.length - 1]) out.rhymeColors.pop();
  const markers = song.markers.slice();
  for (const m of other.markers || []) if (!markers.some((x) => Math.abs(x.beat - m.beat) < 1e-6)) markers.push({ ...m });
  out.markers = markers.sort((x, y) => x.beat - y.beat);
  return { song: out, stats };
}

// ---------- load / validate ----------

export function normalizeSong(obj) {
  const base = newSong();
  if (!obj || typeof obj !== 'object') return base;
  const bpm = Number(obj.bpm);
  const song = {
    version: 1,
    title: typeof obj.title === 'string' ? obj.title : '',
    beat: typeof obj.beat === 'string' ? obj.beat.slice(0, 200) : '',
    bpm: bpm >= 20 && bpm <= 400 ? bpm : base.bpm,
    offset: Number.isFinite(Number(obj.offset)) ? Number(obj.offset) : 0,
    startBar: Number.isInteger(obj.startBar) && obj.startBar >= 0 ? obj.startBar : 0,
    cue: Number.isFinite(obj.cue) && obj.cue >= 0 ? obj.cue : null,
    markers: Array.isArray(obj.markers)
      ? obj.markers.filter((m) => m && Number.isFinite(m.beat) && m.beat >= 0 && typeof m.name === 'string')
        .map((m) => ({ beat: m.beat, name: m.name.slice(0, 40) })).sort((x, y) => x.beat - y.beat)
      : [],
    rests: Array.isArray(obj.rests)
      ? obj.rests.filter((r) => Array.isArray(r) && Number.isInteger(r[0]) && Number.isInteger(r[1]) && r[0] >= 0 && r[1] >= r[0])
      : [],
    status: STATUSES.some((x) => x.key === foldStatus(obj.status)) ? foldStatus(obj.status) : '',
    owner: typeof obj.owner === 'string' ? obj.owner.slice(0, 80) : '',
    others: Array.isArray(obj.others) ? [...new Set(obj.others.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, 80)))].slice(0, 20) : [],
    credits: obj.credits ?? null,
    singers: Array.isArray(obj.singers)
      ? obj.singers.slice(0, 50).map((x, n) => ({
        name: typeof x?.name === 'string' && x.name.trim() ? x.name.trim().slice(0, 30) : `演唱者 ${n + 1}`,
        ...(typeof x?.color === 'string' && /^#[0-9a-f]{6}$/i.test(x.color) ? { color: x.color.toLowerCase() } : {}),
        ...(typeof x?.person === 'string' && x.person ? { person: x.person.slice(0, 80) } : {}),
      }))
      : [],
    rhymeColors: Array.isArray(obj.rhymeColors)
      ? obj.rhymeColors.slice(0, MAX_RHYMES).map((c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : null))
      : [],
    beatsPerRow: ROW_CHOICES.includes(obj.beatsPerRow) ? obj.beatsPerRow : base.beatsPerRow,
    beats: Array.isArray(obj.beats) ? obj.beats.map(cleanBeat) : base.beats,
  };
  if (!song.beats.length) song.beats = base.beats;
  while (song.beats.length % BEATS_PER_BAR) song.beats.push(emptyBeat());
  const who = (by) => Number.isInteger(by) && by >= 0 && by < song.singers.length;
  song.beats = song.beats.map((beat) => {
    const out = { slots: beat.slots };
    if (beat.span) out.span = beat.span;
    if (who(beat.by)) out.by = beat.by;
    // a layer someone added stays even while it is still empty
    const over = (beat.over || []).map((x) => (who(x.by) ? x : { slots: x.slots }));
    if (over.length) out.over = over;
    return out;
  });
  return foldOffset(song);
}

function cleanBeat(b) {
  const out = cleanSlots(b);
  if (Number.isInteger(b?.span) && b.span > 1 && b.span <= MAX_SPAN) out.span = b.span;
  if (Number.isInteger(b?.by)) out.by = b.by;
  if (Array.isArray(b?.over)) out.over = b.over.map((x) => ({ ...cleanSlots(x), ...(Number.isInteger(x?.by) ? { by: x.by } : {}) }));
  return out;
}

function cleanSlots(b) {
  const slots = Array.isArray(b?.slots) ? b.slots : [];
  const clean = slots.map((s) => {
    if (!s || typeof s.t !== 'string' || !s.t) return null;
    const tok = { t: s.t, j: !!s.j };
    const rs = (Array.isArray(s.r) ? s.r : [s.r]).filter((g) => Number.isInteger(g) && g >= 0 && g < MAX_RHYMES);
    if (rs.length) tok.r = [...new Set(rs)];     // older saves held one group as a number
    if (s.e === 0 || s.e === 1 || s.e === 2) tok.e = s.e;
    return tok;
  });
  return { slots: clean.length ? clean : [null] };
}
