import test from 'node:test';
import assert from 'node:assert/strict';
import { newSong, beatFromText, emptyBeat, songLines, toggleLineEnd, setLines, pausesAfter, keepRhymes, normalizeSong, insertBeats } from '../src/model.js';
import { useRules, rhymeFacts, matches, rhymeCues } from '../src/rhymerules.js';

function song(...beats) {
  const s = newSong({ bars: Math.ceil(beats.length / 4) });
  s.beats = beats.map((t) => (t === null ? emptyBeat() : beatFromText(t)));
  while (s.beats.length % 4) s.beats.push(emptyBeat());
  return s;
}
// The lines as text, syllables joined, lines split by |.
function lines(s) {
  const { of } = songLines(s);
  const out = [];
  s.beats.forEach((b, i) => b.slots.forEach((tok, k) => {
    if (!tok) return;
    const n = of.get(`${i}:${k}`);
    out[n] = (out[n] || '') + tok.t;
  }));
  return out.join('|');
}

test('a bar is a line until cut; a bar of rests is no line', () => {
  const s = song('燈都', '暗了', '我還', '醒著', null, null, null, null, '天要', '亮了', '', '');
  assert.equal(lines(s), '燈都暗了我還醒著|天要亮了');
  assert.equal(songLines(s).count, 2);
});

test('pressing a syllable cuts the line after it, and pressing it again undoes the cut', () => {
  const s = song('燈都', '暗了', '我還', '醒著');
  const cut = toggleLineEnd(s, 1, 1);
  assert.equal(lines(cut), '燈都暗了|我還醒著');
  assert.equal(cut.beats[1].slots[1].e, 1);
  const back = toggleLineEnd(cut, 1, 1);
  assert.equal(lines(back), '燈都暗了我還醒著');
});

test('a line can run over a bar line when its end there is pressed away', () => {
  const s = song('我從', '第四', '拍搶', '進來', '跨到', '這裡', '才收', '尾巴');
  const joined = toggleLineEnd(s, 3, 1);
  assert.equal(lines(joined), '我從第四拍搶進來跨到這裡才收尾巴');
  assert.equal(joined.beats[3].slots[1].e, 0);
  assert.equal(lines(toggleLineEnd(joined, 3, 1)), '我從第四拍搶進來|跨到這裡才收尾巴');
});

test('a stretch can be set to lines of 2, 4 or 8 beats, and back', () => {
  const s = song('一二', '三四', '五六', '七八', '九十', '甲乙', '丙丁', '戊己');
  assert.equal(lines(setLines(s, 0, 7, 2)), '一二三四|五六七八|九十甲乙|丙丁戊己');
  const eight = setLines(s, 0, 7, 8);
  assert.equal(lines(eight), '一二三四五六七八九十甲乙丙丁戊己');
  assert.equal(lines(setLines(eight, 0, 7, 0)), '一二三四五六七八|九十甲乙丙丁戊己');
  // only the stretch changes
  assert.equal(lines(setLines(s, 4, 7, 2)), '一二三四五六七八|九十甲乙|丙丁戊己');
});

test('line ends stay with the words: retyping a beat and saving keep them', () => {
  const s = toggleLineEnd(song('燈都', '暗了', '我還', '醒著'), 1, 1);
  const retyped = keepRhymes(s.beats[1], beatFromText('暗了吧'));
  assert.deepEqual(retyped.slots.map((t) => t.e), [0, 1, undefined]);   // 吧 is new: it follows the bar lines
  const saved = normalizeSong(JSON.parse(JSON.stringify(s)));
  assert.equal(saved.beats[1].slots[1].e, 1);
  assert.equal(normalizeSong({ beats: [{ slots: [{ t: '人', e: 7 }] }] }).beats[0].slots[0].e, undefined);
});

test('a syllable before a rest is a likely line end (a hint only)', () => {
  const s = song('燈都', '暗_', null, '我還');
  const pauses = pausesAfter(s);
  assert.equal(pauses.has('1:0'), true);         // 暗, then a rest
  assert.equal(pauses.has('0:1'), false);
  assert.equal(lines(s), '燈都暗我還');            // nothing is cut by it
});

