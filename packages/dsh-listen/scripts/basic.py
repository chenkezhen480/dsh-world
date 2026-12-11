# -*- coding: utf-8 -*-
"""基础量：时长、估速、主导音级、响度。主导音级不是调性。"""
import argparse
import json
from pathlib import Path
import librosa
import numpy as np
from audio_common import load_audio, rms_db

def main():
    p = argparse.ArgumentParser()
    p.add_argument("path")
    p.add_argument("step", type=float, nargs="?", default=4)
    p.add_argument("--json", dest="json_path")
    args = p.parse_args()
    if not np.isfinite(args.step) or args.step <= 0:
        p.error("step 必须是大于零的有限数")
    y, sr = load_audio(args.path)
    dur = len(y)/sr
    tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
    tempo = float(np.atleast_1d(tempo)[0])
    chroma = librosa.feature.chroma_stft(y=y, sr=sr).mean(axis=1)
    names = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]
    top = sorted(zip(names, chroma), key=lambda z:-z[1])[:3]
    print(f"时长 {dur:.2f}s | 估速 {tempo:.1f} BPM | 主导音级（不是调性） "
          + " / ".join(f"{n} {v:.3f}" for n,v in top))
    rows = []
    for a in np.arange(0, dur, args.step):
        b = min(a+args.step, dur)
        seg = y[int(a*sr):int(b*sr)]
        if len(seg) < 2048:
            continue
        db = round(rms_db(seg), 2)
        rows.append({"start":round(float(a),3), "end":round(float(b),3), "rmsDb":db})
        print(f"{a:6.1f}s  {db:6.1f} dB")
    if args.json_path:
        out = Path(args.json_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps({
            "schemaVersion":1, "input":str(Path(args.path).resolve()),
            "durationSec":dur, "estimatedBpm":tempo, "key":None,
            "pitchClasses":[{"name":n,"strength":float(v)} for n,v in top],
            "rms":rows, "notes":["BPM 为估速；前三音级不是调性或大小调判断。"]
        }, ensure_ascii=False, indent=2), encoding="utf-8")

if __name__ == "__main__":
    main()
