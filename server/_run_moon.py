import pathlib, main, time, json
t = time.time()
r = main.transcribe(pathlib.Path("tmp/moonlight3.wav"), title="月光三", engine="piano")
print("elapsed", round(time.time()-t,1))
print("notes", len(r["notes"]), "bpm", r["bpm"], "bars", round(r["totalUnits"]/16,1),
      "key", r["keyName"], "pedals", r["pedalCount"], "xml", len(r["musicxml"] or ""))
open("tmp/moonlight3.abc","w",encoding="utf-8").write(r["abc"])
open("tmp/moonlight3_out.musicxml","w",encoding="utf-8").write(r["musicxml"] or "")
json.dump({"notes": r["notes"], "bpm": r["bpm"], "tempoMap": r["tempoMap"],
           "keyName": r["keyName"], "pedalCount": r["pedalCount"],
           "pedals": r.get("pedals", [])},
          open("tmp/moonlight3_q.json","w"))
