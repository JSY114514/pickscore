# -*- coding: utf-8 -*-
import json, jianpu
q = json.load(open("tmp/moonlight3_q.json"))
notes = [{"start": n["start"], "dur": n["dur"], "midi": n["midi"]} for n in q["notes"]]
svg = jianpu.render_jianpu(notes[:600], q["bpm"], q["keyName"], (3, 4), 1120, "月光三 · 版式检查")
open("tmp/test_jianpu.svg","w",encoding="utf-8").write(svg)
import re
acc = re.findall(r'font-size="11"[^>]*>(.?[#b]?)</text>', svg)
from collections import Counter
print("变音记号", Counter(acc).most_common(5), "共", len(acc), "音", len(re.findall(r'font-size="21"', svg)))
