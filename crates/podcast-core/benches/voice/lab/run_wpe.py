import sys, time, numpy as np, soundfile as sf
from scipy.signal import stft, istft
from nara_wpe.wpe import wpe_v8 as wpe
src, dst, taps, delay = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
x, sr = sf.read(src, dtype="float64")
if x.ndim > 1: x = x[:, 0]
t0 = time.time()
n, hop = 2048, 512
_, _, Y = stft(x, sr, nperseg=n, noverlap=n - hop)
Z = wpe(Y[:, None, :], taps=taps, delay=delay, iterations=3, statistics_mode="full")[:, 0, :]
_, y = istft(Z, sr, nperseg=n, noverlap=n - hop)
y = y[: len(x)]
sf.write(dst, y.astype("float32"), sr, subtype="FLOAT")
print(f"rt={len(x)/sr/(time.time()-t0):.1f}x")
