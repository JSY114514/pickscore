# -*- coding: utf-8 -*-
import json, jianpu
q = json.load(open("tmp/moonlight3_q.json"))
notes = [{"start": n["start"], "dur": n["dur"], "midi": n["midi"], "vel": n.get("vel", 80)} for n in q["notes"]]
print("bars span", max(n["start"]+n["dur"] for n in notes)//16)
svg = jianpu.render_jianpu(notes[:700], q["bpm"], q["keyName"], (4, 4), 1120, "月光三 · 版式检查")
open("tmp/test_jianpu.svg","w",encoding="utf-8").write(svg)
print("svg bytes", len(svg))
