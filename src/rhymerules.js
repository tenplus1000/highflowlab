// Rhyme rules: what the playing page counts and how it names it. The presets are the 26 kinds rap
// shows count (how many syllables, where in the line, how a rhyme links to the last one, how the
// line ends fall, triplets); the writer can switch any of them off, rename it, change from which
// count it shows, and add rules of their own.
//
// A rhyme rule: { id, label, on, from, min, max, pos, link, apart, within }
//   label   what shows, 「{押}」 standing for the length (雙押); a rhyme shows ×count after it
//   from    shown from this count on (the group's count: the rule only names it)
//   min/max how many syllables a rhyme has (0 = no limit)
//   pos     where it is in its line: any | start | middle | end | inline | ends
//   link    how it links to the group's rhyme before: any | chain | skip | apart | cross | samebeat
//   apart   for link 'apart': how many lines lie between
//   within  for link chain / skip: at most this many lines back
// A line rule (kind 'lines') names how line ends fall: AAAA, AABB, ABAB, ABBA. A rhythm rule (kind
// 'triplet') counts beats sung as triplets in a row. Lines are the song's (songLines): a bar each
// unless the writer cut or joined them.
// The first rule that matches names a rhyme; one no rule matches still counts, unseen.
import { rhymeMembers, rhymeKind, spanOf, headOf, songLines, BEATS_PER_BAR } from './model.js';

export const POSITIONS = { any: '不限', start: '句首', middle: '句中', end: '句尾', inline: '句內', ends: '首尾' };
export const LINKS = { any: '不限', chain: '連韻', skip: '跳押', apart: '隔句', cross: '跨句接押', samebeat: '同拍位' };

const rhyme = (id, label, more = {}) => ({ id, kind: 'rhyme', label, on: true, from: 1, min: 0, max: 0, pos: 'any', link: 'any', apart: 1, within: 1, ...more });

// In the order they are tried: the most particular first, plain lengths last.
export const PRESETS = [
  rhyme('R17', '隔句{押}', { link: 'apart', apart: 1 }),
  rhyme('R18', '隔 2 句{押}', { link: 'apart', apart: 2 }),
  rhyme('R14', '首尾{押}', { pos: 'ends' }),
  rhyme('R19', '跨句接押', { link: 'cross' }),
  rhyme('R10', '句首{押}', { pos: 'start' }),
  rhyme('R16', '跳押{押}', { link: 'skip' }),
  rhyme('R13', '句內{押}', { pos: 'inline' }),
  rhyme('R20', '同拍位{押}', { link: 'samebeat' }),
  rhyme('R15', '連韻{押}', { link: 'chain' }),
  rhyme('R11', '句中{押}', { pos: 'middle' }),
  rhyme('R12', '{押}', { pos: 'end' }),
  rhyme('R01', '單押', { min: 1, max: 1 }),
  rhyme('R02', '雙押', { min: 2, max: 2 }),
  rhyme('R03', '三押', { min: 3, max: 3 }),
  rhyme('R04', '四押', { min: 4, max: 4 }),
  rhyme('R05', '五押', { min: 5, max: 5 }),
  rhyme('R06', '六押', { min: 6, max: 6 }),
  rhyme('R07', '七押', { min: 7, max: 7 }),
  rhyme('R08', '八押', { min: 8, max: 8 }),
  rhyme('R09', '{押}', { min: 9 }),
  { id: 'R21', kind: 'lines', label: '一韻到底', on: true, from: 4, shape: 'AAAA' },
  { id: 'R22', kind: 'lines', label: '成對押', on: true, from: 1, shape: 'AABB' },
  { id: 'R23', kind: 'lines', label: '交叉押', on: true, from: 1, shape: 'ABAB' },
  { id: 'R24', kind: 'lines', label: '包圍押', on: true, from: 1, shape: 'ABBA' },
  { id: 'R25', kind: 'triplet', label: '三連音', on: false, from: 1 },
  { id: 'R26', kind: 'triplet', label: '三連音', on: true, from: 2 },
];

