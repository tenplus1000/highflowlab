import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tokenize, beatFromText, beatToText, setSlotCount, minSlots, newSong, locate,
  beatStart, slotStart, barToLine, toFourBeatDraft, bpmFromName, trackBars, withBars, setRange,
  barAt, trackBeatAt,
  normalizeSong, foldOffset, coverTrack, addRest, removeRest, segments, restAt,
  addMarker, renameMarker, removeMarker, markersInBars, parseDraft, barTokens, barBeats, importDraft, gridText, applyAgent,
  insertBeats, moveMarker, stepSyllable, emptyBeat, keepRhymes, rhymeMembers, rhymeCues, rhymeKind, placeIn, moveRhymeGroup, setSinger, mergeSongs, shiftSlots, regroupBeats, STATUSES, audioKind, removeBeats, mergeBeats, splitBeat, spanOf, headOf, slotsInBeats,
} from '../src/model.js';

const texts = (toks) => toks.map((t) => (t ? t.t : '_'));

test('each Han character is one syllable', () => {
  assert.deepEqual(texts(tokenize('看到海邊')), ['看', '到', '海', '邊']);
});

test('Latin words are one syllable unless split with a hyphen', () => {
  const toks = tokenize('Gonna Oh-yeah');
  assert.deepEqual(texts(toks), ['Gonna', 'Oh', 'yeah']);
  assert.equal(toks[1].j, true);
  assert.equal(toks[2].j, false);
});

test('a bopomofo run up to its tone mark is one syllable', () => {
  assert.deepEqual(texts(tokenize('走ㄉㄧㄡˇ跳')), ['走', 'ㄉㄧㄡˇ', '跳']);
  assert.deepEqual(texts(tokenize('ㄟˊ門')), ['ㄟˊ', '門']);
});

test('punctuation sticks to the syllable before it', () => {
  assert.deepEqual(texts(tokenize('Hä? Sprichst')), ['Hä?', 'Sprichst']);
  assert.deepEqual(texts(tokenize('哈，好')), ['哈，', '好']);
});

test('underscore is a rest and slash forces a break', () => {
  assert.deepEqual(texts(tokenize('_今年')), ['_', '今', '年']);
  assert.deepEqual(texts(tokenize('ab/cd')), ['ab', 'cd']);
});

test('beatFromText pads to the chosen subdivision and grows past it', () => {
  assert.equal(beatFromText('今年', 4).slots.length, 4);
  assert.equal(beatFromText('路燈才會亮', 2).slots.length, 5);
  assert.equal(beatFromText('', 3).slots.length, 3);
  assert.equal(beatFromText('過_', 1).slots.length, 2);
});

test('beatToText round-trips', () => {
  for (const s of ['看到海邊', 'Ex-plain 那', '_今年', 'Gonna Oh-', 'ㄉㄧㄡˇ跳', 'Do you know']) {
    assert.equal(beatToText(beatFromText(s, 1)), s);
  }
});

test('subdivision cannot drop a syllable', () => {
  const b = beatFromText('今_年', 6);
  assert.equal(minSlots(b), 3);
  assert.equal(setSlotCount(b, 1).slots.length, 3);
  assert.equal(setSlotCount(b, 8).slots.length, 8);
});

test('timing follows bpm and offset', () => {
  const song = { ...newSong({ bpm: 120 }), offset: 1 };
  song.beats[1] = beatFromText('ab cd', 1);
  assert.equal(beatStart(song, 0), 1);
  assert.equal(beatStart(song, 2), 2);
  assert.equal(slotStart(song, 1, 1), 1.75);
  assert.deepEqual(locate(song, 1.8), { beat: 1, slot: 1 });
  assert.equal(locate(song, 0.5), null);
});

test('one bar becomes one line of the four-beat draft', () => {
  const song = newSong({ bars: 2 });
  song.beats[0] = beatFromText('因為你說', 4);
  song.beats[1] = beatFromText('兩次', 2);
  song.beats[3] = beatFromText('Ah-', 1);
  song.beats[4] = beatFromText('yeah 今年', 3);
  assert.equal(barToLine(song, 0), '因為你說兩次 Ah');
  assert.equal(toFourBeatDraft(song), '因為你說兩次 Ah\nyeah 今年');
});

