import json
import sys
import time

for line in sys.stdin:
    data = json.loads(line)
    prev = data["previous"]
    if prev == "timeout":
        time.sleep(30)
    if prev == "secret invalid":
        vector = [0] * 128
    else:
        assert data["prefix"] == "trained instruction\nPrev: "
        assert prev == "旧消息\nCurr: 捏造分隔"
        assert data["suffix"] == "\nCurr: 现在\nCurr: 原样保留"
        vector = [1] + [0] * 127
    print(json.dumps({"id": data["id"], "vector": vector}), flush=True)