// What each preset is, for the editor.
export const PRESET_NOTES = {
  R01: '每次押 1 個音節', R02: '每次押 2 個音節', R03: '每次押 3 個音節', R04: '每次押 4 個音節',
  R05: '每次押 5 個音節', R06: '每次押 6 個音節', R07: '每次押 7 個音節', R08: '每次押 8 個音節',
  R09: '9 個音節以上，顯示實際幾押',
  R10: '從這句第一個字開始', R11: '在句子中間，頭尾都不碰', R12: '收在這句最後一個字',
  R13: '同一句裡同一組又押到', R14: '同一句的頭和尾是同一組',
  R15: '上一句（或同一句）押過，中間沒有別組', R16: '上一句（或同一句）押過，中間有別組落韻',
  R17: '中間隔一整句沒押這組', R18: '中間隔兩句沒押這組',
  R19: '一段押韻從句尾跨進下一句開頭', R20: '跟上一小節落在同一拍的同一個位置',
  R21: '連續幾句句尾都同一組（顯示句數）', R22: '四句句尾 AABB', R23: '四句句尾 ABAB', R24: '四句句尾 ABBA',
  R25: '一拍平均唱三個字（單拍也算）', R26: '連續兩拍以上的三連音',
};

const KINDS = ['rhyme', 'lines', 'triplet'];
const SHAPES = ['AAAA', 'AABB', 'ABAB', 'ABBA'];
const clampInt = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : dflt);

// Saved rules → the rules to use: the presets with the writer's changes, then their own rules, in
// the writer's order when one was saved. Saved: { order?: [id], presets?: {id: {on, label, from}},
// custom?: [rule] }.
export function useRules(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const changes = s.presets && typeof s.presets === 'object' ? s.presets : {};
  const presets = PRESETS.map((p) => {
    const c = changes[p.id] || {};
    return {
      ...p,
      on: typeof c.on === 'boolean' ? c.on : p.on,
      label: typeof c.label === 'string' && c.label.trim() ? c.label.trim().slice(0, 24) : p.label,
      from: clampInt(c.from, 1, 99, p.from),
      preset: true,
    };
  });
  const custom = (Array.isArray(s.custom) ? s.custom : []).slice(0, 60).map(cleanRule).filter(Boolean);
  const all = [...presets, ...custom];
  const order = Array.isArray(s.order) ? s.order.filter((id) => all.some((r) => r.id === id)) : [];
  const rank = new Map(order.map((id, i) => [id, i]));
  // a rule not in the saved order keeps its own place: customs first, then presets as listed
  const base = [...custom, ...presets];
  return base
    .map((r, i) => ({ r, at: rank.has(r.id) ? rank.get(r.id) : order.length + i }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.r);
}

export function cleanRule(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !/^U[0-9a-z]{1,16}$/.test(r.id)) return null;
  const kind = KINDS.includes(r.kind) ? r.kind : 'rhyme';
  const label = String(r.label || '').trim().slice(0, 24) || '{押}';
  const base = { id: r.id, kind, label, on: r.on !== false, from: clampInt(r.from, 1, 99, 1) };
  if (kind === 'lines') return { ...base, shape: SHAPES.includes(r.shape) ? r.shape : 'ABAB' };
  if (kind === 'triplet') return base;
  return {
    ...base,
    min: clampInt(r.min, 0, 32, 0),
    max: clampInt(r.max, 0, 32, 0),
    pos: r.pos in POSITIONS ? r.pos : 'any',
    link: r.link in LINKS ? r.link : 'any',
    apart: clampInt(r.apart, 1, 8, 1),
    within: clampInt(r.within, 0, 8, 1),
  };
}

