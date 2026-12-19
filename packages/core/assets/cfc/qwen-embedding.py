"""Private stdio encoder. CfC state and scheduling remain in the TypeScript host."""

import json
import os
from pathlib import Path
import sys

TOKENS = int(os.environ.get("DSH_CFC_MAX_TOKENS", "128") or "128")
DIMENSION = 128


def fit_prompt(tokenizer, prefix, previous, suffix, max_tokens=TOKENS):
    """Keep the trained instruction, separator, and every byte of Curr; keep head+tail of Prev when clipping."""
    prompt = prefix + previous + suffix
    full = tokenizer(prompt, return_offsets_mapping=True)
    extra = len(full["input_ids"]) - max_tokens
    if extra <= 0:
        return prompt
    if len(tokenizer(prefix + suffix)["input_ids"]) > max_tokens:
        raise ValueError("protected tokens exceed embedding budget")

    start = len(prefix)
    end = start + len(previous)
    spans = [
        (left - start, right - start) for left, right in full["offset_mapping"]
        if start <= left < right <= end
    ]
    count = max(0, len(spans) - extra)
    # Re-encode after cutting: keep both opening context (head) and late turn pivot (tail) of Prev.
    while count:
        head_n = max(1, count // 3)
        tail_n = count - head_n
        if tail_n > 0 and head_n + tail_n < len(spans):
            prev_slice = previous[:spans[head_n - 1][1]] + previous[spans[-tail_n][0]:]
        else:
            prev_slice = previous[:spans[count - 1][1]]
        candidate = prefix + prev_slice + suffix
        if len(tokenizer(candidate)["input_ids"]) <= max_tokens:
            return candidate
        count -= 1
    return prefix + suffix


def _fit_suffix_safely(tokenizer, prefix, suffix, max_tokens):
    """Fallback only when protected Curr (e.g. 64 emojis) itself exceeds token budget."""
    if len(tokenizer(prefix)["input_ids"]) >= max_tokens:
        raise ValueError("prefix alone exceeds embedding budget")
    lo, hi = 0, len(suffix)
    best = ""
    while lo <= hi:
        mid = (lo + hi) // 2
        cand = prefix + suffix[:mid]
        if len(tokenizer(cand)["input_ids"]) <= max_tokens:
            best = suffix[:mid]
            lo = mid + 1
        else:
            hi = mid - 1
    return prefix + best


def load_encoder(model_path):
    directory = Path(model_path).resolve(strict=True)
    if not directory.is_dir():
        raise ValueError("local model directory required")
    import torch
    from transformers import AutoConfig, AutoModel, AutoTokenizer
    options = {"local_files_only": True, "trust_remote_code": False}
    config = AutoConfig.from_pretrained(directory, **options)
    if (config.model_type, config.hidden_size, config.num_hidden_layers) != ("qwen3", 1024, 28):
        raise ValueError("stock Qwen3-Embedding-0.6B model required")
    tokenizer = AutoTokenizer.from_pretrained(directory, padding_side="left", use_fast=True, **options)
    if not tokenizer.is_fast:
        raise ValueError("fast Qwen tokenizer required for offsets")
    requested_device = (os.environ.get("DSH_CFC_DEVICE") or "auto").strip().lower()
    cpu_dtype_name = (os.environ.get("DSH_CFC_CPU_DTYPE") or "float32").strip().lower()
    cpu_dtype = torch.bfloat16 if cpu_dtype_name == "bfloat16" else torch.float32
    max_tokens = max(64, min(512, int(os.environ.get("DSH_CFC_MAX_TOKENS", str(TOKENS)) or str(TOKENS))))

    def load_on(target_device):
        if target_device == "cpu":
            torch.set_num_threads(min(4, os.cpu_count() or 1))
            m = AutoModel.from_pretrained(directory, config=config, dtype=cpu_dtype, use_safetensors=True, **options)
            return m.to("cpu").eval(), "cpu"
        m = AutoModel.from_pretrained(directory, config=config, dtype="auto", use_safetensors=True, **options)
        return m.to("cuda").eval(), "cuda"

    want_cuda = requested_device == "cuda" or (requested_device != "cpu" and torch.cuda.is_available())
    if want_cuda:
        try:
            model, device = load_on("cuda")
        except Exception as exc:
            print(f"[cfc-embedding] cuda init failed ({type(exc).__name__}), falling back to cpu", file=sys.stderr, flush=True)
            model, device = load_on("cpu")
    else:
        model, device = load_on("cpu")

    state = {"model": model, "device": device}

    @torch.inference_mode()
    def encode(prefix, previous, suffix):
        try:
            prompt = fit_prompt(tokenizer, prefix, previous, suffix, max_tokens=max_tokens)
        except ValueError:
            prompt = _fit_suffix_safely(tokenizer, prefix, suffix, max_tokens)
        batch = tokenizer(prompt, truncation=False, return_tensors="pt")
        if batch["input_ids"].shape[-1] > max_tokens:
            raise ValueError("embedding budget exceeded")
        try:
            dev_batch = batch.to(state["device"])
            output = state["model"](**dev_batch, use_cache=False).last_hidden_state
            last = dev_batch["attention_mask"][0].nonzero()[-1, 0]
            vector = torch.nn.functional.normalize(output[0, last, :DIMENSION].float(), dim=0)
            return vector.cpu().tolist()
        except Exception as exc:
            if state["device"] == "cuda":
                print(f"[cfc-embedding] cuda inference failed ({type(exc).__name__}), switching to cpu", file=sys.stderr, flush=True)
                state["model"], state["device"] = load_on("cpu")
                dev_batch = batch.to("cpu")
                output = state["model"](**dev_batch, use_cache=False).last_hidden_state
                last = dev_batch["attention_mask"][0].nonzero()[-1, 0]
                vector = torch.nn.functional.normalize(output[0, last, :DIMENSION].float(), dim=0)
                return vector.cpu().tolist()
            raise

    return encode


def main():
    try:
        encode = load_encoder(sys.argv[1])
    except Exception as exc:
        # stdout is the machine protocol and must never contain transcript or exception text.
        print(f"[cfc-embedding] startup failed: {type(exc).__name__}", file=sys.stderr, flush=True)
        return 1
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request["id"]
            vec = encode(request["prefix"], request["previous"], request["suffix"])
            response = json.dumps({"id": request_id, "vector": vec}, allow_nan=False)
        except Exception as exc:
            print(f"[cfc-embedding] encode failed: {type(exc).__name__}", file=sys.stderr, flush=True)
            response = json.dumps({"id": request_id, "error": "embedding_failed"})
        print(response, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
