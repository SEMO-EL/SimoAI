import json
from pathlib import Path
from urllib.parse import unquote

import av
import numpy as np
from PIL import Image, ImageDraw, ImageFont


folder = Path(__file__).resolve().parents[1] / "outputs" / "video-tests"
records = json.loads((folder / "results.json").read_text(encoding="utf-8"))["results"]
checks = []
strips = []
font = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", 17)
for record in records:
    if record.get("status") != "complete":
        checks.append({"id": record["id"], "passed": False, "error": record.get("error", "Not complete")})
        continue
    filename = unquote(record["file"])
    if filename.startswith("/") and len(filename) > 2 and filename[2] == ":":
        filename = filename[1:]
    with av.open(filename) as container:
        stream = container.streams.video[0]
        audio = len(container.streams.audio) > 0
        fps = float(stream.average_rate)
        frames = [frame.to_ndarray(format="rgb24") for frame in container.decode(video=0)]
    expected = record["settings"]
    first, middle, last = frames[0], frames[len(frames) // 2], frames[-1]
    motion = float(np.abs(first.astype(np.float32) - last.astype(np.float32)).mean())
    variance = float(middle.std())
    check = {
        "id": record["id"], "width": first.shape[1], "height": first.shape[0],
        "frames": len(frames), "fps": fps, "hasAudio": audio,
        "pixelStdDev": round(variance, 2), "firstLastDifference": round(motion, 2),
        "seconds": record["seconds"], "file": filename,
        "passed": bool(first.shape[1] == expected["width"] and first.shape[0] == expected["height"]
                       and len(frames) == expected["frames"] and abs(fps - expected["fps"]) < 0.1
                       and variance > 3 and motion > 0.1
                       and (audio if record["model"] == "ltx-2.3" else True))
    }
    checks.append(check)
    strip = Image.new("RGB", (984, 245), "white")
    draw = ImageDraw.Draw(strip)
    draw.text((12, 8), f'{record["id"]} | {len(frames)} frames | {record["seconds"]} s', fill="#172826", font=font)
    for index, pixels in enumerate([first, middle, last]):
        thumbnail = Image.fromarray(pixels)
        thumbnail.thumbnail((312, 196), Image.Resampling.LANCZOS)
        x = 12 + index * 324
        strip.paste(thumbnail, (x, 38))
    strip.save(folder / f'{record["id"]}-frames.png')
    strips.append(strip)
if strips:
    sheet = Image.new("RGB", (984, 245 * len(strips)), "white")
    for index, strip in enumerate(strips):
        sheet.paste(strip, (0, index * 245))
    sheet.save(folder / "contact-sheet.png")
(folder / "inspection.json").write_text(json.dumps({"checks": checks}, indent=2), encoding="utf-8")
print(json.dumps(checks, indent=2))
if len(checks) < 4 or not all(check["passed"] for check in checks):
    raise SystemExit("One or more video acceptance checks did not pass.")