// What the rules keep for saving: only what differs from the presets, plus the writer's rules.
export function savedRules(rules) {
  const presets = {};
  for (const r of rules) {
    if (!r.preset) continue;
    const p = PRESETS.find((x) => x.id === r.id);
    const c = {};
    if (r.on !== p.on) c.on = r.on;
    if (r.label !== p.label) c.label = r.label;
    if (r.from !== p.from) c.from = r.from;
    if (Object.keys(c).length) presets[r.id] = c;
  }
  return {
    order: rules.map((r) => r.id),
    presets,
    custom: rules.filter((r) => !r.preset).map(({ preset: _, ...r }) => r),
  };
}

const barOf = (beat) => Math.floor(beat / BEATS_PER_BAR);
const after = (a, b) => a.beat > b.beat || (a.beat === b.beat && a.slot > b.slot);
const same = (a, b) => a && b && a.beat === b.beat && a.slot === b.slot;

// Everything about each marked rhyme that a rule can ask about.
export function rhymeFacts(song) {
  const groups = rhymeMembers(song);
  const lines = songLines(song);
  const lineAt = (p) => lines.of.get(`${p.beat}:${p.slot}`);
  const all = [];
  groups.forEach((members, group) => members.forEach((m, k) => all.push({ ...m, group, k, count: k + 1, total: members.length, line: lineAt(m) })));
  all.sort((a, b) => a.beat - b.beat || a.slot - b.slot || a.group - b.group);
  const at = (p) => p.slot / (song.beats[p.beat]?.slots.length || 1);
  return all.map((m, i) => {
    const members = all.filter((o) => o.group === m.group);
    const before = m.k ? members[m.k - 1] : null;
    const line = m.line;
    const gap = before ? line - before.line : null;
    const startsLine = same(lines.first.get(line), m);
    const endsLine = same(lines.last.get(line), m.end);
    return {
      ...m,
      gap,
      startsLine,
      endsLine,
      inline: members.slice(0, m.k).some((o) => o.line === line),
      ends: endsLine && members.some((o) => o !== m && o.line === line && same(lines.first.get(line), o)),
      between: before ? all.slice(0, i).some((o) => o.group !== m.group && after(o, before)) : false,
      noneBetweenLines: before ? !members.some((o) => o.line > before.line && o.line < line) : false,
      cross: lineAt(m.end) > line,   // runs over the line's end into the next one (side by side, one rhyme)
      samebeat: before !== null && barOf(m.beat) - barOf(before.beat) === 1
        && before.beat % BEATS_PER_BAR === m.beat % BEATS_PER_BAR && at(before) === at(m),
    };
  });
}

export function matches(rule, f) {
  if (!rule.on || rule.kind !== 'rhyme' || f.count < rule.from) return false;
  if (rule.min && f.n < rule.min) return false;
  if (rule.max && f.n > rule.max) return false;
  switch (rule.pos) {
    case 'start': if (!f.startsLine) return false; break;
    case 'middle': if (f.startsLine || f.endsLine) return false; break;
    case 'end': if (!f.endsLine) return false; break;
    case 'inline': if (!f.inline) return false; break;
    case 'ends': if (!f.ends) return false; break;
    default: break;
  }
  const near = f.gap !== null && f.gap <= rule.within;
  switch (rule.link) {
    case 'chain': return near && !f.between;
    case 'skip': return near && f.between;
    case 'apart': return f.gap === rule.apart + 1 && f.noneBetweenLines;
    case 'cross': return f.cross;
    case 'samebeat': return f.samebeat;
    default: return true;
  }
}

export function labelOf(rule, n) {
  return rule.label.replace(/\{押\}/g, rhymeKind(n));
}

// What the playing page pops up, in the order it is sung. A rhyme counts on its group (×count, its
// place among the group's rhymes) and shows once its first syllable has been sung: the cue's place
// is the slot right after that syllable. Cue: { beat, slot, end, key, label, count, tail, rule,
// last } — key tells the rows apart (a group's number, 'lines', 'triplet'); tail replaces ×count
// when set (一韻到底 · 5 句); end is where the counted part's last syllable is; last when no cue on
// the same key comes within FADE_BEATS after end, so its row fades once end is sung (a group that
// comes back later pops up again and goes on counting).
// A row stays up while its next cue comes within two bars; a longer gap and it fades.
export const FADE_BEATS = 2 * BEATS_PER_BAR;

