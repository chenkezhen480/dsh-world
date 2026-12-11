# -*- coding: utf-8 -*-
"""连续频带块扫描，最后不足一整块的片段也保留。"""
import argparse
import json
from pathlib import Path
import librosa
import numpy as np
from audio_common import load_audio, band_power, rms_db, HOP

def main():
    p = argparse.ArgumentParser()
    p.add_argument("path")
    p.add_argument("win", type=float, nargs="?", default=10)
    p.add_argument("--json", dest="json_path")
    args = p.parse_args()
    if not np.isfinite(args.win) or args.win <= 0:
        p.error("win 必须是大于零的有限数")
    y, sr = load_audio(args.path)
    dur = len(y)/sr
    rows = []
    print("起-止秒 / 混音dB / 亮度Hz / 功率占比：低<250 / 中250–4000 / 高>=4000 / 起音每秒")
    for a in np.arange(0, dur, args.win):
        b = min(float(a)+args.win, dur)
        seg = y[int(a*sr):int(b*sr)]
        if len(seg) < 2048:
            continue
        low, mid, high = band_power(seg, sr)
        cent = float(librosa.feature.spectral_centroid(y=seg, sr=sr, hop_length=HOP)[0].mean())
        on = librosa.onset.onset_strength(y=seg, sr=sr, hop_length=HOP)
        dens = len(librosa.onset.onset_detect(onset_envelope=on, sr=sr, hop_length=HOP))/(b-a)
        row = {"start":round(float(a),3), "end":round(b,3), "rmsDb":round(rms_db(seg),2),
               "brightnessHz":round(cent,2), "lowPct":round(low,3), "midPct":round(mid,3),
               "highPct":round(high,3), "onsetsPerSec":round(float(dens),4)}
        rows.append(row)
        print(f"{a:6.2f}-{b:6.2f} / {row['rmsDb']:6.1f} / {cent:6.0f} / {low:5.1f} / {mid:5.1f} / {high:5.1f} / {dens:5.2f}")
    if args.json_path:
        out = Path(args.json_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps({"schemaVersion":1, "durationSec":dur,
            "bandsHz":[[0,250],[250,4000],[4000,None]], "quantity":"STFT power ratio", "blocks":rows},
            ensure_ascii=False, indent=2), encoding="utf-8")

if __name__ == "__main__":
    main()