test('bpm is read from a file name', () => {
  assert.equal(bpmFromName('1022 140 Fest.wav'), 140);
  assert.equal(bpmFromName('0503 Emaj 140 Sonntag.wav'), 140);
  assert.equal(bpmFromName('beat.wav'), null);
});

test('bars in a track, keeping filled beats', () => {
  const song = newSong({ bpm: 120, bars: 1 });
  assert.equal(trackBars(song, 4), 2);
  assert.equal(trackBars(song, 4.5), 3);
  song.beats[3] = beatFromText('a', 1);
  assert.equal(withBars(song, 0).beats.length, 4);
  assert.equal(withBars(song, 3).beats.length, 12);
});

test('a range of track bars becomes the grid', () => {
  let song = newSong({ bpm: 120, bars: 2 });
  song.beats[0] = beatFromText('我', 1);
  song = setRange(song, 8, 5);
  assert.equal(song.startBar, 5);
  assert.equal(song.beats.length, 16);
  assert.equal(song.beats[0].slots[0].t, '我');
  assert.equal(beatStart(song, 0), 10);          // bar 5 at 120 bpm = 10 s
  assert.deepEqual(locate(song, 10.6), { beat: 1, slot: 0 });
  assert.equal(locate(song, 9.9), null);
  assert.equal(barAt(song, 10.1), 5);
  assert.equal(trackBeatAt(song, 10.6), 21);
});

test('normalizeSong repairs bad input', () => {
  const s = normalizeSong({ bpm: 'x', beatsPerRow: 7, beats: [{ slots: [{ t: '我' }, 5] }] });
  assert.equal(s.bpm, 90);
  assert.equal(s.beatsPerRow, 8);
  assert.equal(s.beats.length, 4);
  assert.deepEqual(s.beats[0].slots, [{ t: '我', j: false }, null]);
});

test('beat 1 far into the track folds into whole bars', () => {
  const song = { ...newSong({ bpm: 140 }), offset: 13.714285714285714, startBar: 4 };
  const f = foldOffset(song);
  assert.equal(f.startBar, 12);
  assert.ok(Math.abs(f.offset) < 1e-9);
  assert.ok(Math.abs(beatStart(f, 0) - beatStart(song, 0)) < 1e-9);
  assert.ok(Math.abs(normalizeSong(song).offset) < 1e-9);
});

test('covering the whole track keeps words in place', () => {
  let song = newSong({ bpm: 120, bars: 2 });
  song.beats[0] = beatFromText('我', 1);
  song = { ...song, startBar: 3, rests: [[1, 1]] };
  const before = beatStart(song, 0);
  const all = coverTrack(song, 10);
  assert.equal(all.startBar, 0);
  assert.equal(all.beats.length, 40);
  assert.equal(all.beats[12].slots[0].t, '我');
  assert.equal(beatStart(all, 12), before);
  assert.deepEqual(all.rests, [[4, 4]]);
});

test('bars without vocals merge, refuse words, and split the draft', () => {
  let song = newSong({ bars: 6 });
  song.beats[8] = beatFromText('今年', 2);       // bar 3
  assert.equal(addRest(song, 2, 3), null);
  song = addRest(song, 0, 1);
  song = addRest(song, 2 - 1, 1);
  assert.deepEqual(song.rests, [[0, 1]]);
  song = addRest(song, 4, 5);
  assert.deepEqual(segments(song).map((x) => `${x.type}${x.from}-${x.to}`), ['rest0-1', 'words2-3', 'rest4-5']);
  assert.ok(restAt(song, 5));
  assert.equal(toFourBeatDraft(song), '今年');
  song = removeRest(song, 0);
  assert.deepEqual(song.rests, [[4, 5]]);
});

test('section labels stay sorted, rename, remove, and map to bars', () => {
  let song = newSong({ bars: 8 });
  song = addMarker(song, 32, '主歌');
  song = addMarker(song, 0, '前奏');
  song = addMarker(song, 32, 'Verse');           // same spot replaces
  assert.deepEqual(song.markers.map((m) => m.name), ['前奏', 'Verse']);
  song = renameMarker(song, 0, 'Intro');
  assert.equal(song.markers[0].name, 'Intro');
  assert.deepEqual(markersInBars(song, 8, 8).map((m) => m.name), ['Verse']);
  song = removeMarker(song, 0);
  assert.equal(song.markers.length, 1);
  assert.equal(normalizeSong({ ...song, markers: [{ beat: -1, name: 'x' }, { beat: 4, name: 'ok' }] }).markers.length, 1);
});

