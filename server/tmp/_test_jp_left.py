# -*- coding: utf-8 -*-
"""简谱左手开关：用用户那份 1400 音（564 个左手音）验「只排右手」。"""
import io
import json
import sys

sys.path.insert(0, r"D:\拾谱\server")
import jianpu as JI  # noqa: E402

notes = json.load(io.open(r"D:\拾谱\server\tmp\midi_bad\user_notes8.json", encoding="utf-8"))
kw = dict(bpm=100, key_name="Eb", time_sig=(4, 4), width=1120, title="左手开关", sub=8)

a = JI.render_jianpu(notes, two_staff=True, **kw)
b = JI.render_jianpu(notes, two_staff=False, **kw)
a = "".join(a) if isinstance(a, list) else a
b = "".join(b) if isinstance(b, list) else b

def cnt(svg, ch):
    return svg.count(">" + ch + "<")

print("双声部 %d 字节 / 只右手 %d 字节（占 %.0f%%）" % (len(a), len(b), 100.0 * len(b) / len(a)))
print("数字 1 : %d -> %d" % (cnt(a, "1"), cnt(b, "1")))
print("休止 0 : %d -> %d" % (cnt(a, "0"), cnt(b, "0")))
print("OK   只右手更短" if len(b) < len(a) else "FAIL 只右手没变短")
io.open(r"D:\拾谱\server\tmp\midi_png\jp_both.svg", "w", encoding="utf-8").write(a)
io.open(r"D:\拾谱\server\tmp\midi_png\jp_right_only.svg", "w", encoding="utf-8").write(b)
print("已写 jp_both.svg / jp_right_only.svg")