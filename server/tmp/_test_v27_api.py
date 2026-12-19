# -*- coding: utf-8 -*-
"""v0.27.0 API 测试：每行固定小节数（/api/rebuild 与 /api/jianpu-print）。"""
import json, re, sys, requests
B = "http://127.0.0.1:8000"
d = json.load(open(r"D:\拾谱\server\scores\20261218-123020-ba20ba.json", encoding="utf-8"))
r = d["result"]
ok = bad = 0
def chk(name, cond, extra=None):
    global ok, bad
    if cond: ok += 1; print("  PASS", name)
    else: bad += 1; print("  FAIL", name, extra if extra is not None else "")

base = dict(notes=r["notes"], bpm=d["bpm"], keyName=d["keyName"], keyFifths=(r.get("keyFifths") if isinstance(r.get("keyFifths"), int) else (d.get("keyFifths") if isinstance(d.get("keyFifths"), int) else 0)),
            timeSig=r["timeSig"], title=d["title"], chords=r.get("chords") or [],
            tempoMarks=r.get("tempoMarks") or {}, gridSubdiv=r.get("gridSubdiv", 4), hand="both")
def lines_of(svg):
    return len(re.findall(r'font-size="10\.5"[^>]*>\(\d+\)</text>', svg))
def max_digit_x(svg):
    xs = [float(x) for x in re.findall(r'<text x="([\d.]+)" y="[\d.]+" font-size="20"', svg)]
    return max(xs) if xs else 0
a = requests.post(B + "/api/rebuild", json=dict(base, barsPerLine=0), timeout=60).json()
b = requests.post(B + "/api/rebuild", json=dict(base, barsPerLine=4), timeout=60).json()
c = requests.post(B + "/api/rebuild", json=dict(base, barsPerLine=8), timeout=60).json()
chk("rebuild 返回 barsPerLine", a.get("barsPerLine") == 0 and b.get("barsPerLine") == 4 and c.get("barsPerLine") == 8, (a.get("barsPerLine"), b.get("barsPerLine"), c.get("barsPerLine")))
chk("每行 4 小节：行数变多", lines_of(b["jianpuSvg"]) > lines_of(a["jianpuSvg"]), (lines_of(a["jianpuSvg"]), lines_of(b["jianpuSvg"])))
chk("每行 8 小节：行数变少", lines_of(c["jianpuSvg"]) < lines_of(b["jianpuSvg"]), (lines_of(b["jianpuSvg"]), lines_of(c["jianpuSvg"])))
chk("固定分行不冲出右版心（≤1090）", max_digit_x(b["jianpuSvg"]) <= 1090 and max_digit_x(c["jianpuSvg"]) <= 1090, (max_digit_x(b["jianpuSvg"]), max_digit_x(c["jianpuSvg"])))
chk("ABC 不受影响", a["abc"] == b["abc"] == c["abc"])
p = requests.post(B + "/api/jianpu-print", json=dict(base, barsPerLine=4, width=1120), timeout=60)
chk("jianpu-print 接受 barsPerLine", p.status_code == 200 and "每行" not in p.text and p.text.count('class="page"') >= 1, p.status_code)
p0 = requests.post(B + "/api/jianpu-print", json=dict(base, barsPerLine=0, width=1120), timeout=60)
chk("打印：每行4小节比自动行数多（同页高下页数≥）", p.text.count('class="page"') >= p0.text.count('class="page"'), (p.text.count('class="page"'), p0.text.count('class="page"')))
print("\n结果：%d/%d 通过" % (ok, ok + bad))
sys.exit(1 if bad else 0)

