import pathlib, time, main
src = pathlib.Path("tmp/sep_test.wav")
import subprocess, imageio_ffmpeg
ff = imageio_ffmpeg.get_ffmpeg_exe()
subprocess.run([ff, "-y", "-i", "tmp/moonlight3_orig.wav", "-t", "20", "-ac", "1", "-ar", "44100", str(src)],
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
t = time.time()
out = main.separate_instrumental(src, pathlib.Path("tmp"))
print("out", out, "exists", out.exists(), "sec", round(time.time()-t,1))
import soundfile as sf
d, sr = sf.read(str(out))
print("len", round(len(d)/sr,1), "sr", sr)
