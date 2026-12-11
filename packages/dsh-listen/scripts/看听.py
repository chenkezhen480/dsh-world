# -*- coding: utf-8 -*-
"""看听：同一段音频，出两张东西
  1) 梅尔频谱图 PNG —— 「看」的那条（音色、乐器、亮暗、层次一眼能看出来）
  2) 逐秒数值表 TSV —— 「数」的那条（音量、音高、亮度、拍点）
用法：
  python 看听.py <音频> [--out 目录] [--start 秒] [--end 秒]
输出目录默认 <音频所在目录>/看听/<文件名>/
"""
import argparse
import os
import sys

import numpy as np
import librosa
from PIL import Image

SR = 22050
N_FFT = 2048
HOP = 512
N_MELS = 128

from audio_common import load_audio as load


def cmap_lut():
    """自己搭一条 inferno 味的色带，不引 matplotlib。"""
    anchors = np.array([
        [0, 0, 4], [40, 11, 84], [101, 21, 110],
        [159, 42, 99], [212, 72, 66], [245, 125, 21],
        [250, 193, 39], [252, 255, 164],
    ], dtype=np.float32)
    xs = np.linspace(0, 1, len(anchors))
    grid = np.linspace(0, 1, 256)
    lut = np.stack([np.interp(grid, xs, anchors[:, c]) for c in range(3)], axis=1)
    return lut.astype(np.uint8)


def save_spectrogram(y, sr, out_png, width_px=1600, spec_h=256, rms_h=48, tick_h=16):
    """上：梅尔谱；中：每秒响度条；下：时间刻度（每 15 秒一格）。"""
    mel = librosa.feature.melspectrogram(y=y, sr=sr, n_fft=N_FFT, hop_length=HOP, n_mels=N_MELS, fmax=8000)
    db = librosa.power_to_db(mel, ref=np.max)
    db = np.clip((db + 80.0) / 80.0, 0.0, 1.0)       # -80dB..0dB
    img = np.flipud(db)                               # 低频在下
    idx = (img * 255).astype(np.uint8)
    rgb = cmap_lut()[idx]                             # (mel, t, 3)
    spec = Image.fromarray(rgb, mode="RGB")

    dur = len(y) / sr
    width = max(1200, min(width_px, int(dur * 8) or width_px))
    spec = spec.resize((width, spec_h), Image.LANCZOS)

    rms = librosa.feature.rms(y=y, frame_length=N_FFT, hop_length=HOP)[0]
    if rms.max() > 0:
        rms_n = np.clip(rms / np.percentile(rms, 99), 0, 1)
    else:
        rms_n = np.zeros_like(rms)
    rms_img = np.array(Image.fromarray((rms_n[None, :] * 255).astype(np.uint8)).resize((width, rms_h), Image.BILINEAR))
    rms_rgb = cmap_lut()[rms_img]

    ticks = np.zeros((tick_h, width, 3), dtype=np.uint8)
    px_per_sec = width / max(dur, 1e-6)
    for sec in range(0, int(dur) + 1, 15):
        x = int(sec * px_per_sec)
        if 0 <= x < width - 1:
            ticks[:, x:x + 2, :] = 220

    canvas = Image.new("RGB", (width, spec_h + rms_h + tick_h), (8, 6, 12))
    canvas.paste(spec, (0, 0))
    canvas.paste(Image.fromarray(rms_rgb, mode="RGB"), (0, spec_h))
    canvas.paste(Image.fromarray(ticks, mode="RGB"), (0, spec_h + rms_h))
    canvas.save(out_png)
    return canvas.size


