"""Private stdio encoder. CfC state and scheduling remain in the TypeScript host."""

import json
import os
from pathlib import Path
import sys

TOKENS = 128
DIMENSION = 128


def fit_prompt(tokenizer, prefix, previous, suffix, max_tokens=TOKENS):
    """Keep the trained instruction, separator, and every byte of Curr."""
    prompt = prefix + previous + suffix
    full = tokenizer(prompt, return_offsets_mapping=True)
    extra = len(full["input_ids"]) - max_tokens
    if extra <= 0:
        return prompt
    if len(tokenizer(prefix + suffix)["input_ids"]) > max_tokens:
        raise ValueError("protected tokens exceed embedding budget")

    start = len(prefix)
    end = start + len(previous)
    ends = [
        right - start for left, right in full["offset_mapping"]
        if start <= left < right <= end
    ]
    count = max(0, len(ends) - extra)
    # Re-encode after cutting: a BPE token may straddle the new boundary.
    while count:
        candidate = prefix + previous[:ends[count - 1]] + suffix
        if len(tokenizer(candidate)["input_ids"]) <= max_tokens:
            return candidate
        count -= 1
    return prefix + suffix


def load_encoder(model_path):
    import torch
    from transformers import AutoConfig, AutoModel, AutoTokenizer

    directory = Path(model_path).resolve(strict=True)
    if not directory.is_dir():
        raise ValueError("local model directory required")
    options = {"local_files_only": True, "trust_remote_code": False}
    config = AutoConfig.from_pretrained(directory, **options)
    if (config.model_type, config.hidden_size, config.num_hidden_layers) != ("qwen3", 1024, 28):
        raise ValueError("stock Qwen3-Embedding-0.6B model required")
    tokenizer = AutoTokenizer.from_pretrained(directory, padding_side="left", use_fast=True, **options)
    if not tokenizer.is_fast:
        raise ValueError("fast Qwen tokenizer required for offsets")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cpu":
        torch.set_num_threads(min(4, os.cpu_count() or 1))
    model = AutoModel.from_pretrained(directory, config=config, dtype="auto", use_safetensors=True, **options)
    model = model.to(device).eval()

    @torch.inference_mode()
    def encode(prefix, previous, suffix):
        prompt = fit_prompt(tokenizer, prefix, previous, suffix)
        batch = tokenizer(prompt, truncation=False, return_tensors="pt").to(device)
        if batch["input_ids"].shape[-1] > TOKENS:
            raise ValueError("embedding budget exceeded")
        output = model(**batch, use_cache=False).last_hidden_state
        last = batch["attention_mask"][0].nonzero()[-1, 0]
        # Crop first, then normalize: preserve the trained 128-dimensional MRL embedding.
        vector = torch.nn.functional.normalize(output[0, last, :DIMENSION].float(), dim=0)
        return vector.cpu().tolist()

    return encode


def main():
    try:
        encode = load_encoder(sys.argv[1])
    except Exception:
        # stdout is the machine protocol and must never contain transcript or exception text.
        return 1
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request["id"]
            vec = encode(request["prefix"], request["previous"], request["suffix"])
            response = json.dumps({"id": request_id, "vector": vec}, allow_nan=False)
        except Exception:
            response = json.dumps({"id": request_id, "error": "embedding_failed"})
        print(response, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