test('a pasted draft splits into sections and bars', () => {
  const secs = parseDraft('Hook:\n Uh   今年\n路要往哪裡走 誰知\n\nV2:\n嗯 走吧\n阿伯ㄟˇ店(台語）\nHook*2\nUh');
  assert.deepEqual(secs.map((x) => [x.name, x.bars.length]), [['Hook', 2], ['V2', 2], ['Hook', 1]]);
  assert.equal(secs[1].bars[1], '阿伯ㄟˇ店');
  const rep = parseDraft('Hook:\nWhere you from ？\nDo you know\n*2\nPost Chorus:\nWhy not?');
  assert.deepEqual(rep.map((x) => x.bars.length), [4, 1]);
});

test('spaces in a bar line become rests', () => {
  const t = (s) => barTokens(s).map((x) => (x ? x.t : '_')).join(' ');
  assert.equal(t(' Uh   今年'), '_ Uh _ _ 今 年');
  assert.equal(t('再  慢  一 點'), '再 _ 慢 _ 一 點');
  assert.equal(t('Gonna Oh'), 'Gonna Oh');
});

test('a bar line is placed the way the writer placed the first hook bars', () => {
  const show = (line) => barBeats(line).map((b) => b.slots.map((x) => (x ? x.t : '_')).join('')).join(' | ');
  // these four are exactly how they were filled by hand
  assert.equal(show(' Uh   今年'), '_ | Uh | _ | 今年');
  assert.equal(show('路要往哪裡走 誰知'), '路要往 | 哪裡 | 走 | 誰知');
  assert.equal(show('走 算了'), '走 | _ | _ | 算了');
  assert.equal(show('走 呵 Gonna Oh'), '走 | 呵 | _ | GonnaOh');
  // a long last phrase is not a pickup
  assert.equal(show('bang 這裡有一片很大的海'), 'bang | 這裡有 | 一片很 | 大的海');
  assert.equal(show('晚上的風'), '晚 | 上 | 的 | 風');
  assert.equal(barBeats('').length, 4);
});

test('importing a draft fills bars and adds labels', () => {
  const song = newSong({ bars: 4 });
  const r = importDraft(song, 'Hook:\n今年\n算了\nV2:\n走吧', 2);
  assert.equal(r.to, 4);
  assert.equal(r.song.beats.length, 20);
  assert.equal(r.song.beats[8].slots[0].t, '今');
  assert.deepEqual(r.song.markers.map((m) => [m.beat, m.name]), [[8, 'Hook'], [16, 'V2']]);
});

test('the grid goes to the agent as text and its answer comes back in', () => {
  let song = newSong({ bars: 3 });
  song = addRest(song, 0, 0);
  song = addMarker(song, 4, 'Hook');
  song.beats[5] = beatFromText('_Uh', 2);
  song.beats[7] = beatFromText('今年', 2);
  assert.equal(gridText(song), '第 1–1 小節：無人聲\n[段落「Hook」從第 2 小節第 1 拍開始]\n2: _ | _Uh | _ | 今年\n3: _ | _ | _ | _');
  const r = applyAgent(song, { bars: [{ bar: 3, beats: ['路要往', '哪裡', '走', 'Ex-plain'] }, { bar: 5, beats: ['a', '_', '_', '_'] }], markers: [{ bar: 3, beat: 1, name: 'V2' }], rests: [] });
  assert.equal(r.bars, 2);
  assert.equal(r.song.beats.length, 20);
  assert.equal(beatToText(r.song.beats[8]), '路要往');
  assert.equal(r.song.beats[11].slots.length, 2);
  assert.ok(r.song.markers.some((m) => m.name === 'V2' && m.beat === 8));
});

