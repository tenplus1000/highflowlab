"""Run: python3 tests/test_yt_import.py   (no network, no audio)"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import yt_import as y  # noqa: E402


class YtImport(unittest.TestCase):
    def test_syllables(self):
        self.assertEqual(y.syllables("他们 看不到 I'm 尾灯, ok!"), ["他", "们", "看", "不", "到", "I'm", "尾", "灯", "ok"])

    def test_title(self):
        self.assertEqual(y.clean_title("A《B》Official #tag #标签 @Chan"), "A《B》Official")
        self.assertEqual(y.clean_title("X % Y @name【Delay】(Official Video)"), "X % Y 【Delay】(Official Video)")

    def test_bpm_text(self):
        self.assertEqual(y.bpm_from_text("x", "prod. 93 BPM"), 93.0)
        self.assertEqual(y.bpm_from_text("BPM: 140"), 140.0)
        self.assertIsNone(y.bpm_from_text("track 2024", None))

    def test_line_spreads_evenly(self):
        data = {"events": [{"tStartMs": 1000, "dDurationMs": 2000, "segs": [{"utf8": "一二三四"}]}]}
        lines, wordwise = y.parse_json3(data)
        self.assertFalse(wordwise)
        self.assertEqual([round(t, 2) for _, t in lines[0]], [1.0, 1.5, 2.0, 2.5])

    def test_word_times(self):
        data = {"events": [{"tStartMs": 0, "dDurationMs": 2000, "segs": [
            {"utf8": "hello"}, {"utf8": " world", "tOffsetMs": 700}]}]}
        lines, wordwise = y.parse_json3(data)
        self.assertTrue(wordwise)
        self.assertEqual([(s, round(t, 2)) for s, t in lines[0]], [("hello", 0.0), ("world", 0.7)])

    def test_place_two_per_beat(self):
        # 120 BPM: beats are 0.5 s; one syllable on each beat and one on each "and"
        syls = [(c, 0.25 * i) for i, c in enumerate("一二三四五六七八")]
        beats, start_bar, crowded, error = y.place(syls, 0.0, 120)
        self.assertEqual((start_bar, crowded), (0, 0))
        self.assertEqual([len(b["slots"]) for b in beats[:4]], [2, 2, 2, 2])
        self.assertEqual("".join(s["t"] for b in beats for s in b["slots"] if s), "一二三四五六七八")

    def test_place_starts_at_bar_and_keeps_order(self):
        syls = [("甲", 4.1), ("乙", 4.1), ("丙", 4.1), ("丁", 4.6)]      # three at the same moment
        beats, start_bar, crowded, _ = y.place(syls, 0.0, 120)
        self.assertEqual(start_bar, 2)
        self.assertEqual(crowded, 2)
        self.assertEqual("".join(s["t"] for b in beats for s in b["slots"] if s), "甲乙丙丁")

    def test_overlapping_lines_become_over(self):
        # two lines sung together over beats 0-1 (120 BPM), then one alone
        data = {"events": [
            {"tStartMs": 0, "dDurationMs": 1000, "segs": [{"utf8": "甲乙"}]},
            {"tStartMs": 0, "dDurationMs": 1000, "segs": [{"utf8": "丙丁"}]},
            {"tStartMs": 2000, "dDurationMs": 1000, "segs": [{"utf8": "戊己"}]}]}
        lines, _ = y.parse_json3(data)
        self.assertEqual(len(y.layers_of(lines)), 2)
        beats, start_bar, crowded, _, doubled = y.place_lines(lines, 0.0, 120)
        self.assertEqual((crowded, doubled), (0, 2))
        word = lambda slots: "".join(s["t"] for s in slots if s)
        self.assertEqual(word(beats[0]["slots"]) + word(beats[1]["slots"]), "甲乙")
        self.assertEqual(word(beats[0]["over"][0]["slots"]) + word(beats[1]["over"][0]["slots"]), "丙丁")
        self.assertNotIn("over", beats[4])
        self.assertEqual(word(beats[4]["slots"]) + word(beats[5]["slots"]), "戊己")

    def test_small_overlap_is_not_two_voices(self):
        data = {"events": [
            {"tStartMs": 0, "dDurationMs": 1100, "segs": [{"utf8": "甲乙"}]},
            {"tStartMs": 1000, "dDurationMs": 1000, "segs": [{"utf8": "丙丁"}]}]}
        lines, _ = y.parse_json3(data)
        self.assertEqual(len(y.layers_of(lines)), 1)
        self.assertEqual(lines[0].end, 1.0)

    def test_fold_offset(self):
        offset, bar = y.fold_offset(1.9, 120, 0)
        self.assertAlmostEqual(offset, -0.1)
        self.assertEqual(bar, 1)


if __name__ == "__main__":
    unittest.main()
