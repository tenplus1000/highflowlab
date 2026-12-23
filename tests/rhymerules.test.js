import test from 'node:test';
import assert from 'node:assert/strict';
import { newSong, beatFromText, emptyBeat } from '../src/model.js';
import { PRESETS, useRules, savedRules, cleanRule, rhymeFacts, matches, rhymeCues, labelOf, FADE_BEATS } from '../src/rhymerules.js';
import { describe } from '../src/rulesui.js';

// A song from beat texts, four beats to a bar (a bar is a line); '' is one unmarked syllable (a
// rest would not do: rests inside a run of marked syllables do not break it).
function song(...beats) {
  const s = newSong({ bars: Math.ceil(beats.length / 4) });
  s.beats = beats.map((t) => beatFromText(t || '嗯'));
  while (s.beats.length % 4) s.beats.push(emptyBeat());
  return s;
}
// Mark syllables of a beat (all, or the listed slots) as rhyme group g.
function mark(s, beat, g, slots = null) {
  s.beats[beat].slots.forEach((tok, k) => { if (tok && (!slots || slots.includes(k))) tok.r = [...(tok.r || []), g]; });
  return s;
}
const preset = (id) => useRules(null).find((r) => r.id === id);
const factAt = (s, beat, slot = 0) => rhymeFacts(s).find((f) => f.beat === beat && f.slot === slot);
const fits = (id, s, beat, slot) => matches(preset(id), factAt(s, beat, slot));

test('R01–R09: how many syllables a rhyme has', () => {
  const lengths = ['一', '一二', '一二三', '一二三四', '一二三四五', '一二三四五六', '一二三四五六七', '一二三四五六七八'];
  lengths.forEach((text, i) => {
    const s = mark(mark(song(text, '', '', '', text), 0, 0), 4, 0);
    const id = `R0${i + 1}`;
    assert.equal(fits(id, s, 4), true, id);
    const other = lengths[(i + 1) % lengths.length];
    const t = mark(mark(song(other, '', '', '', other), 0, 0), 4, 0);
    assert.equal(fits(id, t, 4), false, `${id} not ${other.length}`);
  });
  const nine = mark(mark(song('一二三四五六七八九', '', '', '', '一二三四五六七八九'), 0, 0), 4, 0);
  assert.equal(fits('R09', nine, 4), true);
  assert.equal(labelOf(preset('R09'), 9), '九押');
  assert.equal(fits('R09', mark(mark(song('一二三四五六七八', '', '', '', '一二三四五六七八'), 0, 0), 4, 0), 4), false);
});

test('R10 句首, R11 句中, R12 句尾: where in its line', () => {
  const start = mark(song('風吹', '過來', '我們', '再走'), 0, 0, [0]);
  assert.equal(fits('R10', start, 0), true);
  const second = mark(song('風吹', '過來', '我們', '再走'), 0, 0, [1]);
  assert.equal(fits('R10', second, 0, 1), false);
  assert.equal(fits('R11', second, 0, 1), true);
  assert.equal(fits('R11', start, 0), false);
  const end = mark(song('風吹', '過來', '我們', '再走'), 3, 0, [1]);
  assert.equal(fits('R12', end, 3, 1), true);
  assert.equal(fits('R12', mark(song('風吹', '過來', '我們', '再走'), 3, 0, [0]), 3, 0), false);
});

test('R13 句內: the group again in the same line', () => {
  const s = mark(mark(song('多少', '風雨', '說好', '的事'), 0, 0), 2, 0);
  assert.equal(fits('R13', s, 2), true);
  const next = mark(mark(song('多少', '風雨', '我們', '的事', '說好', '', '', ''), 0, 0), 4, 0);
  assert.equal(fits('R13', next, 4), false);
});

test('R14 首尾: one line starts and ends on the same group', () => {
  const s = mark(mark(song('多少', '風雨', '我們', '說好'), 0, 0), 3, 0);
  assert.equal(fits('R14', s, 3), true);
  const t = mark(mark(song('今天', '多少', '我們', '說好'), 1, 0), 3, 0);
  assert.equal(fits('R14', t, 3), false);
});