def per_second_table(y, sr):
    dur = len(y) / sr
    rms = librosa.feature.rms(y=y, frame_length=N_FFT, hop_length=HOP)[0]
    rms_t = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=HOP)
    cent = librosa.feature.spectral_centroid(y=y, sr=sr, n_fft=N_FFT, hop_length=HOP)[0]
    f0, vflag, vprob = librosa.pyin(y, fmin=65, fmax=1000, sr=sr, frame_length=N_FFT, hop_length=1024)
    f0_t = librosa.times_like(f0, sr=sr, hop_length=1024)
    rows = []
    for sec in range(int(np.ceil(dur))):
        a, b = sec, sec + 1
        m_r = (rms_t >= a) & (rms_t < b)
        m_c = (f0_t >= a) & (f0_t < b)
        voiced = f0[m_c]
        voiced = voiced[~np.isnan(voiced)]
        rms_db = float(20 * np.log10(max(1e-6, rms[m_r].mean() if m_r.any() else 0.0)))
        if rms_db < -45:          # 静音里 pyin 会硬报 fmin，按音量挡掉
            voiced = np.array([])
        rows.append({
            "秒": sec,
            "RMS_dB": round(rms_db, 1),
            "亮度Hz": int(cent[m_r].mean()) if m_r.any() else 0,
            "中位音高Hz": round(float(np.median(voiced)), 1) if voiced.size else 0.0,
            "有声比": round(float(voiced.size / max(1, m_c.sum())), 2),
        })

    # 乖离率：这一秒的能量比全曲中位能量高/低多少（线性能量算，不是 dB 相减）
    dbs = np.array([r["RMS_dB"] for r in rows], dtype=float)
    live = dbs[dbs > -60]
    med_db = float(np.median(live)) if live.size else -60.0
    med_e = 10 ** (med_db / 10)
    for r in rows:
        e = 10 ** (r["RMS_dB"] / 10)
        r["乖离率%"] = round(float((e / med_e - 1) * 100), 1)

    # 15 秒滑动标准差（dB）：量这一段稳不稳；静音段（< -50dB）不算，否则末几秒能把刻度顶穿
    win = 15
    last = None
    for i, r in enumerate(rows):
        lo, hi = max(0, i - win // 2), min(len(dbs), i + win // 2 + 1)
        vals = dbs[lo:hi]
        vals = vals[vals > -50]
        if vals.size >= 5:
            last = round(float(np.std(vals)), 2)
            r["15秒标准差dB"] = last
        else:
            r["15秒标准差dB"] = last if last is not None else 0.0
    return rows


def save_deviation_chart(rows, out_png, width=1600, bar_h=150, std_h=90, tick_h=16, header_h=22):
    """上：乖离率（比常态满/空多少）；下：15 秒滚动标准差（稳不稳）。"""
    n = max(1, len(rows))
    dev = np.array([r["乖离率%"] for r in rows], dtype=float)
    std = np.array([r["15秒标准差dB"] for r in rows], dtype=float)
    px = width / n

    # 乖离率：正负各用一个自己的量程，不然安静的秒会把整张图压成一条蓝带
    pos = dev[dev > 0]
    neg = -dev[dev < 0]
    dlim_p = float(max(20.0, np.percentile(pos, 95))) if pos.size else 50.0
    dlim_n = float(max(20.0, np.percentile(neg, 95))) if neg.size else 50.0
    dlim = max(dlim_p, dlim_n)
    bars = np.zeros((bar_h, width, 3), dtype=np.uint8)
    cx = bar_h // 2
    bw = max(1, int(px * 0.7))
    for i, v in enumerate(dev):
        x0 = int(i * px) + (int(px) - bw) // 2
        lim = dlim_p if v >= 0 else dlim_n
        hh = int(min(abs(v), lim) / lim * (bar_h // 2 - 6))
        if hh <= 0:
            continue
        if v >= 0:
            bars[max(0, cx - hh):cx, x0:x0 + bw] = (255, 142, 62)
        else:
            bars[cx:min(bar_h, cx + hh), x0:x0 + bw] = (86, 156, 255)
    bars[cx - 1:cx + 1, :] = (190, 190, 190)

    # 标准差：只画线，不做填充，免得糊成一片
    panel = np.full((std_h, width, 3), 10, dtype=np.uint8)
    smax = float(max(1.0, np.percentile(std, 90)))
    ys = np.clip((std / smax) * (std_h - 12), 0, std_h - 12).astype(int)
    for i in range(n):
        x0 = int(i * px)
        x1 = max(x0 + 1, int((i + 1) * px))
        y = std_h - 4 - ys[i]
        panel[y:y + 2, x0:x1] = (120, 230, 170)

    ticks = np.zeros((tick_h, width, 3), dtype=np.uint8)
    for sec in range(0, n, 15):
        x = int(sec * px)
        if 0 <= x < width - 1:
            ticks[:, x:x + 2, :] = 220

    canvas = Image.new("RGB", (width, header_h + bar_h + header_h + std_h + tick_h), (8, 6, 12))
    canvas.paste(Image.fromarray(bars, mode="RGB"), (0, header_h))
    canvas.paste(Image.fromarray(panel, mode="RGB"), (0, header_h + bar_h + header_h))
    canvas.paste(Image.fromarray(ticks, mode="RGB"), (0, header_h + bar_h + header_h + std_h))

    try:
        from PIL import ImageDraw, ImageFont
        try:
            font = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 16)
        except OSError:
            font = ImageFont.load_default()
        d = ImageDraw.Draw(canvas)
        d.text((8, 2), f"乖离率（比全曲中位满/空多少；满格 +{dlim_p:.0f}% / −{dlim_n:.0f}%）", font=font, fill=(240, 230, 220))
        d.text((8, header_h + bar_h + 2), f"15 秒标准差（稳不稳，满格 {smax:.1f} dB）", font=font, fill=(200, 235, 210))
    except Exception:
        pass

    canvas.save(out_png)
    return canvas.size


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--out", default=None)
    ap.add_argument("--start", type=float, default=None)
    ap.add_argument("--end", type=float, default=None)
    args = ap.parse_args()

    path = os.path.abspath(args.audio)
    if not os.path.isfile(path):
        print("找不到文件:", path)
        sys.exit(1)
    stem = os.path.splitext(os.path.basename(path))[0]
    out_dir = args.out or os.path.join(os.path.dirname(path), "看听", stem)
    os.makedirs(out_dir, exist_ok=True)

    y, sr = load(path, args.start, args.end)
    dur = len(y) / sr
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, hop_length=HOP)
    tempo = float(np.atleast_1d(tempo)[0])

    png = os.path.join(out_dir, "spectrogram.png")
    w, h = save_spectrogram(y, sr, png)

    rows = per_second_table(y, sr)
    origin = args.start or 0.0
    for row in rows:
        row["原曲秒"] = round(origin + row["秒"], 3)
    dev_png = os.path.join(out_dir, "deviation.png")
    dw, dh = save_deviation_chart(rows, dev_png)

    tsv = os.path.join(out_dir, "per_second.tsv")
    with open(tsv, "w", encoding="utf-8") as f:
        f.write("\t".join(rows[0].keys()) + "\n")
        for r in rows:
            f.write("\t".join(str(r[k]) for k in r) + "\n")

    md = os.path.join(out_dir, "摘要.md")
    with open(md, "w", encoding="utf-8") as f:
        f.write(f"# {stem}\n\n")
        f.write(f"- 原曲区间 {origin:.3f}–{origin+dur:.3f} 秒；图表从片段 0 秒起计，TSV 同时列原曲秒\n")
        f.write(f"- 时长 {dur:.2f} 秒，采样率 {sr} Hz\n")
        f.write(f"- 估速 {tempo:.1f} BPM，拍点 {len(beats)} 个\n")
        f.write(f"- 频谱图 {png}（{w}×{h}）\n")
        f.write(f"- 乖离率/标准差图 {dev_png}（{dw}×{dh}）\n")
        f.write(f"- 逐秒表 {tsv}\n")

    print(f"时长 {dur:.2f}s | {tempo:.1f} BPM | 拍点 {len(beats)}")
    print("频谱图:", png, f"({w}x{h})")
    print("乖离率图:", dev_png, f"({dw}x{dh})")
    print("逐秒表:", tsv)
    print("摘要:", md)


if __name__ == "__main__":
    main()
