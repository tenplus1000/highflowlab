"""A baseline for rhyme marking without any model: look up each syllable's final with pypinyin
and compare it with the rhyme groups the writer marked in a song.

    .venv/bin/python tools/rhyme_baseline.py <song.hfl.json>

Units are members, as on the page: a run of syllables in a row that share a group is one
(multi-syllable) rhyme. A pair of members is a positive when they are in the same group, a
negative candidate when they are in different groups and their last syllables share no group.
Different groups are often the same sound used in another part of the song, so only the
same-group pairs are scored; cross-group pairs are summed up. Syllables nobody marked are left
out: not marking something is not saying it does not rhyme.

Two members are compared from their ends, position by position, as far as the shorter one goes;
positions without a reading (Latin words) are skipped.
"""

import itertools
import json
import re
import sys
from pathlib import Path

from pypinyin import Style, lazy_pinyin

HAN = re.compile(r"[㐀-鿿豈-﫿]")


def syllables(song):
    """Every syllable in order: {at: "bar.beat", t, groups, final, tone}."""
    out = []
    for i, beat in enumerate(song["beats"]):
        for tok in beat["slots"]:
            if not tok:
                continue
            r = tok.get("r")
            groups = r if isinstance(r, list) else ([] if r is None else [r])
            out.append({"at": f"{i // 4 + 1}.{i % 4 + 1}", "t": tok["t"], "groups": groups})
    # read the Han syllables a bar at a time, so words pick the right reading
    bars = {}
    for s in out:
        if HAN.search(s["t"]):
            bars.setdefault(s["at"].split(".")[0], []).append(s)
    for run in bars.values():
        text = "".join(HAN.search(s["t"]).group() for s in run)
        for s, f in zip(run, lazy_pinyin(text, style=Style.FINALS_TONE3, neutral_tone_with_five=True, strict=False)):
            m = re.match(r"([a-zü]*)(\d)?$", f.replace("v", "ü"))
            s["final"], s["tone"] = (m.group(1), m.group(2)) if m and m.group(1) else (None, None)
    return out


def members(sylls):
    """Runs of syllables in a row that share a group: {g: [[syllable, ...], ...]}."""
    groups = {}
    open_runs = {}
    for s in sylls:
        for g in list(open_runs):
            if g not in s["groups"]:
                del open_runs[g]
        for g in s["groups"]:
            if g in open_runs:
                open_runs[g].append(s)
            else:
                run = [s]
                groups.setdefault(g, []).append(run)
                open_runs[g] = run
    return groups


def core(final):
    """The final without its medial (i, u, ü): what rhymes in Mandarin (ian → an, uo → o)."""
    if final and len(final) > 1 and final[0] in "iuü" and final not in ("in", "ing", "un", "ün", "ui", "iu"):
        return final[1:]
    return final


LOOSE = {"eng": "en", "ing": "in", "ang": "an", "ong": "on", "ou": "o", "uo": "o", "e": "o"}

RULES = {
    "同韻母（含介音）": lambda a, b: a["final"] == b["final"],
    "同韻（去掉介音）": lambda a, b: core(a["final"]) == core(b["final"]),
    "同韻＋同聲調": lambda a, b: core(a["final"]) == core(b["final"]) and a["tone"] == b["tone"],
    "寬：-n/-ng、o/e/ou 算同韻": lambda a, b: LOOSE.get(core(a["final"]), core(a["final"])) == LOOSE.get(core(b["final"]), core(b["final"])),
}


def judge(rule, m1, m2):
    """True / False by the rule over the aligned positions; None when nothing can be compared."""
    seen = False
    for a, b in zip(reversed(m1), reversed(m2)):
        if not a.get("final") or not b.get("final"):
            continue
        seen = True
        if not rule(a, b):
            return False
    return True if seen else None


def name(g):
    return chr(65 + g) if g < 26 else f"#{g}"


def show(m):
    return "".join(s["t"] for s in m) + "@" + m[0]["at"] + "（" + " ".join(s.get("final") or "?" for s in m) + "）"


def main(path):
    song = json.loads(Path(path).read_text(encoding="utf-8"))
    sylls = syllables(song)
    groups = members(sylls)
    pairs = []   # (m1, m2, same, g1, g2)
    flat = [(g, m) for g, ms in sorted(groups.items()) for m in ms]
    for (g1, m1), (g2, m2) in itertools.combinations(flat, 2):
        if m1 is m2 or m1[-1] is m2[-1]:
            continue
        if g1 == g2:
            pairs.append((m1, m2, True, g1, g2))
        elif not set(m1[-1]["groups"]) & set(m2[-1]["groups"]):
            pairs.append((m1, m2, False, g1, g2))
    pos = sum(1 for p in pairs if p[2])
    print(f"{Path(path).name}：{sum(1 for s in sylls if s['groups'])} 個標過的音節，{len(groups)} 組，"
          f"{sum(len(m) for m in groups.values())} 處；配對 {len(pairs)}（押 {pos}、不押 {len(pairs) - pos}）\n")
    for g, ms in sorted(groups.items()):
        print(f"  {name(g)}：" + "、".join(show(m) for m in ms))
    print()
    # Same group: he hears these as rhyming, so the dictionary should say so too.
    # Different groups: often the same sound in another part of the song (a different chain), so
    # these are not "does not rhyme" answers; they are only summed up per pair of groups.
    same = [p for p in pairs if p[2]]
    cross = [p for p in pairs if not p[2]]
    print(f"同組的配對 {len(same)} 對：字典規則判「押」的比例")
    for label, rule in RULES.items():
        said = [judge(rule, m1, m2) for m1, m2, *_ in same]
        n = sum(1 for x in said if x is not None)
        print(f"  {label}：{sum(1 for x in said if x)}/{n}")
    rule = RULES["同韻（去掉介音）"]
    print("\n同組卻被判不押（同韻、去掉介音的規則下；耳朵比字典寬的地方）：")
    for m1, m2, _, g1, _ in same:
        if judge(rule, m1, m2) is False:
            print(f"  {name(g1)}  {show(m1)} ↔ {show(m2)}")
    print("\n不同組：字典說押的對數／全部（同一個韻分在不同段，是常見的情況）")
    by = {}
    for m1, m2, _, g1, g2 in cross:
        k = tuple(sorted((g1, g2)))
        hit, n = by.get(k, (0, 0))
        by[k] = (hit + bool(judge(rule, m1, m2)), n + 1)
    for (g1, g2), (hit, n) in sorted(by.items()):
        if hit:
            print(f"  {name(g1)}↔{name(g2)}：{hit}/{n}")


if __name__ == "__main__":
    main(sys.argv[1])
