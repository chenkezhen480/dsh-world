#!/usr/bin/env python3
"""Optional local CPU-only streaming ASR worker using sherpa-onnx + sounddevice.

All heavy dependencies are imported inside this worker so dsh-world has zero import cost
when real-time voice is switched off. Communicates over NDJSON stdin/stdout:
  - Input ops:
      {"id":1,"op":"transcribe","path":"..."}
      {"id":2,"op":"ptt_start"} | {"id":3,"op":"ptt_stop"} | {"id":4,"op":"ptt_cancel"}
      {"id":5,"op":"pause"} | {"id":6,"op":"resume"} | {"op":"stop"}
  - Events: ready, listening, idle, partial, final, error
"""
import argparse
import json
import re
import sys
import threading
import time
import wave
from pathlib import Path

SAMPLE_RATE = 16000
BLOCK_SAMPLES = 1280  # 80 ms chunk for snappy PTT pickup and streaming feedback
TAIL_PAD_SECONDS = 0.64

_write_lock = threading.Lock()


def emit(payload):
    line = json.dumps(payload, ensure_ascii=False)
    with _write_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def find_model_files(model_dir: Path):
    encoder = next(iter(sorted(model_dir.glob("encoder*.onnx"))), None)
    decoder = next(iter(sorted(model_dir.glob("decoder*.onnx"))), None)
    joiner = next(iter(sorted(model_dir.glob("joiner*.onnx"))), None)
    tokens = model_dir / "tokens.txt"
    if not (encoder and decoder and joiner and tokens.is_file()):
        raise RuntimeError(f"模型目录缺少 encoder/decoder/joiner/tokens.txt: {model_dir}")
    return str(encoder), str(decoder), str(joiner), str(tokens)


def build_recognizer(model_dir: Path, num_threads: int = 2, endpoint_pause_s: float = 0.7):
    import sherpa_onnx

    encoder, decoder, joiner, tokens = find_model_files(model_dir)
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=tokens,
        encoder=encoder,
        decoder=decoder,
        joiner=joiner,
        num_threads=max(1, num_threads),
        sample_rate=SAMPLE_RATE,
        feature_dim=80,
        enable_endpoint_detection=True,
        rule1_min_trailing_silence=max(0.8, endpoint_pause_s * 1.6),
        rule2_min_trailing_silence=max(0.35, endpoint_pause_s),
        rule3_min_utterance_length=20.0,
        decoding_method="greedy_search",
        provider="cpu",
    )


def transcribe_wav(recognizer, wav_path: Path):
    import numpy as np

    started = time.perf_counter()
    with wave.open(str(wav_path), "rb") as wf:
        if wf.getnchannels() != 1 or wf.getsampwidth() != 2 or wf.getframerate() != SAMPLE_RATE:
            raise RuntimeError("输入 WAV 必须为 16kHz 单声道 16-bit PCM")
        pcm = wf.readframes(wf.getnframes())
    samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    stream = recognizer.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples)
    tail = np.zeros(int(SAMPLE_RATE * TAIL_PAD_SECONDS), dtype=np.float32)
    stream.accept_waveform(SAMPLE_RATE, tail)
    stream.input_finished()
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    text = recognizer.get_result(stream).strip()
    ms = int((time.perf_counter() - started) * 1000)
    return text, ms


_MAPPER_NAMES = {
    "microsoft sound mapper - input",
    "microsoft 声音映射器 - input",
    "primary sound capture driver",
    "主声音捕获驱动程序",
}
_HOST_API_PREF = ("windows directsound", "mme", "windows wasapi")


def _clean_mic_name(name: str) -> str:
    return re.sub(r"[\x00-\x1f\x7f]+", " ", str(name or "")).strip()[:120]


def list_microphones():
    try:
        import sounddevice as sd
        devices = sd.query_devices()
        try:
            hostapis = sd.query_hostapis()
        except Exception:
            hostapis = []
        try:
            default_in = sd.default.device[0]
        except Exception:
            default_in = None
        default_name = ""
        if isinstance(default_in, int) and 0 <= default_in < len(devices):
            default_name = _clean_mic_name(devices[default_in].get("name", "")).lower()

        def api_name(dev):
            idx = dev.get("hostapi")
            if isinstance(idx, int) and 0 <= idx < len(hostapis):
                return str(hostapis[idx].get("name", "")).lower()
            return ""

        candidates = []
        for idx, dev in enumerate(devices):
            if dev.get("max_input_channels", 0) <= 0:
                continue
            name = _clean_mic_name(dev.get("name", ""))
            if not name or name.lower() in _MAPPER_NAMES:
                continue
            candidates.append((idx, name, api_name(dev)))

        # Prefer Windows DirectSound (full names + 16 kHz resampling support), then MME, then others.
        selected = []
        for pref in _HOST_API_PREF:
            group = [item for item in candidates if pref in item[2]]
            if group:
                selected = group
                break
        if not selected:
            non_wdm = [item for item in candidates if "wdm-ks" not in item[2]]
            selected = non_wdm or candidates

        out = []
        seen = set()
        for idx, name, _api in selected:
            key = name.lower()
            if key in seen:
                continue
            seen.add(key)
            is_default = idx == default_in or (bool(default_name) and (key == default_name or key.startswith(default_name)))
            out.append({"index": idx, "name": name, "default": is_default})
        return out
    except Exception:
        return []


