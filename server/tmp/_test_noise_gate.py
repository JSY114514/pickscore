import sys
sys.path.insert(0, r"D:\拾谱\server")
import importlib.util
spec = importlib.util.spec_from_file_location("m", r"D:\拾谱\server\main.py")
m = importlib.util.module_from_spec(spec)
sys.modules["m"] = m
spec.loader.exec_module(m)

def n(s, e, v=80, midi=60):
    return {"s": s, "e": e, "midi": midi, "vel": v}

cases = [
    ("正常四分音",         n(0.0, 0.5),         True),
    ("正常八分音",         n(0.0, 0.25),        True),
    ("正常断奏 60ms",      n(0.0, 0.06),        True),
    ("快断奏 50ms 力度90", n(0.0, 0.05, 90),    True),
    ("爆音 15ms 很响",     n(0.0, 0.015, 127),  False),
    ("爆音 20ms",          n(0.0, 0.020, 100),  False),
    ("弱短 35ms 力度20",   n(0.0, 0.035, 20),   False),
    ("短但响 35ms 力度100", n(0.0, 0.035, 100), True),
    ("短且中 40ms 力度44", n(0.0, 0.040, 44),   False),
    ("短且中 40ms 力度46", n(0.0, 0.040, 46),   True),
]
fail = 0
for name, note, want in cases:
    got = len(m._gate_noise([note])) == 1
    ok = got == want
    if not ok: fail += 1
    print(("  OK   " if ok else "  FAIL ") + name + "  期望%s 实际%s" % ("留" if want else "丢", "留" if got else "丢"))
print("")
print("FAIL %d / %d" % (fail, len(cases)))
sys.exit(1 if fail else 0)
