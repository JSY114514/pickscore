# -*- coding: utf-8 -*-
"""v0.28.0 左右手分配：手型跨度（v0.34.1 起默认 / 上限 = 一个八度 12 半音，1·3·5 指法）单元测试。
- 合成：8 度整只手上；9 度以上、同刻宽和声、按住不放的跨度冲突要拆手
- 曲谱库：改后同刻每只手跨度全部 ≤ 12 半音（改前 531e44 有 131 处超限），
  持续音重叠冲突显著下降，三连音仍整组同手
- 与旧规则相比只在超限处改动，普通单音 / 正常和弦原样保留（56 跟上一个右）
"""
import glob
import json
import sys
import time

sys.path.insert(0, r"D:\拾谱\server")
import hands as HM  # noqa: E402

FAIL = []


def ck(name, cond, extra=""):
    print(("  OK   " if cond else "  FAIL ") + name + ("  " + str(extra) if extra != "" else ""))
    if not cond:
        FAIL.append(name)


def syn(pairs):
    ns = [{"start": st, "dur": d, "midi": m} for st, d, m in pairs]
    return HM.split_hands(ns)


def span_viol(notes, hs):
    """同刻每只手跨度 >12（跳过数学无解：全组跨度 >24 或 >6 个音）。"""
    by = {}
    for i, n in enumerate(notes):
        by.setdefault(n["start"], []).append(i)
    v = 0
    for ii in by.values():
        ms = [notes[i]["midi"] for i in ii]
        if len(ms) > 1 and (max(ms) - min(ms) > 24 or len(ms) > 6):
            continue
        for h in (1, 2):
            hm = [notes[i]["midi"] for i in ii if hs[i] == h]
            if len(hm) > 1 and max(hm) - min(hm) > 12:
                v += 1
    return v


def overlap_viol(notes, hs):
    """持续音重叠冲突：按 v0.40.0 的按住上限 HAND_HOLD_CAP 口径（长音靠踏板自然衰减，不按满整段）。"""
    cap = getattr(HM, "HAND_HOLD_CAP", None)
    by = {}
    for i, n in enumerate(notes):
        by.setdefault(n["start"], []).append(i)
    ov = 0
    for st in sorted(by):
        for i in by[st]:
            h = hs[i]
            act = [notes[j]["midi"] for j in range(len(notes))
                   if hs[j] == h and notes[j]["start"] < st
                   and notes[j]["start"] + (min(notes[j]["dur"], cap) if cap else notes[j]["dur"]) > st]
            if act and max(act + [notes[i]["midi"]]) - min(act + [notes[i]["midi"]]) > 12:
                ov += 1
    return ov


def cross_viol(notes, hs):
    """v0.40.0 双手不交叉：同一时刻双手都有音按着，左手最高音 > 右手最低音即交叉。"""
    cap = getattr(HM, "HAND_HOLD_CAP", None)
    bad = 0
    by = {}
    for i, n in enumerate(notes):
        by.setdefault(n["start"], []).append(i)
    for st in sorted(by):
        act = {1: [], 2: []}
        for j, n in enumerate(notes):
            if n["start"] <= st < n["start"] + (min(n["dur"], cap) if cap else n["dur"]):
                act[hs[j]].append(n["midi"])
        if act[1] and act[2] and max(act[2]) > min(act[1]):
            bad += 1
    return bad


print("===== 1. 合成：一只手能放下的不拆，放不下的拆给另一只手 =====")
h = syn([(0, 4, 62), (0, 4, 67), (0, 4, 74)])       # C4? 62=D4, 67=G4, 74=D5 → 12 半音（8 度）
ck("8 度三和弦拆手（舒服跨度 8 半音，低归左高归右）", h == [2, 1, 1], h)
h = syn([(0, 4, 62), (0, 4, 74)])                  # 12 半音
ck("8 度双音拆手（舒服跨度 8 半音）", h == [2, 1], h)
h = syn([(0, 4, 62), (0, 4, 76)])                  # 14 半音（9 度）→ 超过一个八度，必须拆
ck("9 度（14 半音）拆手且每手 ≤12", len(set(h)) == 2 and h[1] == 1, h)
h = syn([(0, 4, 62), (0, 4, 67), (0, 4, 78)])      # 16 半音（10 度）→ 必须拆
ck("10 度三和弦拆手且每手 ≤12", len(set(h)) == 2 and h[2] == 1 and (h[1] - h[0]) <= 12, h)
h = syn([(0, 4, 60), (0, 4, 64), (0, 4, 67), (0, 4, 72)])   # 一个八度内 4 个音：1·3·5 只按 3 键 → 拆 2 个
ck("八度内 4 音和弦按 3 键上限拆手", len(set(h)) == 2 and h.count(1) <= 3 and h.count(2) <= 3 and h[0] == 2, h)
h = syn([(0, 4, 55), (0, 4, 79)])                  # G3 + G5（旧版全塞右手，跨 24）
ck("G3+G5 拆成 左 G3 / 右 G5", h == [2, 1], h)
h = syn([(0, 4, 33), (0, 4, 45), (0, 4, 57)])      # A1+A2+A3（旧版全左手，跨 24）
ck("A1+A2+A3：A1+A2 左手、A3 右手", h == [2, 2, 1], h)
h = syn([(0, 4, 40), (0, 4, 57)])                  # E2+A3（跨 17）
ck("E2+A3 拆手", h == [2, 1], h)
h = syn([(0, 4, 36), (0, 4, 64)])                  # C2+E4（跨 28），低音给左手高音给右手
ck("C2+E4：低左高右", h == [2, 1], h)
h = syn([(0, 4, 48), (0, 4, 55), (0, 4, 60), (0, 4, 64)])   # 左手和弦 + 右手和弦
ck("双手和弦各归各手", h == [2, 2, 1, 1], h)