test('R15 連韻 and R16 跳押: whether another group landed in between', () => {
  const chain = mark(mark(song('多少', '', '', '', '說好', '', '', ''), 0, 0), 4, 0);
  assert.equal(fits('R15', chain, 4), true);
  assert.equal(fits('R16', chain, 4), false);
  const skip = mark(mark(mark(song('多少', '天空', '', '', '說好', '', '', ''), 0, 0), 1, 1), 4, 0);
  assert.equal(fits('R16', skip, 4), true);
  assert.equal(fits('R15', skip, 4), false);
  // two lines back is beyond 跳押's reach
  const far = mark(mark(mark(song('多少', '天空', '', '', '', '', '', '', '說好', '', '', ''), 0, 0), 1, 1), 8, 0);
  assert.equal(fits('R16', far, 8), false);
});

test('R17 隔句 and R18 隔 2 句: whole lines between without the group', () => {
  const one = mark(mark(song('多少', '', '', '', '風雨', '', '', '', '說好', '', '', ''), 0, 0), 8, 0);
  assert.equal(fits('R17', one, 8), true);
  assert.equal(fits('R18', one, 8), false);
  const filled = mark(mark(mark(song('多少', '', '', '', '風雨', '', '', '', '說好', '', '', ''), 0, 0), 4, 0), 8, 0);
  assert.equal(fits('R17', filled, 8), false);
  const two = mark(mark(song('多少', '', '', '', '風雨', '', '', '', '天空', '', '', '', '說好', '', '', ''), 0, 0), 12, 0);
  assert.equal(fits('R18', two, 12), true);
  assert.equal(fits('R17', two, 12), false);
});

test('R19 跨句接押: one rhyme runs from a line\'s end into the next line', () => {
  // marked syllables side by side are one rhyme, so a line end and the next line start make one run
  const s = mark(mark(song('今天', '我們', '走過', '多少', '說好', '的事', '', ''), 3, 0), 4, 0, [0]);
  assert.equal(fits('R19', s, 3), true);
  const t = mark(song('今天', '我們', '走過', '多少', '說好', '的事', '', ''), 3, 0);
  assert.equal(fits('R19', t, 3), false);
});

test('R20 同拍位: the same beat and place in the bar before', () => {
  const s = mark(mark(song('今天', '我們', '多少', '的事', '明天', '你們', '說好', '的話'), 2, 0), 6, 0);
  assert.equal(fits('R20', s, 6), true);
  const t = mark(mark(song('今天', '我們', '多少', '的事', '明天', '你們', '的話', '說好'), 2, 0), 7, 0);
  assert.equal(fits('R20', t, 7), false);
});

// Four lines ending on the given groups (a letter per line).
function endings(pattern) {
  const words = ['一天', '兩天', '三天', '四天', '五天'];
  const beats = [];
  [...pattern].forEach((_, i) => beats.push('我們', '再來', '一次', words[i]));
  const s = song(...beats);
  [...pattern].forEach((g, i) => mark(s, i * 4 + 3, g.charCodeAt(0) - 65));
  return s;
}
const lineCue = (s) => rhymeCues(s).filter((c) => c.key === 'lines').map((c) => [c.label, c.tail]);

test('R21–R24: how four line ends fall', () => {
  assert.deepEqual(lineCue(endings('AAAA')), [['一韻到底', '· 4 句']]);
  assert.deepEqual(lineCue(endings('AAAAA')), [['一韻到底', '· 4 句'], ['一韻到底', '· 5 句']]);
  assert.deepEqual(lineCue(endings('AAA')), []);
  assert.deepEqual(lineCue(endings('AABB')), [['成對押', '· AABB']]);
  assert.deepEqual(lineCue(endings('ABAB')), [['交叉押', '· ABAB']]);
  assert.deepEqual(lineCue(endings('ABBA')), [['包圍押', '· ABBA']]);
  assert.deepEqual(lineCue(endings('ABAC')), []);
});

test('R25 and R26: triplets show from two beats in a row unless single ones are switched on', () => {
  const s = song('一二三', '', '一二三', '我_你_他_');
  const shown = (rules) => rhymeCues(s, rules).map((c) => [c.beat, c.label, c.count]);
  assert.deepEqual(shown(useRules(null)), [[3, '三連音', 2]]);
  assert.deepEqual(shown(useRules({ presets: { R25: { on: true } } })), [[0, '三連音', 1], [2, '三連音', 1], [3, '三連音', 2]]);
  assert.deepEqual(shown(useRules({ presets: { R26: { on: false } } })), []);
});