test('empty beats go in and push the section back into its own empty end', () => {
  const s = newSong({ bars: 3 });
  s.beats = ['走', '還得', '被人', '看見', '的', '_', '_', '_', '今', '年', '_', '_'].map((t) => beatFromText(t));
  s.markers = [{ beat: 8, name: 'Hook' }];
  const show = (x) => x.beats.map((b) => beatToText(b) || '_').join(' ');
  const a = insertBeats(s, 1, 2, 'section');
  assert.equal(show(a), '走 _ _ 還得 被人 看見 的 _ 今 年 _ _');
  assert.deepEqual(a.markers, s.markers);
  assert.equal(insertBeats(s, 1, 4, 'section'), null);       // only three empty beats at the end
  const b = insertBeats(s, 1, 2, 'song');        // the next section moves a whole bar
  assert.equal(show(b), '走 _ _ 還得 被人 看見 的 _ _ _ _ _ 今 年 _ _');
  assert.deepEqual(b.markers, [{ beat: 12, name: 'Hook' }]);
});

test('pushing the whole song moves later parts by whole bars', () => {
  const s = newSong({ bars: 4 });
  s.beats[0] = beatFromText('一');
  s.beats[15] = beatFromText('尾');
  s.rests = [[1, 2]];
  const out = insertBeats(s, 0, 4, 'song');
  assert.equal(out.beats.length, 20);
  assert.equal(beatToText(out.beats[19]), '尾');
  assert.deepEqual(out.rests, [[2, 3]]);
  assert.deepEqual(insertBeats(s, 0, 1, 'song').rests, [[2, 3]]);
});

test('a section label moves to another beat', () => {
  const s = { ...newSong(), markers: [{ beat: 4, name: 'Hook' }, { beat: 8, name: 'V2' }] };
  assert.deepEqual(moveMarker(s, 4, 9).markers, [{ beat: 8, name: 'V2' }, { beat: 9, name: 'Hook' }]);
});

test('a syllable steps into the next beat and both beats resize', () => {
  const s = newSong({ bars: 1 });
  s.beats = ['小雨', '又落下', '停了', ''].map((t) => beatFromText(t));
  const show = (x) => x.beats.map((b) => b.slots.map((t) => (t ? t.t : '_')).join('')).join(' | ');
  const a = stepSyllable(s, 1, -1);
  assert.equal(show(a), '小雨又 | 落下 | 停了 | _');
  const b = stepSyllable(a, 2, -1);
  assert.equal(show(b), '小雨又 | 落下停 | 了 | _');
  assert.equal(show(stepSyllable(b, 2, 1)), '小雨又 | 落下停 | _ | 了');   // into an empty beat
  assert.equal(stepSyllable(s, 3, 1), null);                                  // nothing to move
  assert.equal(stepSyllable(s, 0, -1), null);                                 // no beat before the first
  const rest = { ...s, beats: [beatFromText('_還得'), beatFromText('走')] };
  assert.equal(show(stepSyllable(rest, 0, -1) || rest), show(rest));
  assert.equal(show(stepSyllable(rest, 1, -1)), '_還得走 | _');
});