test('the rhyme rules go by the lines the writer cut', () => {
  // 我還 starts a line only once the line is cut after 了
  const s = song('燈都', '暗了', '我還', '醒著', '多少', '', '', '');
  s.beats[2].slots[0].r = [0];
  s.beats[4].slots[0].r = [0];
  const start = useRules(null).find((r) => r.id === 'R10');
  const at = (x) => rhymeFacts(x).find((f) => f.beat === 2);
  assert.equal(matches(start, at(s)), false);
  assert.equal(matches(start, at(toggleLineEnd(s, 1, 1))), true);
  // a bar of rests between two lines is no line: not 隔句
  const t = song('多少', '', '', '', null, null, null, null, '說好', '', '', '');
  t.beats[0].slots[0].r = [0];
  t.beats[8].slots[0].r = [0];
  const apart = useRules(null).find((r) => r.id === 'R17');
  assert.equal(matches(apart, rhymeFacts(t).find((f) => f.beat === 8)), false);
  const u = song('多少', '', '', '', '風雨', '', '', '', '說好', '', '', '');
  u.beats[0].slots[0].r = [0];
  u.beats[8].slots[0].r = [0];
  assert.equal(matches(apart, rhymeFacts(u).find((f) => f.beat === 8)), true);
});

test('lines once cut stay put when beats are put in before them', () => {
  // one syllable a beat; 二 四 六 八 rhyme A B A B; lines of 2 beats: 一二|三四|五六|七八
  const s = song('一', '二', '三', '四', '五', '六', '七', '八');
  [[1, 0], [3, 1], [5, 0], [7, 1]].forEach(([b, g]) => { s.beats[b].slots[0].r = [g]; });
  const two = normalizeSong(JSON.parse(JSON.stringify(setLines(s, 0, 7, 2))));
  assert.equal(lines(two), '一二|三四|五六|七八');
  const cross = (x) => rhymeCues(x).filter((c) => c.key === 'lines').map((c) => c.label);
  assert.deepEqual(cross(two), ['交叉押']);
  const moved = insertBeats(two, 0, 1, 'song');      // every bar line after it moves
  assert.equal(lines(moved), '一二|三四|五六|七八');
  assert.deepEqual(cross(moved), ['交叉押']);
  // a join made by hand stays a join too
  const joined = toggleLineEnd(s, 3, 0);
  assert.equal(lines(joined), '一二三四五六七八');
  assert.equal(lines(insertBeats(joined, 0, 1, 'song')), '一二三四五六七八');
});

test('lines of n beats are counted from where the stretch starts, and only it changes', () => {
  const s = song('一', '二', '三', '四', '五', '六', '七', '八');
  assert.equal(lines(setLines(s, 1, 4, 2)), '一二三|四五|六七八');   // 二 to 五: ends after 三 and 五
});

test('a rest inside a beat keeps a rhyme going; a whole beat of rest ends it', () => {
  const inBeat = song('多_少', '', '', '');
  inBeat.beats[0].slots.forEach((t) => { if (t) t.r = [0]; });
  assert.deepEqual(rhymeCues(inBeat).map((c) => c.label), ['句首雙押']);
  const apart = song('東', null, null, null, null, null, null, null, '東', '', '', '');
  apart.beats[0].slots[0].r = [0];
  apart.beats[8].slots[0].r = [0];
  assert.deepEqual(rhymeCues(apart).map((c) => [c.label, c.count]), [['句首單押', 1], ['句首單押', 2]]);
});

test('a stretch set back to a line a bar keeps following the bar lines after cuts elsewhere', () => {
  // one syllable a beat, lines of 2 beats, then beats 5–8 back to a bar
  const s = song('一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '甲', '乙');
  const back = setLines(setLines(s, 0, 11, 2), 4, 7, 0);
  assert.equal(lines(back), '一二|三四|五六七八|九十|甲乙');
  for (const touched of [setLines(back, 8, 11, 4), toggleLineEnd(back, 9, 0)]) {
    const moved = insertBeats(touched, 0, 1, 'song');
    // the cut lines did not move; the set-back stretch follows the moved bar line: it ends after 七
    assert.ok(lines(moved).startsWith('一二|三四|五六七|八'), lines(moved));
  }
});
