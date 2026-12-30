import json
import math
import re
import sys
from pathlib import Path

import av
from PIL import Image, ImageColor, ImageDraw, ImageFont

sys.stdin.reconfigure(encoding="utf-8")
payload = json.load(sys.stdin)
if not re.fullmatch(r"[a-f0-9-]{36}", payload["id"]):
    raise ValueError("Invalid output id")
directory = Path(__file__).resolve().parents[1] / "outputs" / "media"
directory.mkdir(parents=True, exist_ok=True)
scene = payload["scene"]
width, height, supersampling = 1024, 640, 2
scale = width / 1000 * supersampling
font_path = next((p for p in [Path("C:/Windows/Fonts/arial.ttf"), Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")] if p.exists()), None)


def color(value, opacity=1):
    if value == "transparent":
        return (0, 0, 0, 0)
    return (*ImageColor.getrgb(value), round(255 * opacity))


def frame(progress):
    image = Image.new("RGBA", (width * supersampling, height * supersampling), color(scene["background"]))
    t = max(0, min(1, (progress - 0.07) / 0.78))
    eased = t * t * (3 - 2 * t)
    for e in scene["elements"]:
        k = e["startScale"] + (e["endScale"] - e["startScale"]) * eased
        opacity = e["startOpacity"] + (e["endOpacity"] - e["startOpacity"]) * eased
        if k <= 0 or opacity <= 0:
            continue
        x = (e["x"] + e["moveX"] * eased) * scale
        y = (e["y"] + e["moveY"] * eased) * scale
        w, h = e["width"] * scale * k, e["height"] * scale * k
        overlay = Image.new("RGBA", image.size)
        draw = ImageDraw.Draw(overlay)
        fill, stroke = color(e["fill"], opacity), color(e["stroke"], opacity)
        if e["strokeWidth"] == 0:
            stroke = None
        pen = max(1, round(e["strokeWidth"] * scale))
        if e["shape"] == "circle":
            draw.ellipse((x-w/2, y-w/2, x+w/2, y+w/2), fill=fill, outline=stroke, width=pen)
        elif e["shape"] == "rectangle":
            draw.rectangle((x-w/2, y-h/2, x+w/2, y+h/2), fill=fill, outline=stroke, width=pen)
        elif e["shape"] == "line":
            if stroke is not None:
                draw.line((x, y, x+w, y+h), fill=stroke, width=pen)
        elif e["shape"] == "text":
            size = max(8, round(e["fontSize"] * scale * k))
            for size in range(size, 7, -1):
                font = ImageFont.truetype(str(font_path), size) if font_path else ImageFont.load_default(size=size)
                box = draw.textbbox((0, 0), e["text"], font=font)
                if box[2]-box[0] <= min(w, image.width-x-12) and box[3]-box[1] <= h:
                    break
            draw.text((x, y-box[1]), e["text"], font=font, fill=fill)
        image = Image.alpha_composite(image, overlay)
    return image.convert("RGB").resize((width, height), Image.Resampling.LANCZOS)


frame(1).save(directory / f'{payload["id"]}.png')
if payload["animation"]:
    total = max(24, min(144, round(payload["duration"] * 24)))
    with av.open(str(directory / f'{payload["id"]}.mp4'), "w") as container:
        stream = container.add_stream("libx264", rate=24)
        stream.width, stream.height, stream.pix_fmt = width, height, "yuv420p"
        stream.options = {"crf": "18", "preset": "fast", "threads": "4"}
        for number in range(total):
            video_frame = av.VideoFrame.from_image(frame(number / (total-1)))
            for packet in stream.encode(video_frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