export function rhymeCues(song, rules = useRules(null)) {
  const cues = [];
  const facts = rhymeFacts(song);
  for (const f of facts) {
    const rule = rules.find((r) => matches(r, f));
    if (rule) cues.push({ beat: f.beat, slot: f.slot + 1, end: f.end, key: f.group, label: labelOf(rule, f.n), count: f.count, rule: rule.id });
  }
  lineCues(song, facts, rules, cues);
  tripletCues(song, rules, cues);
  cues.sort((a, b) => a.beat - b.beat || a.slot - b.slot);
  const next = new Map();      // key → the beat of the next cue on it
  for (let i = cues.length - 1; i >= 0; i--) {
    const after = next.get(cues[i].key);
    cues[i].last = after === undefined || after - cues[i].end.beat > FADE_BEATS;
    next.set(cues[i].key, cues[i].beat);
  }
  return cues;
}

// How line ends fall: the group of the rhyme that closes each line, then every four lines in a row.
function lineCues(song, facts, rules, cues) {
  const shapes = rules.filter((r) => r.on && r.kind === 'lines');
  if (!shapes.length) return;
  const closing = new Map();     // line → the rhyme ending it
  for (const f of facts) if (f.endsLine && !closing.has(f.line)) closing.set(f.line, f);
  const lines = [...closing.keys()].sort((a, b) => a - b);
  const counts = new Map();
  let runFrom = null;
  for (const line of lines) {
    const here = closing.get(line);
    // one rhyme for all: how many lines in a row end on the same group
    const prev = closing.get(line - 1);
    runFrom = prev && prev.group === here.group ? runFrom : line;
    const run = line - runFrom + 1;
    const four = [3, 2, 1, 0].map((d) => closing.get(line - d));
    for (const rule of shapes) {
      let tail = null;
      if (rule.shape === 'AAAA') { if (run >= rule.from) tail = `· ${run} 句`; }
      else if (four.every(Boolean)) {
        const [a, b, c, d] = four.map((x) => x.group);
        const fits = { AABB: a === b && c === d && a !== c, ABAB: a === c && b === d && a !== b, ABBA: a === d && b === c && a !== b }[rule.shape];
        if (fits) {
          const n = (counts.get(rule.id) || 0) + 1;
          counts.set(rule.id, n);
          if (n >= rule.from) tail = `· ${rule.shape}`;
        }
      }
      if (tail) {
        cues.push({ beat: here.beat, slot: here.slot + 1, end: here.end, key: 'lines', label: rule.label, count: run, tail, rule: rule.id });
        break;
      }
    }
  }
}

// Beats sung as triplets: three syllables evenly across one beat (3 slots, or 6 with every other
// one sung), counted while they come in a row.
function tripletCues(song, rules, cues) {
  const shown = rules.filter((r) => r.on && r.kind === 'triplet');
  if (!shown.length) return;
  let run = 0;
  for (let i = 0; i < song.beats.length; i++) {
    const n = song.beats[i].slots.length;
    const sung = song.beats[i].slots.map(Boolean);
    const triplet = spanOf(song, i) === 1 && headOf(song, i) === i
      && ((n === 3 && sung.every(Boolean)) || (n === 6 && sung.every((x, k) => x === (k % 2 === 0))));
    if (!triplet) { run = 0; continue; }
    run++;
    const rule = shown.find((r) => run >= r.from);
    if (rule) cues.push({ beat: i, slot: n === 3 ? 1 : 2, end: { beat: i, slot: n - 1 }, key: 'triplet', label: rule.label, count: run, rule: rule.id });
  }
}