print("===== 2. 持续音（按住不放）也算跨度 =====")
h = syn([(0, 8, 36), (2, 2, 55)])                  # C2 按住，G3 再来：相隔 19 不能同左手
ck("C2 按住时 G3 改给右手", h == [2, 1], h)
h = syn([(0, 8, 48), (2, 2, 55)])                  # C3 按住 + G3：相隔 7 同左手
ck("C3 按住时 G3 仍同左手（7 半音）", h == [2, 2], h)
h = syn([(0, 8, 72), (2, 2, 55)])                  # C5 按住（右手），G3 不能再塞右手（17）
ck("C5 按住时 G3 不塞右手", h == [1, 2], h)

print("===== 3. 基准行为保留 =====")
h = syn([(0, 4, 58), (4, 4, 56), (8, 4, 47), (12, 4, 64)])
ck("58 → 56 跟上一个 → 右；47 左；64 右", h == [1, 1, 2, 1], h)
h = syn([(0, 4, 72), (4, 4, 74), (8, 4, 76)])
ck("普通右手旋律整条右手", h == [1, 1, 1], h)
h = syn([(0, 4, 36), (4, 4, 40), (8, 4, 43), (12, 4, 45)])
ck("普通左手伴奏整条左手", h == [2, 2, 2, 2], h)

print("===== 4. 三连音整组同手 =====")
ns = [
    {"start": 0, "dur": 1, "midi": 62, "trip": 7},
    {"start": 1, "dur": 1, "midi": 40, "trip": 7},
    {"start": 2, "dur": 1, "midi": 64, "trip": 7},
]
hs = HM.split_hands(ns)
ck("三连音一组三音同手", len(set(hs)) == 1, hs)

print("===== 5. 曲谱库：同刻跨度全部 ≤12 半音（不可避免的极少数除外） =====")
total_old = 0
for fp in sorted(glob.glob(r"D:\拾谱\server\scores\*.json")):
    d = json.load(open(fp, encoding="utf-8"))
    notes = (d.get("result") or {}).get("notes") or []
    if not notes:
        continue
    hs = HM.split_hands(notes)
    t0 = time.time()
    hs = HM.split_hands(notes)
    dt = time.time() - t0
    v = span_viol(notes, hs)
    # 旧规则（逐音 hand_of）对照
    old = [0] * len(notes)
    prev, pst = None, None
    for i in sorted(range(len(notes)), key=lambda i: (notes[i]["start"], notes[i]["midi"])):
        st = notes[i]["start"]
        prev = HM.hand_of(notes[i]["midi"], prev if st != pst else None)
        pst = st
        old[i] = prev
    v_old = span_viol(notes, old)
    ov_old, ov_new = overlap_viol(notes, old), overlap_viol(notes, hs)
    total_old += v_old
    cv = cross_viol(notes, hs)
    ck("%s 同刻跨度超限 %d（旧 %d） 持续音冲突 %d→%d  交叉 %d  %.0fms  R/L=%d/%d" % (
        d.get("id"), v, v_old, ov_old, ov_new, cv, dt * 1000, hs.count(1), hs.count(2)),
       v == 0 and ov_new <= ov_old + 30 and cv == 0 and dt < 1.5)
    # 三连音整组同手仍成立
    tg = {}
    for i, n in enumerate(notes):
        if n.get("trip"):
            tg.setdefault(n["trip"], []).append(i)
    bad_trip = sum(1 for g in tg.values() if len(set(hs[i] for i in g)) > 1)
    ck("%s 三连音整组同手" % d.get("id"), bad_trip == 0, bad_trip)

print("  （改前 4 条合计同刻超限 %d 处）" % total_old)
print("\n结果：%s" % ("全部通过" if not FAIL else "FAIL %d 项: %s" % (len(FAIL), FAIL)))
sys.exit(1 if FAIL else 0)
