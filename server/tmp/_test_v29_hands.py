# -*- coding: utf-8 -*-
"""v0.29.0 左右手：手型跨度可选 + 手动锁定 fixHand 单元测试。"""
import sys

sys.path.insert(0, r"D:\拾谱\server")
import hands as HM  # noqa: E402
import jianpu as JI  # noqa: E402
import main as M  # noqa: E402

FAIL = []


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + str(extra) if extra != "" else ""))
    if not cond:
        FAIL.append(name)


def notes_of(pairs):
    return [{"start": st, "dur": d, "midi": m} for st, d, m in pairs]


print("===== 1. 手型跨度可调（v0.34.1 起默认 / 上限 = 12 半音，一个八度） =====")
ns = notes_of([(0, 8, 38), (0, 8, 54)])       # 跨 16 半音：任何合法手型都必须拆
ck("默认 span=12：16 半音双音拆手", HM.split_hands(ns) == [2, 1], HM.split_hands(ns))
ck("span=16 / 18 被上限夹回 12：仍然拆手", HM.split_hands(ns, 16) == [2, 1] and HM.split_hands(ns, 18) == [2, 1],
   (HM.split_hands(ns, 16), HM.split_hands(ns, 18)))
ns12 = notes_of([(0, 8, 38), (0, 8, 50)])     # 跨 12 半音（一个八度）：v0.41.0 舒服跨度 8 半音，默认拆手
ck("12 半音八度双音默认拆手（舒服跨度 8）", HM.split_hands(ns12) == [2, 1], HM.split_hands(ns12))
ck("span=10：12 半音双音仍拆手", HM.split_hands(ns12, 10) == [2, 1], HM.split_hands(ns12, 10))
ns8 = notes_of([(0, 4, 62), (0, 4, 70)])      # 6 度（8 半音）：span=12 同手，span=8 拆
ck("span 参数生效：8 半音双音 span=12 同手 / span=8 拆手", HM.split_hands(ns8, 12) == [1, 1] and HM.split_hands(ns8, 8) == [2, 1], (HM.split_hands(ns8, 12), HM.split_hands(ns8, 8)))
ck("span 空 / 0 / 非法 → 12", HM.norm_span(0) == 12 and HM.norm_span("") == 12 and HM.norm_span("x") == 12)
ck("span 越界夹到 8..12", HM.norm_span(2) == 8 and HM.norm_span(99) == 12)
# 默认 14 的四曲谱库输出不变（与已有 _test_hand_span.py 同口径）
import json, glob, hashlib  # noqa: E402
for fp in sorted(glob.glob(r"D:\拾谱\server\scores\*.json")):
    d = json.load(open(fp, encoding="utf-8"))
    rr = d.get("result") or {}
    nn = rr.get("notes") or []
    if not nn:
        continue
    h0 = HM.split_hands(nn)
    h14 = HM.split_hands(nn, 14)
    ck("库条目默认仍一致 " + d.get("id", ""), h0 == h14 and len(h0) == len(nn))

print("===== 2. 手动锁定 fixHand =====")
ck("高音锁定左手：自动也尊重", HM.split_hands([{"start": 0, "dur": 4, "midi": 70, "fixHand": 2}]) == [2])
ck("低音锁定右手：自动也尊重", HM.split_hands([{"start": 0, "dur": 4, "midi": 45, "fixHand": 1}]) == [1])
ck("fixHand=0 / 非法值等于自动", HM.split_hands([{"start": 0, "dur": 4, "midi": 70, "fixHand": 0}]) == [1]
   and HM.split_hands([{"start": 0, "dur": 4, "midi": 70, "fixHand": 9}]) == [1])
# 手动锁定的音仍参与跨度约束：50 锁左 + 70 自由，跨 20，70 应去右手
h = HM.split_hands([{"start": 0, "dur": 4, "midi": 50, "fixHand": 2}, {"start": 0, "dur": 4, "midi": 70}])
ck("锁定音参与跨度：50 左锁 + 70 自由 → 70 右", h == [2, 1], h)
# 三连音整组同手不能覆盖手动锁定
ns4 = [
    {"start": 0, "dur": 1, "midi": 62, "trip": 7},
    {"start": 1, "dur": 1, "midi": 40, "trip": 7, "fixHand": 1},
    {"start": 2, "dur": 1, "midi": 64, "trip": 7},
]
h4 = HM.split_hands(ns4)
ck("三连音手动锁定不被整组规则覆盖", h4[1] == 1 and h4[0] == h4[2] == 1, h4)
# 无锁定时三连音整组不变
ns5 = [dict(x) for x in ns4]
del ns5[1]["fixHand"]
h5 = HM.split_hands(ns5)
ck("无锁三连音仍整组同手", len(set(h5)) == 1, h5)

print("===== 3. 后端链路：ABC / 简谱 / MusicXML 都尊重 fixHand 与 handSpan =====")
n1 = [{"start": 0, "dur": 4, "midi": 70, "vel": 80}]
n1l = [{"start": 0, "dur": 4, "midi": 70, "vel": 80, "fixHand": 2}]
a1, _ = M.build_abc(n1, title="t", trace=True)
a2, m2 = M.build_abc(n1l, title="t", trace=True)
ck("fixHand 改变 ABC（右手声部 → 左手声部）", a1 != a2)
tok2 = [t for t in m2["tokens"] if 0 in t["n"]]
ck("fixHand=2 音落在 V:2（左手声部）", bool(tok2) and tok2[0]["v"] == 2, tok2)
n2 = [{"start": 0, "dur": 4, "midi": 50, "vel": 80}, {"start": 0, "dur": 4, "midi": 70, "vel": 80}]
n2l = [{"start": 0, "dur": 4, "midi": 50, "vel": 80}, {"start": 0, "dur": 4, "midi": 70, "vel": 80, "fixHand": 2}]
svg1 = JI.render_jianpu(n2, bpm=100, sub=4, hand="both")
svg2 = JI.render_jianpu(n2l, bpm=100, sub=4, hand="both")
ck("fixHand 改变简谱", svg1 != svg2)
try:
    x1 = M.build_musicxml(n1, 100, None, sub=4)
    x2 = M.build_musicxml(n1l, 100, None, sub=4)
    ck("fixHand 改变 MusicXML", bool(x1) and bool(x2) and x1 != x2)
except Exception as e:
    ck("fixHand 改变 MusicXML", False, repr(e))
a8, _ = M.build_abc(notes_of([(0, 4, 62), (0, 4, 70)]), title="t", trace=True, hand_span=8)
a12, _ = M.build_abc(notes_of([(0, 4, 62), (0, 4, 70)]), title="t", trace=True, hand_span=12)
ck("hand_span 传到 ABC（8 / 12 结果不同）", a8 != a12)

print("\n结果：" + ("全部通过" if not FAIL else ("失败 " + str(len(FAIL)) + " 项")))
sys.exit(1 if FAIL else 0)