def resolve_microphone(mic_filter: str):
    if not mic_filter:
        return None
    want = mic_filter.lower()
    for dev in list_microphones():
        if want in dev["name"].lower():
            return dev["index"]
    raise RuntimeError(f"未找到匹配的麦克风设备：{mic_filter}")


def run_probe(args):
    info = {"ok": True, "python": sys.version.split()[0], "microphones": list_microphones()}
    for mod in ("sherpa_onnx", "numpy", "sounddevice"):
        try:
            __import__(mod)
            info[mod] = True
        except Exception as exc:
            info[mod] = False
            info[f"{mod}_error"] = str(exc)
    if args.model_dir:
        try:
            find_model_files(Path(args.model_dir))
            info["modelReady"] = True
        except Exception as exc:
            info["modelReady"] = False
            info["modelError"] = str(exc)
    emit(info)


def main():
    for stream_name in ("stdin", "stdout", "stderr"):
        stream = getattr(sys, stream_name, None)
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    parser = argparse.ArgumentParser()
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--model-dir", default="")
    parser.add_argument("--mic", default="")
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--pause-ms", type=int, default=700)
    parser.add_argument("--listen", action="store_true")
    args = parser.parse_args()

    if args.probe:
        run_probe(args)
        return

    import numpy as np

    recognizer = build_recognizer(Path(args.model_dir), num_threads=args.threads, endpoint_pause_s=args.pause_ms / 1000.0)
    rec_lock = threading.Lock()
    stop_event = threading.Event()
    paused_event = threading.Event()
    always_listen = bool(args.listen)

    # Active push-to-talk capture state protected by ptt_lock.
    ptt_lock = threading.Lock()
    ptt_state = {"active": False, "stop": None, "thread": None, "stream": None, "started": None, "last_partial": ""}

    def flush_stream(stream, started_at, is_ptt=False):
        tail = np.zeros(int(SAMPLE_RATE * TAIL_PAD_SECONDS), dtype=np.float32)
        stream.accept_waveform(SAMPLE_RATE, tail)
        stream.input_finished()
        while recognizer.is_ready(stream):
            recognizer.decode_stream(stream)
        text = recognizer.get_result(stream).strip()
        ms = int((time.perf_counter() - (started_at or time.perf_counter())) * 1000)
        emit({"event": "final", "text": text, "ms": ms, **({"ptt": True} if is_ptt else {})})
        return text, ms

    def always_loop():
        import sounddevice as sd

        try:
            device = resolve_microphone(args.mic)
        except Exception as exc:
            emit({"event": "error", "fatal": True, "message": str(exc)})
            return
        stream = recognizer.create_stream()
        last_partial = ""
        utterance_started = None

        def callback(indata, frames, time_info, status):
            nonlocal last_partial, utterance_started
            if stop_event.is_set():
                return
            samples = np.asarray(indata[:, 0], dtype=np.float32)
            with ptt_lock:
                ptt_stream = ptt_state["stream"] if ptt_state["active"] else None
                ptt_ev = ptt_state["stop"] if ptt_state["active"] else None
            if ptt_stream is not None and ptt_ev is not None:
                with rec_lock:
                    if ptt_ev.is_set():
                        return
                    ptt_stream.accept_waveform(SAMPLE_RATE, samples)
                    while recognizer.is_ready(ptt_stream):
                        recognizer.decode_stream(ptt_stream)
                    text = recognizer.get_result(ptt_stream).strip()
                with ptt_lock:
                    if ptt_state["active"] and not ptt_ev.is_set() and text and text != ptt_state["last_partial"]:
                        ptt_state["last_partial"] = text
                        emit({"event": "partial", "text": text, "ptt": True})
                return
            if paused_event.is_set():
                return
            with rec_lock:
                stream.accept_waveform(SAMPLE_RATE, samples)
                while recognizer.is_ready(stream):
                    recognizer.decode_stream(stream)
                text = recognizer.get_result(stream).strip()
                if text and text != last_partial:
                    if utterance_started is None:
                        utterance_started = time.perf_counter()
                    last_partial = text
                    emit({"event": "partial", "text": text})
                if recognizer.is_endpoint(stream):
                    if last_partial:
                        ms = int((time.perf_counter() - (utterance_started or time.perf_counter())) * 1000)
                        emit({"event": "final", "text": last_partial, "ms": ms})
                    recognizer.reset(stream)
                    last_partial = ""
                    utterance_started = None

        try:
            with sd.InputStream(device=device, channels=1, samplerate=SAMPLE_RATE, dtype="float32", blocksize=BLOCK_SAMPLES, callback=callback):
                emit({"event": "listening", "mode": "always", "device": args.mic or "default"})
                while not stop_event.is_set():
                    time.sleep(0.05)
        except Exception as exc:
            emit({"event": "error", "fatal": True, "message": f"麦克风监听失败：{exc}"})

    def start_ptt():
        import sounddevice as sd

        with ptt_lock:
            if ptt_state["active"]:
                return
            ptt_stop_ev = threading.Event()
            stream = recognizer.create_stream()
            ptt_state.update({
                "active": True,
                "stop": ptt_stop_ev,
                "stream": stream,
                "started": time.perf_counter(),
                "last_partial": "",
            })
        if always_listen:
            # Reuse the existing continuous mic stream to avoid opening two competing WASAPI/PortAudio streams.
            emit({"event": "listening", "mode": "ptt", "device": args.mic or "default"})
            return

        def ptt_loop():
            try:
                device = resolve_microphone(args.mic)
            except Exception as exc:
                with ptt_lock:
                    ptt_state.update({"active": False, "stop": None, "thread": None, "stream": None})
                emit({"event": "error", "fatal": False, "message": str(exc)})
                emit({"event": "idle"})
                return

            def callback(indata, frames, time_info, status):
                if stop_event.is_set() or ptt_stop_ev.is_set():
                    return
                samples = np.asarray(indata[:, 0], dtype=np.float32)
                with rec_lock:
                    stream.accept_waveform(SAMPLE_RATE, samples)
                    while recognizer.is_ready(stream):
                        recognizer.decode_stream(stream)
                    text = recognizer.get_result(stream).strip()
                with ptt_lock:
                    prev = ptt_state["last_partial"]
                    if text and text != prev:
                        ptt_state["last_partial"] = text
                        emit({"event": "partial", "text": text, "ptt": True})

            try:
                with sd.InputStream(device=device, channels=1, samplerate=SAMPLE_RATE, dtype="float32", blocksize=BLOCK_SAMPLES, callback=callback):
                    emit({"event": "listening", "mode": "ptt", "device": args.mic or "default"})
                    while not stop_event.is_set() and not ptt_stop_ev.is_set():
                        time.sleep(0.03)
            except Exception as exc:
                with ptt_lock:
                    ptt_state.update({"active": False, "stop": None, "thread": None, "stream": None})
                emit({"event": "error", "fatal": False, "message": f"按住说话开启麦克风失败：{exc}"})
                emit({"event": "idle"})

        th = threading.Thread(target=ptt_loop, daemon=True)
        with ptt_lock:
            ptt_state["thread"] = th
        th.start()

    def finish_ptt(cancel=False):
        with ptt_lock:
            if not ptt_state["active"]:
                return "", 0
            ev = ptt_state["stop"]
            th = ptt_state["thread"]
            stream = ptt_state["stream"]
            started_at = ptt_state["started"]
            ptt_state.update({"active": False, "stop": None, "thread": None, "stream": None, "started": None, "last_partial": ""})
        if ev is not None:
            ev.set()
        if th is not None:
            th.join(timeout=2.0)
        text, ms = "", 0
        if not cancel and stream is not None:
            with rec_lock:
                text, ms = flush_stream(stream, started_at, is_ptt=True)
        if always_listen and not paused_event.is_set() and not stop_event.is_set():
            emit({"event": "listening", "mode": "always", "device": args.mic or "default"})
        else:
            emit({"event": "idle"})
        return text, ms

    emit({"event": "ready"})
    if always_listen:
        threading.Thread(target=always_loop, daemon=True).start()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        op = req.get("op")
        req_id = req.get("id")
        if op == "stop":
            stop_event.set()
            finish_ptt(cancel=True)
            if req_id is not None:
                emit({"id": req_id, "data": {"ok": True}})
            break
        if op == "pause":
            paused_event.set()
            if req_id is not None:
                emit({"id": req_id, "data": {"paused": True}})
            continue
        if op == "resume":
            paused_event.clear()
            if req_id is not None:
                emit({"id": req_id, "data": {"paused": False}})
            continue
        if op == "ptt_start":
            start_ptt()
            if req_id is not None:
                emit({"id": req_id, "data": {"ok": True}})
            continue
        if op == "ptt_stop":
            text, ms = finish_ptt(cancel=False)
            if req_id is not None:
                emit({"id": req_id, "data": {"ok": True, "text": text, "ms": ms}})
            continue
        if op == "ptt_cancel":
            finish_ptt(cancel=True)
            if req_id is not None:
                emit({"id": req_id, "data": {"ok": True}})
            continue
        if op == "list_mics":
            if req_id is not None:
                emit({"id": req_id, "data": {"microphones": list_microphones()}})
            continue
        if op == "transcribe":
            try:
                wav_path = Path(req.get("path", ""))
                with rec_lock:
                    text, ms = transcribe_wav(recognizer, wav_path)
                if req_id is not None:
                    emit({"id": req_id, "data": {"text": text, "ms": ms}})
            except Exception as exc:
                if req_id is not None:
                    emit({"id": req_id, "error": str(exc)})


if __name__ == "__main__":
    main()