test('every preset is in the list once, and the presets are the 26 kinds', () => {
  assert.equal(PRESETS.length, 26);
  assert.deepEqual(PRESETS.map((p) => p.id).sort(), Array.from({ length: 26 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`));
});

test('cues: counted on the group from ×1 once the first syllable is sung, named by the first rule that fits', () => {
  const s = song('每天', '多少', '風', '說好', '要走', '過去', '那麼', '缺少', '我們', '一起', '再來', '奔跑', '快樂', '時光', '不老', '跳躍');
  mark(s, 1, 0); mark(s, 3, 0); mark(s, 7, 0);
  mark(s, 4, 1); mark(s, 13, 1);
  assert.deepEqual(rhymeCues(s).map((c) => [c.beat, c.slot, c.key, c.label, c.count, c.last]), [
    [1, 1, 0, '句中雙押', 1, false],
    [3, 1, 0, '句內雙押', 2, false],
    [4, 1, 1, '句首雙押', 1, true],      // its next one (時光) is more than two bars on: fades between
    [7, 1, 0, '跳押雙押', 3, true],
    [13, 1, 1, '隔句雙押', 2, true],
  ]);
});

test('a rule shown from ×2 keeps the count: the first one counts, unseen', () => {
  const s = mark(mark(mark(song('多少', '', '', '', '說好', '', '', '', '缺少', '', '', ''), 0, 0), 4, 0), 8, 0);
  const rules = useRules(null).map((r) => ({ ...r, from: r.kind === 'rhyme' ? 2 : r.from }));
  assert.deepEqual(rhymeCues(s, rules).map((c) => c.count), [2, 3]);
});

test('the writer\'s rules come first, are kept through saving, and bad ones are dropped', () => {
  const mine = cleanRule({ id: 'Uabc', label: '我的{押}', min: 2, max: 2, pos: 'end' });
  const rules = useRules({ custom: [mine], presets: { R02: { label: '雙壓', from: 3 }, R16: { on: false } } });
  assert.equal(rules[0].id, 'Uabc');
  assert.equal(rules.find((r) => r.id === 'R02').label, '雙壓');
  assert.equal(rules.find((r) => r.id === 'R16').on, false);
  const again = useRules(JSON.parse(JSON.stringify(savedRules(rules))));
  assert.deepEqual(again, rules);
  // a changed order is kept
  const moved = [rules[1], rules[0], ...rules.slice(2)];
  assert.deepEqual(useRules(savedRules(moved)).map((r) => r.id).slice(0, 2), [rules[1].id, 'Uabc']);
  // only changes are saved for presets
  assert.deepEqual(savedRules(useRules(null)).presets, {});
  assert.equal(cleanRule({ id: 'R02', label: 'x' }), null);          // presets are not the writer's rules
  assert.equal(cleanRule({ id: 'U1', pos: 'nowhere', link: 'x' }).pos, 'any');
  assert.equal(useRules({ custom: ['junk', { id: '../x' }] }).length, PRESETS.length);
  // the writer's rule names the rhyme it fits
  const s = mark(mark(song('多少', '', '', '說好'), 0, 0), 3, 0);
  assert.equal(rhymeCues(s, rules).find((c) => c.beat === 3).label, '我的雙押');
});

test('the rules window reads a rule back in words', () => {
  assert.equal(describe(cleanRule({ id: 'U1', min: 3, max: 3, link: 'apart', apart: 1 })), '3 個音節・隔 1 句');
  assert.equal(describe(cleanRule({ id: 'U2', pos: 'start', link: 'skip', within: 0 })), '句首・跳押（同一句）');
  assert.equal(describe(cleanRule({ id: 'U3', kind: 'lines', shape: 'ABBA' })), '四句句尾 ABBA');
  assert.equal(describe(cleanRule({ id: 'U4' })), '每一次押韻');
});

test('a row fades when its next rhyme is more than two bars away, and comes back counting on', () => {
  // group 0 in bars 1, 2, then again in bar 6 (three bars of other words between)
  const s = song('多少', '', '', '', '說好', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '缺少', '', '', '');
  mark(s, 0, 0); mark(s, 4, 0); mark(s, 20, 0);
  assert.equal(FADE_BEATS, 8);
  assert.deepEqual(rhymeCues(s).filter((c) => c.key === 0).map((c) => [c.beat, c.count, c.last]), [
    [0, 1, false],   // the next one is a bar later: stays up
    [4, 2, true],    // the next one is four bars later: fades after this
    [20, 3, true],   // pops up again as ×3
  ]);
});
