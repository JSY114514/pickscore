# -*- coding: utf-8 -*-
import pathlib, time, main
t = time.time()
r = main.transcribe(pathlib.Path("tmp/sep_test.wav"), title="简谱测试", engine="piano")
print("notes", len(r["notes"]), "timeSig", r["timeSig"], "key", r["keyName"], "sec", round(time.time()-t,1))
print("jianpu KB", round(len(r["jianpuSvg"] or "")/1024, 1))
open("tmp/test_jianpu.svg","w",encoding="utf-8").write(r["jianpuSvg"] or "")
