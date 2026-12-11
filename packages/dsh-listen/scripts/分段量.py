# -*- coding: utf-8 -*-
"""分段量：sections JSON 须包含 {sections:[{name,a,b}]}，时间单位秒。"""
import json
import math
import os
import sys
import librosa
import numpy as np
from audio_common import load_audio, band_power, rms_db, SR, HOP

def main():
    mix_path, stem_dir, sec_path = sys.argv[1:4]
    ym, _ = load_audio(mix_path)
    yv, _ = load_audio(os.path.join(stem_dir, "vocals.wav"))
    if abs(len(ym)-len(yv)) > SR*0.05:
        raise ValueError("混音与人声长度不一致（超过 50 毫秒），请检查版本。")
    dur = min(len(ym), len(yv))/SR
    with open(sec_path, encoding="utf-8-sig") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("sections"), list) or not data["sections"]:
        raise ValueError("sections JSON 须为含非空 sections 数组的对象。")
    secs = []
    previous = 0
    for i, section in enumerate(data["sections"]):
        if not isinstance(section, dict):
            raise ValueError(f"第 {i+1} 段不是对象。")
        a, b = float(section["a"]), float(section["b"])
        if not math.isfinite(a) or not math.isfinite(b) or not 0 <= a < b <= dur+0.001 or a < previous:
            raise ValueError(f"第 {i+1} 段的时间越界、逆序或重叠；有效时长 {dur:.3f}s。")
        if b-a < 0.1:
            raise ValueError(f"第 {i+1} 段不足 0.1 秒。")
        secs.append((a,min(b,dur),str(section.get("name",f"段{i+1}"))))
        previous = b
    print("频带功率占比：低 <250Hz / 中 250–4000Hz / 高 >=4000Hz。")
    print("逐段平均不能判断某一秒是否有人声；间奏拖尾请看逐秒表。")
    print("段 / 实际时长s / 混音dB / 亮度Hz / 低% / 中% / 高% / 起音每秒 / 人声dB / 中位MIDI / p10-p90")
    for a,b,n in secs:
        s,e = int(a*SR),int(b*SR)
        seg,vs = ym[s:e],yv[s:e]
        low,mid,high = band_power(seg,SR)
        cent = float(librosa.feature.spectral_centroid(y=seg,sr=SR,hop_length=HOP)[0].mean())
        on = librosa.onset.onset_strength(y=seg,sr=SR,hop_length=HOP)
        dens = len(librosa.onset.onset_detect(onset_envelope=on,sr=SR,hop_length=HOP))/((e-s)/SR)
        vr = rms_db(vs)
        f0 = librosa.pyin(vs,fmin=80,fmax=900,sr=SR,frame_length=2048,hop_length=256)[0] if vr > -45 else np.array([])
        f0 = f0[~np.isnan(f0)]
        if len(f0)>20:
            midi=librosa.hz_to_midi(f0)
            mm,pr=f"{np.median(midi):.1f}",f"{np.percentile(midi,10):.0f}-{np.percentile(midi,90):.0f}"
        else:
            mm,pr="—","—"
        print(f"{n} / {(e-s)/SR:.3f} / {rms_db(seg):.1f} / {cent:.0f} / {low:.1f} / {mid:.1f} / {high:.1f} / {dens:.2f} / {vr:.1f} / {mm} / {pr}")

if __name__ == "__main__":
    main()
