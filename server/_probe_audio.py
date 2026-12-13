import numpy as np, soundfile as sf
for f in ["tmp/moonlight3.wav","tmp/moonlight3_orig.wav"]:
    x, sr = sf.read(f, dtype="float32", always_2d=True)
    m = x.mean(1)
    head = m[:int(sr*1.0)]
    # 找最安静的一段（音符之间）
    win = int(sr*0.05); n = len(m)//win
    e = np.array([np.sqrt((m[i*win:(i+1)*win]**2).mean()) for i in range(n)])
    print(f, "sr", sr, "ch", x.shape[1], "dur", round(len(m)/sr,1))
    print("   开头1s RMS %.6f  峰值 %.3f" % (np.sqrt((head**2).mean()), np.abs(m).max()))
    print("   能量最低5%%的中位数 %.6f  最高 %.4f" % (np.percentile(e,5), np.percentile(e,99.5)))
