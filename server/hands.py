# -*- coding: utf-8 -*-
"""左右手判据 —— 全站唯一一份（v0.21.0）。

以前三处各写各的：`main.hand_of`（五线谱 ABC / MusicXML 用）、
`jianpu.render_jianpu` 里内联的一份（简谱用）、前端 `e.midi >= 58`（试听音量用）。
三套在 55–61 这段边界音上判得不一样 —— 用户那份 1400 音里有 12 个音两只手
归属不同。以前只是「五线谱和简谱长得略不一样」；做了左右手分谱以后，
「右手分谱」在五线谱和简谱里音符数就对不上了，必须统一。

规则（沿用 v0.8.0 起五线谱那一套）：
  · ≥ 62（D4 及以上）→ 右手
  · ≤ 54（升 F3 及以下）→ 左手
  · 55–61 边界区：跟随上一个音的归属；全曲第一个音按 58（降 B3）分
  · 同一时刻起音的音各自判（不跟上一个），否则「左手 C3 + 右手 C4」这种
    八度齐奏会把 C4 带进左手，右手那一拍变空白休止
  · 同一组三连音必须落在同一只手，否则分到两只手后谁都标不出「3」
"""

HAND_SPLIT = 58


def hand_of(midi, prev=None):
    """单个音分左右手：1 = 右手，2 = 左手。prev 是上一个音的归属。"""
    if midi >= 62:
        return 1
    if midi <= 54:
        return 2
    return prev or (1 if midi >= HAND_SPLIT else 2)


def split_hands(notes):
    """整首 notes → 与 notes 等长的列表（1 = 右，2 = 左，按原下标）。

    三连音成组判：一组里少数服从多数（平票归右），整组改写。
    """
    hs = [0] * len(notes)
    order = sorted(range(len(notes)), key=lambda i: (notes[i]["start"], notes[i]["midi"]))
    prev, prev_st = None, None
    for i in order:
        n = notes[i]
        st = n["start"]
        p = prev if st != prev_st else None
        prev = hand_of(n["midi"], p)
        prev_st = st
        hs[i] = prev
    tg = {}
    for i, n in enumerate(notes):
        if n.get("trip"):
            tg.setdefault(n["trip"], []).append(i)
    for grp in tg.values():
        vals = [hs[i] for i in grp]
        if len(set(vals)) > 1:
            win = 1 if vals.count(1) * 2 >= len(vals) else 2
            for i in grp:
                hs[i] = win
    return hs