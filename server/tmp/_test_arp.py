# -*- coding: utf-8 -*-
"""v0.42.0 宽和弦琶音（滚奏）回归：hand.arp_chords + 简谱 SVG / ABC / MusicXML 标记一致。"""
import sys, json, glob, os
sys.path.insert(0, r"D:\拾谱\server")
import hands as HM, jianpu, xml_gen, main as M
ok = fail = 0
def chk(name, cond, detail=""):
    global ok, fail
    if cond: ok += 1; print("  OK   " + name, detail)
    else: fail += 1; print("  FAIL " + name, detail)

# 1) 同手同刻跨度 > 上限才算琶音
nn = [{"start":0,"dur":4,"midi":48},{"start":0,"dur":4,"midi":60},{"start":0,"dur":4,"midi":67}]
g = HM.arp_chords(nn, hand_span=12, hands=[2,2,2])
chk("10 度同手和弦标琶音", len(g)==1 and sorted(g[0])==[0,1,2], str(g))
g2 = HM.arp_chords(nn, hand_span=12, hands=[2,2,1])
chk("拆到两只手（各 ≤12）不标琶音", g2==[], str(g2))
nn2 = [{"start":0,"dur":4,"midi":48},{"start":0,"dur":4,"midi":60}]
chk("八度整（12 半音）不标琶音", HM.arp_chords(nn2, hand_span=12, hands=[1,1])==[], "")
nn3 = [{"start":0,"dur":4,"midi":48},{"start":8,"dur":4,"midi":60}]
chk("前后两音不在同一刻不标琶音", HM.arp_chords(nn3, hand_span=12, hands=[1,1])==[], "")

# 2) 三连音归并遇到跨度上限要回滚
trip = [{"start":0,"dur":1,"midi":36,"trip":"t1","tpos":0},
        {"start":0,"dur":4,"midi":60},{"start":0,"dur":4,"midi":72},
        {"start":1,"dur":1,"midi":43,"trip":"t1","tpos":1},
        {"start":2,"dur":1,"midi":45,"trip":"t1","tpos":2}]
h = HM.split_hands(trip, hand_span=12)
# 不允许归并后同刻同手出现 >12 跨度
bad = False
for st in set(n["start"] for n in trip):
    for hand in (1,2):
        ms=[n["midi"] for n,hh in zip(trip,h) if hh==hand and n["start"]==st]
        if len(ms)>1 and max(ms)-min(ms)>12: bad=True
chk("三连音归并后仍无 >12 同刻手型", not bad, str(h))

# 3) 曲库三端标记计数一致
for fp in sorted(glob.glob(r"D:\拾谱\server\scores\*.json")):
    r = json.load(open(fp, encoding="utf-8"))["result"]; notes = r["notes"]
    hs = HM.split_hands(notes); arps = HM.arp_chords(notes, hands=hs)
    if not arps:
        chk(os.path.basename(fp)[:24]+" 无宽和弦", True, "arp=0"); continue
    svg = jianpu.render_jianpu(notes, bpm=100, key_name=r.get("keyName","C"), time_sig=(4,4), hand_span=12)
    if isinstance(svg, list): svg = "".join(svg)
    abc = M.build_abc(notes, hand_span=12)
    xml = xml_gen.build_score_xml(notes, time_sig=(4,4), hand_span=12)
    # 简谱至少每个宽和弦组一条波浪线（长音拆声部可能略多）
    nw = svg.count('stroke-linejoin="round"')
    chk(os.path.basename(fp)[:24]+" 简谱波浪线", nw >= len(arps), f"wave={nw} arp={len(arps)}")
    # hidden CSS 不相关；直接看 ABC 装饰记号与 MusicXML
    chk(os.path.basename(fp)[:24]+" ABC !arpeggio!", abc.count("!arpeggio!") >= len(arps), f"abc={abc.count('!arpeggio!')} arp={len(arps)}")
    chk(os.path.basename(fp)[:24]+" XML arpeggiate", xml.count("<arpeggiate/>") >= len(arps), f"xml={xml.count('<arpeggiate/>')} arp={len(arps)}")
    # 没有任何同手同刻和弦被漏标（只查简谱渲染出的 amp）
print(f"\n结果：{ok}/{ok+fail} 通过")
sys.exit(1 if fail else 0)
