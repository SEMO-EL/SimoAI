import json
from pathlib import Path

import av
import numpy as np
from PIL import Image

root = Path(__file__).resolve().parents[1]
result = json.loads((root / "outputs/auto-acceptance.json").read_text(encoding="utf-8"))
diagram = result["outputs"][1]["result"]
clip = result["outputs"][2]["result"]
image = Image.open(root / "outputs/media" / diagram["image"].split("/")[-1]).convert("RGB")
assert image.size == (1024, 640)
assert image.getpixel((297, 317)) == (173, 216, 230)
assert image.getpixel((512, 30)) == (255, 255, 255)
assert image.getpixel((30, 320)) == (255, 255, 255)
assert any("\u03c0" in item["text"] and "\u00b2" in item["text"] for item in diagram["scene"]["elements"])
with av.open(str(root / "outputs/media" / clip["video"].split("/")[-1])) as video:
    frames = [frame.to_image() for frame in video.decode(video=0)]
assert len(frames) == 73
areas = []
for index in [0, len(frames) // 2, len(frames) - 1]:
    frame = frames[index]
    pixels = np.asarray(frame)[:, :500, :]
    areas.append(int(np.count_nonzero(np.min(pixels, axis=2) < 220)))
    frame.save(root / f"outputs/circle-frame-{index}.png")
assert 0 < areas[0] < areas[1] < areas[2], areas
assert areas[0] < 100
assert areas[2] > 90_000
print(f"Graphics passed: exact colors, clean borders, Unicode formula, {len(frames)} frames, growing areas {areas}.")
