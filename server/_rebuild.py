# -*- coding: utf-8 -*-
import json, pathlib, main
from music21 import converter, stream

q = json.load(open("tmp/moonlight3_q.json"))
notes = [{"start": n["start"], "dur": n["dur"], "midi": n["midi"]} for n in q["notes"]]
xml = main.build_musicxml(notes, q["bpm"], pathlib.Path("tmp/_rebuild"),
                          q.get("pedals") or [], two_staff=True, fifths=4)
open("tmp/moonlight3_out.musicxml", "w", encoding="utf-8").write(xml)
print("xml MB", round(len(xml) / 1048576, 2),
      "start", xml.count('pedal type="start"'),
      "stop", xml.count('pedal type="stop"'),
      "metronome", xml.count("<metronome"))

s = converter.parse("tmp/moonlight3_out.musicxml")
ps = list(s.parts)
print("parts", [type(p).__name__ for p in ps],
      "meas", len(ps[0].getElementsByClass(stream.Measure)))
for p in ps:
    for m in list(p.getElementsByClass(stream.Measure))[32:]:
        p.remove(m)
s.write("musicxml", fp="tmp/demo_grand.musicxml")
demo_path = pathlib.Path("tmp/demo_grand.musicxml")
demo_path.write_text(main.dedupe_tempo(demo_path.read_text(encoding="utf-8")), encoding="utf-8")
print("demo KB", round(demo_path.stat().st_size / 1024))