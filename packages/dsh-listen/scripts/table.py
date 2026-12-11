# -*- coding: utf-8 -*-
"""读歌表：把「时间 / 段落 / 我读成什么」画成一张对齐的图。

用法：
  python table.py <rows.json> <输出.png>

rows.json 格式（数组，每行 = [时间, 段落名, 我读成什么]）：
[
  ["0:00-0:17", "前奏", "钢琴和弦先立住，-21.6，人声轨全空"],
  ["0:17-0:52", "主歌一", "女声 -24.9 贴着乐队唱，低音 31% 压着"],
  ...
]

字体：优先微软雅黑（Windows 自带）。没有的话把 FONT 改成系统里任意中文字体
（macOS 可用 /System/Library/Fonts/PingFang.ttc，Linux 可用文泉驿等）。
"""
import json
import sys

from PIL import Image, ImageDraw, ImageFont

FONT = r"C:\Windows\Fonts\msyh.ttc"
SIZE = 17
W = 800
PAD = 22
LH = 24          # 每行高度
CW = [150, 130]  # 前两列宽度（时间、段落）

rows = json.load(open(sys.argv[1], encoding="utf-8"))
out = sys.argv[2]
font = ImageFont.truetype(FONT, SIZE)
H = PAD * 2 + LH * len(rows)
img = Image.new("RGB", (W, H), (18, 18, 18))
d = ImageDraw.Draw(img)
y = PAD
for t, name, desc in rows:
    d.text((PAD, y), t, font=font, fill=(210, 210, 210))
    d.text((PAD + CW[0], y), name, font=font, fill=(240, 200, 120))
    d.text((PAD + CW[0] + CW[1], y), desc, font=font, fill=(225, 225, 225))
    y += LH
img.save(out)
print(f"saved {out} ({W}, {H})")
