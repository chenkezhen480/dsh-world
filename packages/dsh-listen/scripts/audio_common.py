# -*- coding: utf-8 -*-
"""本地音频读取及量值口径；不联网、不改源文件。"""
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

import librosa
import numpy as np

SR, HOP = 22050, 512
BANDS = ((0, 250), (250, 4000), (4000, float("inf")))

def local_file(value):
    p = Path(value).expanduser().resolve()
    if not p.is_file():
        raise ValueError(f"找不到本地文件：{p}")
    if p.suffix.lower() == ".ncm":
        raise ValueError("NCM 请先用已有解码工具得到本地音频，再交给听歌插件。")
    return p

def interval(start=None, end=None):
    a = 0.0 if start is None else float(start)
    b = None if end is None else float(end)
    if not math.isfinite(a) or a < 0 or (b is not None and (not math.isfinite(b) or b <= a)):
        raise ValueError("时间范围必须是有限数，且 0 <= start < end。")
    return a, b

def load_audio(path, start=None, end=None):
    p = local_file(path)
    a, b = interval(start, end)
    try:
        y, sr = librosa.load(str(p), sr=SR, mono=True, offset=a, duration=None if b is None else b-a)
    except Exception as original:
        ff = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg")
        if not ff:
            raise RuntimeError(f"音频无法读取，且没有找到 ffmpeg：{original}") from original
        with tempfile.TemporaryDirectory(prefix="dsh-listen-") as temp:
            wav = str(Path(temp) / "decoded.wav")
            cmd = [ff, "-nostdin", "-v", "error", "-y", "-i", str(p)]
            if a:
                cmd += ["-ss", str(a)]
            if b is not None:
                cmd += ["-t", str(b-a)]
            cmd += ["-vn", "-ac", "1", "-ar", str(SR), "-c:a", "pcm_s16le", wav]
            subprocess.run(cmd, check=True, capture_output=True, timeout=300)
            y, sr = librosa.load(wav, sr=SR, mono=True)
    if len(y) < 2048:
        raise ValueError("音频有效片段不足 0.1 秒，无法分析。")
    if b is not None and len(y)/sr + 0.05 < b-a:
        raise ValueError("分析区间超出音频时长。")
    return y, sr

def band_power(y, sr=SR):
    power = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP)) ** 2
    f = librosa.fft_frequencies(sr=sr, n_fft=2048)
    sums = [float(power[(f >= a) & (f < b)].sum()) for a,b in BANDS]
    total = sum(sums)
    return [100*v/total if total > 0 else 0.0 for v in sums]

def rms_db(y):
    rms = float(librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0].mean())
    return float(20*np.log10(max(rms, 1e-9)))