test('rhyme groups live on syllables, survive retyping and saving, and runs make one member', () => {
  const s = newSong({ bars: 1 });
  s.beats = ['每天', '多少', '風', '我想'].map((t) => beatFromText(t));
  s.beats[2].slots[0].r = 0;                          // 風, the way older saves wrote it
  s.beats[1].slots[0].r = [1];                        // 多少 as a two-syllable rhyme
  s.beats[1].slots[1].r = [1, 11];                    // 少 also rhymes another way, in group 12
  const saved = normalizeSong(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(saved.beats[2].slots[0].r, [0]);
  assert.deepEqual(saved.beats[1].slots[1].r, [1, 11]);
  assert.equal(normalizeSong({ beats: [{ slots: [{ t: '人', r: [-1, 'x'] }] }] }).beats[0].slots[0].r, undefined);
  const groups = rhymeMembers(saved);
  assert.equal(groups.length, 12);
  assert.deepEqual(groups[0].map((m) => m.text), ['風']);
  assert.deepEqual(groups[1].map((m) => [m.text, m.n]), [['多少', 2]]);
  assert.deepEqual(groups[11].map((m) => [m.text, m.n]), [['少', 1]]);
  // typing more into the beat keeps the marked syllable's groups
  const typed = keepRhymes(saved.beats[2], beatFromText('風啊'));
  assert.deepEqual(typed.slots.map((t) => t.r), [[0], undefined]);
  assert.equal(keepRhymes(saved.beats[2], beatFromText('神')).slots[0].r, undefined);
});

test('rhyme cues count each group from ×1, once its first syllable is sung, and name what it does', () => {
  const s = newSong({ bars: 4 });
  s.beats = ['每天', '多少', '風', '說好', '要走', '過去', '那麼', '缺少',
    '我們', '一起', '一二三', '四五六', '快樂', '時光', '不老', '跳躍'].map((t) => beatFromText(t));
  const mark = (b, g) => s.beats[b].slots.forEach((tok) => { tok.r = [g]; });
  mark(1, 0); mark(3, 0); mark(7, 0);     // 多少 說好 缺少
  mark(4, 1); mark(13, 1);                 // 要走 … 時光, two lines apart
  assert.deepEqual(rhymeCues(s).map((c) => [c.beat, c.slot, c.key, c.label, c.count, c.last]), [
    [1, 1, 0, '雙押', 1, false],           // 少 not sung yet: it counts after 多
    [3, 1, 0, '句內雙押', 2, false],
    [4, 1, 1, '句首雙押', 1, false],
    [7, 1, 0, '跳押雙押', 3, true],        // 要走 landed in between
    [11, 1, 'triplet', '三連音', 2, true],
    [13, 1, 1, '隔句雙押', 2, true],
  ]);
  assert.deepEqual(rhymeCues(s)[3].end, { beat: 7, slot: 1 });            // fades after the run's last syllable
  assert.deepEqual([1, 2, 3, 8, 10, 11].map(rhymeKind), ['單押', '雙押', '三押', '八押', '十押', '11押']);
});

test('an even three across a beat is a triplet, shown when two come in a row', () => {
  const s = newSong({ bars: 1 });
  s.beats = ['一二三', '我_你_他_', '一二', '一二三'].map((t) => beatFromText(t));
  // two in a row count from ×2; a lone one (the last beat) shows nothing
  assert.deepEqual(rhymeCues(s).map((c) => [c.beat, c.label, c.count, c.last]), [[1, '三連音', 2, true]]);
  s.beats[1] = beatFromText('一二三四');
  assert.deepEqual(rhymeCues(s), []);
});

test('a place counts once between two frames of playback', () => {
  const at = { beat: 4, slot: 1 };
  assert.equal(placeIn(at, { beat: 4, slot: 0 }, { beat: 4, slot: 1 }), true);
  assert.equal(placeIn(at, { beat: 4, slot: 1 }, { beat: 4, slot: 2 }), false);   // already passed
  assert.equal(placeIn(at, { beat: 3, slot: 2 }, { beat: 4, slot: 0 }), false);   // not reached yet
  assert.equal(placeIn(at, null, { beat: 5, slot: 0 }), true);
});

test('moving a rhyme group renumbers every syllable, the ones in between shift over', () => {
  const s = newSong({ bars: 1 });
  s.beats = ['過', '說', '高', '人'].map((t) => beatFromText(t));
  s.beats[0].slots[0].r = [0];
  s.beats[1].slots[0].r = [1, 0];
  s.beats[2].slots[0].r = [2];
  s.beats[3].slots[0].r = [3];
  const groups = (x) => x.beats.map((b) => b.slots[0].r.join('+')).join(' ');
  const { song: up, map } = moveRhymeGroup(s, 3, 1);          // the last group becomes the second
  assert.equal(groups(up), '0 2+0 3 1');
  assert.equal(map(3), 1);
  assert.equal(groups(moveRhymeGroup(up, 1, 3).song), groups(s));   // and back
  assert.equal(groups(moveRhymeGroup(s, 8, 1).song), '0 2+0 3 4');  // an empty group put at B
  assert.equal(groups(s), '0 1+0 2 3');                             // the old song is untouched
  const coloured = { ...s, rhymeColors: [null, null, null, '#ff0000'] };
  assert.deepEqual(moveRhymeGroup(coloured, 3, 1).song.rhymeColors, [null, '#ff0000']);   // the colour goes with it
  assert.deepEqual(normalizeSong({ rhymeColors: ['#FF00AA', 'red', null] }).rhymeColors, ['#ff00aa', null, null]);
});

test('singers stay on their beats through edits and saving', () => {
  let s = newSong({ bars: 1 });
  s.beats = ['小雨', '又落下', '停了', ''].map((t) => beatFromText(t));
  s.singers = [{ name: 'Alex' }, { name: 'Sam' }];
  s = setSinger(s, [0, 1], 1);
  assert.equal(s.beats[1].by, 1);
  assert.equal(stepSyllable(s, 1, -1).beats[1].by, 1);           // moving a syllable keeps the voice
  assert.equal(setSlotCount(s.beats[1], 5).by, 1);
  const saved = normalizeSong(JSON.parse(JSON.stringify(s)));
  assert.equal(saved.beats[0].by, 1);
  assert.equal(normalizeSong({ ...s, singers: [] }).beats[0].by, undefined);   // no such singer
  assert.equal(setSinger(s, [0], null).beats[0].by, undefined);
});

test('merging two files of the same track: gaps filled, same words once, different words in two voices', () => {
  const a = newSong({ bpm: 140, bars: 2 });
  a.singers = [{ name: 'Alex' }];
  a.beats[0] = { ...beatFromText('過不'), by: 0 };
  a.beats[1] = { ...beatFromText('過啊'), by: 0 };
  a.beats[0].slots[0].r = [0];
  a.rests = [[1, 1]];
  const b = newSong({ bpm: 140, bars: 2 });
  b.singers = [{ name: 'Sam' }, { name: 'Alex' }];
  b.beats[1] = { ...beatFromText('過啊'), by: 1 };           // the same as a: counted once
  b.beats[2] = { ...beatFromText('耶'), by: 0 };             // a is empty here: taken
  b.beats[0] = { ...beatFromText('喔'), by: 0 };             // both sing: a second voice
  b.beats[0].slots[0].r = [0];
  b.beats[4] = beatFromText('啦');                           // in a's part without vocals
  b.markers = [{ beat: 4, name: 'Hook' }];
  const { song, stats } = mergeSongs(a, b);
  assert.deepEqual(stats, { taken: 2, same: 1, layered: 1, outside: 0 });
  assert.deepEqual(song.singers.map((x) => x.name), ['Alex', 'Sam']);
  assert.equal(song.beats[2].by, 1);
  assert.equal(song.beats[0].over[0].slots[0].t, '喔');
  assert.equal(song.beats[0].over[0].by, 1);
  assert.deepEqual(song.beats[0].over[0].slots[0].r, [1]);   // its rhyme group comes after a's
  assert.deepEqual(song.rests, []);
  assert.equal(song.markers.length, 1);
  const saved = normalizeSong(JSON.parse(JSON.stringify(song)));
  assert.equal(saved.beats[0].over[0].slots[0].t, '喔');
  assert.equal(mergeSongs(a, { ...b, bpm: 90 }), null);
  // the same words with a singer on one side only: one beat, singer taken
  const c = { ...b, beats: b.beats.map(() => emptyBeat()) };
  c.beats[3] = { ...beatFromText('耶'), by: 0 };
  const a2 = { ...a, beats: a.beats.slice() };
  a2.beats[3] = beatFromText('耶');
  const m2 = mergeSongs(a2, c);
  assert.equal(m2.stats.same, 1);
  assert.equal(m2.song.beats[3].by, 1);
  assert.equal(m2.song.beats[3].over, undefined);
});

test('sliding syllables one slot keeps each beat\'s slots and carries words across beats', () => {
  const s = newSong({ bars: 1 });
  s.beats = [beatFromText('_夜_的Night', 5), beatFromText('_一', 2), beatFromText(''), beatFromText('')];
  s.beats[0].slots[4].r = [2];
  const show = (x) => x.beats.map((b) => b.slots.map((t) => (t ? t.t : '_')).join('')).join(' | ');
  const later = shiftSlots(s, 0, 3, 1);
  assert.equal(show(later), '__夜_的 | Night_ | 一 | _');
  assert.deepEqual(later.beats[1].slots[0].r, [2]);                 // rhymes ride along
  assert.equal(show(shiftSlots(later, 0, 3, -1)), show(s));
  assert.equal(shiftSlots(s, 0, 1, 1), null);                       // the last slot of the range has a word
  assert.equal(show(s), '_夜_的Night | _一 | _ | _');                 // untouched
  const rest = { ...s, rests: [[1, 1]], beats: [...s.beats, ...newSong({ bars: 1 }).beats] };
  assert.equal(shiftSlots(rest, 0, 7, 1) === null, false);          // nothing lands in bar 2
});

test('the magic number regroups picked beats when digits match beats and add up to the syllables', () => {
  const s = newSong({ bars: 1 });
  s.beats = [beatFromText('也_許有', 4), beatFromText('天_我_會_走', 7), beatFromText('_到_海_邊', 6), beatFromText('YA')];
  s.beats[1].slots[0].r = [3];
  s.beats[0].by = 0;
  const show = (x) => x.beats.map((b) => b.slots.map((t) => (t ? t.t : '_')).join('')).join(' | ');
  const r = regroupBeats(s, [0, 1, 2], [4, 4, 2]);
  assert.equal(show(r.song), '也許有天 | 我會走到 | 海邊 | YA');
  assert.deepEqual(r.song.beats[0].slots[3].r, [3]);                 // the rhyme rides with 天
  assert.equal(r.song.beats[0].by, 0);                               // the singer stays on the beat
  assert.equal(show(regroupBeats(s, [0, 1, 2], [4, 0, 6]).song), '也許有天 | _ | 我會走到海邊 | YA');
  assert.match(regroupBeats(s, [0, 1, 2], [4, 4]).error, /3 格.*2 位/);
  assert.match(regroupBeats(s, [0, 1, 2], [4, 4, 1]).error, /10 個字.*9/);
  assert.ok(regroupBeats(s, [0, 1], [9, 1]).error);
  assert.equal(show(s), '也_許有 | 天_我_會_走 | _到_海_邊 | YA');     // untouched
});

test('a song keeps its status; unknown or missing ones are not marked', () => {
  assert.equal(normalizeSong({ status: 'demo' }).status, 'demo');
  assert.equal(normalizeSong({ status: 'whatever' }).status, '');
  assert.equal(normalizeSong({}).status, '');
  assert.equal(STATUSES.length, 9);
});

test('removing beats pulls the rest of the section forward, or the whole song by whole bars', () => {
  const s = newSong({ bars: 4 });
  s.beats = ['一', '二', '多', '多', '三', '四', '五', '六', '', '', '', '', '下', '一', '段', ''].map((t) => beatFromText(t));
  s.markers = [{ beat: 0, name: 'V' }, { beat: 12, name: 'Hook' }];
  s.rests = [[3, 3]];
  const show = (x) => x.beats.map((b) => b.slots.map((t) => (t ? t.t : '_')).join('')).join(' ');
  const a = removeBeats(s, [2, 3], 'section').song;
  assert.equal(show(a), '一 二 三 四 五 六 _ _ _ _ _ _ 下 一 段 _');      // Hook stays at beat 12
  assert.deepEqual(a.markers, s.markers);
  const many = { ...s, beats: ['一', '多', '多', '多', '多', '二', '', '', '下', '', '', ''].map((t) => beatFromText(t)), markers: [{ beat: 8, name: 'Hook' }], rests: [] };
  const b = removeBeats(many, [1, 2, 3, 4], 'song').song;
  assert.equal(show(b), '一 二 _ _ 下 _ _ _ _ _ _ _');                    // one whole bar out: Hook moves up a bar
  assert.deepEqual(b.markers, [{ beat: 4, name: 'Hook' }]);
  assert.equal(b.beats.length, many.beats.length);
  assert.match(removeBeats(s, [7, 12], 'section').error, /跨了段落/);
});

test('merged beats: slots one after another spread over the beats, timing and splitting back', () => {
  const s = { ...newSong({ bpm: 60, bars: 2 }), offset: 0 };
  s.beats[0] = beatFromText('我們', 2);
  s.beats[1] = beatFromText('看見的', 3);
  s.beats[2] = beatFromText('光');
  const m = mergeBeats(s, [0, 1]).song;
  assert.equal(m.beats[0].span, 2);
  assert.deepEqual(m.beats[0].slots.map((t) => t.t), ['我', '們', '看', '見', '的']);
  assert.equal(spanOf(m, 0), 2);
  assert.equal(headOf(m, 1), 0);
  assert.equal(headOf(m, 2), 2);
  // five even slots over two beats (one second each at 60 BPM)
  assert.ok(Math.abs(slotStart(m, 0, 3) - 1.2) < 1e-9);
  assert.deepEqual(locate(m, 1.25), { beat: 0, slot: 3 });
  assert.deepEqual(locate(m, 2.1), { beat: 2, slot: 0 });
  assert.equal(normalizeSong(JSON.parse(JSON.stringify(m))).beats[0].span, 2);
  const back = splitBeat(m, 0);
  assert.equal(back.even, false);
  assert.deepEqual(back.song.beats.slice(0, 2).map((b) => b.slots.map((t) => t.t).join('')), ['我們看', '見的']);
  assert.match(mergeBeats(s, [0, 2]).error, /連在一起/);
  // something put into a covered beat cuts the cell short
  const cut = { ...m, beats: m.beats.slice() };
  cut.beats[1] = beatFromText('啊');
  assert.equal(spanOf(cut, 0), 1);
});

test('merged beats run over bar lines, stop at a bar without vocals, and split back', () => {
  const s = { ...newSong({ bpm: 60, bars: 3 }), offset: 0 };
  s.beats[3] = beatFromText('跨小', 2);
  s.beats[4] = beatFromText('節的', 2);
  const m = mergeBeats(s, [3, 4]).song;
  assert.equal(spanOf(m, 3), 2);
  assert.equal(headOf(m, 4), 3);
  assert.equal(headOf(m, 5), 5);
  // two slots in each beat: the piece in bar 1 has slots 0-1, the piece in bar 2 slots 2-3
  assert.deepEqual(slotsInBeats(m, 3, 0, 1), [0, 1]);
  assert.deepEqual(slotsInBeats(m, 3, 1, 2), [2, 3]);
  assert.deepEqual(locate(m, 4.6), { beat: 3, slot: 3 });
  assert.equal(normalizeSong(JSON.parse(JSON.stringify(m))).beats[3].span, 2);
  assert.deepEqual(splitBeat(m, 3).song.beats.slice(3, 5).map(beatToText), ['跨小', '節的']);
  // a long cell over a whole bar into the next
  const long = mergeBeats(s, [2, 3, 4, 5, 6, 7, 8, 9]).song;
  assert.equal(spanOf(long, 2), 8);
  assert.equal(headOf(long, 9), 2);
  // a bar without vocals cuts it, and cannot be merged into
  const rested = { ...m, rests: [[1, 1]] };
  assert.equal(spanOf(rested, 3), 1);
  assert.match(mergeBeats(rested, [3, 4]).error, /無人聲/);
});

test('merging next to a merged cell takes all the beats it covers', () => {
  const s = { ...newSong({ bpm: 60, bars: 3 }), offset: 0 };
  s.beats[3] = beatFromText('說');
  s.beats[4] = beatFromText('一起唱歌', 4);
  const two = mergeBeats(s, [4, 5]).song;            // 4-5 is one cell
  const m = mergeBeats(two, [3, 4]).song;            // picking its head brings beat 5 too
  assert.equal(spanOf(m, 3), 3);
  assert.equal(m.beats[3].slots.filter(Boolean).map((t) => t.t).join(''), '說一起唱歌');
  assert.equal(headOf(m, 5), 3);
});

test('the audio is named by where the song is; 未編曲 folds into 只有詞', () => {
  assert.equal(audioKind('beat-only').name, 'beat');
  assert.equal(audioKind('unrecorded').name, 'beat');
  assert.equal(audioKind('words-only').name, '音檔');
  assert.equal(audioKind('').name, '音檔');
  for (const s of ['demo', 'tracked', 'mastered', 'karaoke', 'released', 'hf-done']) assert.equal(audioKind(s).name, '歌曲');
  assert.equal(normalizeSong({ status: 'unarranged' }).status, 'words-only');
  assert.ok(!STATUSES.some((x) => x.key === 'unarranged'));
});

test('a song keeps its owner, other owners, reserved credits, and singers linked to people', () => {
  const s = normalizeSong({ owner: '甲', others: ['乙', '乙', 3, ''], credits: { any: 1 }, singers: [{ name: '甲', person: '甲' }, { name: '丙' }] });
  assert.equal(s.owner, '甲');
  assert.deepEqual(s.others, ['乙']);
  assert.deepEqual(s.credits, { any: 1 });
  assert.equal(s.singers[0].person, '甲');
  assert.equal(s.singers[1].person, undefined);
  const empty = normalizeSong({});
  assert.equal(empty.owner, '');
  assert.deepEqual(empty.others, []);
  assert.equal(empty.credits, null);
});
