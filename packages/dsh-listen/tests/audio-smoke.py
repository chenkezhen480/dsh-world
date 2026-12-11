import ast
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import numpy as np
import soundfile as sf
from audio_common import load_audio, band_power, interval

for p in SCRIPTS.glob("*.py"):
    ast.parse(p.read_text(encoding="utf-8"))
with tempfile.TemporaryDirectory(prefix="dsh-listen-audio-test-") as temp:
    root = Path(temp)
    t = np.arange(22050 * 3) / 22050
    wave = .2 * np.sin(2 * np.pi * 3000 * t)
    wav = root / "中文 有空格.wav"
    sf.write(wav, wave, 22050)
    y, sr = load_audio(wav)
    assert len(y) == len(wave)
    low, mid, high = band_power(y, sr)
    assert mid > 99, (low, mid, high)
    assert abs(low+mid+high-100) < .0001
    for a,b in [(-1,None),(2,1),(1,1),(float("nan"),None)]:
        try:
            interval(a,b)
            raise AssertionError("invalid interval accepted")
        except ValueError:
            pass
    ff = os.environ["FFMPEG_PATH"]
    for suffix, fmt in [(".m4a",["-c:a","aac"]),(".mp4",["-c:a","aac"])]:
        path = root / ("中文 有空格"+suffix)
        subprocess.run([ff,"-v","error","-y","-i",str(wav),*fmt,str(path)],check=True,capture_output=True)
        audio, rate = load_audio(path, start=.5, end=1.5)
        assert abs(len(audio)/rate-1) < .05
    stem = root / "stems"
    stem.mkdir()
    sf.write(stem / "vocals.wav",wave[:22050],22050)
    secs = root / "sections.json"
    secs.write_text(json.dumps({"sections":[{"a":0,"b":2,"name":"test"}]}),encoding="utf-8")
    bad = subprocess.run([sys.executable,str(SCRIPTS/"分段量.py"),str(wav),str(stem),str(secs)],capture_output=True,text=True,encoding="utf-8",errors="replace")
    assert bad.returncode != 0, bad.stderr
    sf.write(stem / "vocals.wav",wave,22050)
    secs.write_text(json.dumps({"sections":[{"a":0,"b":4,"name":"test"}]}),encoding="utf-8")
    bad = subprocess.run([sys.executable,str(SCRIPTS/"分段量.py"),str(wav),str(stem),str(secs)],capture_output=True,text=True,encoding="utf-8",errors="replace")
    assert bad.returncode != 0, bad.stderr
print("PASS: Python syntax; WAV default offset; Chinese M4A/MP4 cropping; 3kHz band power; invalid intervals; mismatched and out-of-range sections.")
