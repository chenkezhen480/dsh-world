import importlib.util
import sys

spec = importlib.util.spec_from_file_location("qwen_embedding", sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class CharTokenizer:
    def __call__(self, text, return_offsets_mapping=False):
        values = {"input_ids": [1000] + [ord(char) for char in text]}
        if return_offsets_mapping:
            values["offset_mapping"] = [(0, 0)] + [(n, n + 1) for n in range(len(text))]
        return values

tok = CharTokenizer()
prefix = "Instr.\nPrev: "
current = "\nCurr: 很舍不得，😿"
original = "旧" * 160
exact = worker.fit_prompt(tok, prefix, original, current, 128)
assert exact.startswith(prefix + "旧")
assert exact.endswith(current)
assert len(tok(exact)["input_ids"]) == 128
assert worker.fit_prompt(tok, prefix, "短", current, 128) == prefix + "短" + current
try:
    worker.fit_prompt(tok, prefix, "短", current, 4)
except ValueError:
    pass
else:
    raise AssertionError("unfit current must reject rather than be truncated")
