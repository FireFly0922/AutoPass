"""Prepare the A4 background for page 1 and write measured safe-area metadata.

The blank record sheet is placed at the top of an A4 300dpi page, preserving
aspect ratio (fit width = 210 mm).  Only the large blank body box is used for
handwriting; the printed header fields stay untouched.
"""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
INPUT = ROOT / "inputs" / "blank_record_sheet.jpg"
WORK = ROOT / "work"
A4_PX = (2480, 3508)
DPI = 300
MM_PER_INCH = 25.4

# Measured on the 1780x2353 source: printed body frame outer edges.
SRC_W, SRC_H = 1780, 2353
BODY_BOX_SRC = (160, 556, 1646, 2241)  # left, top, right, bottom (pixels)
SAFE_INSET_MM = {"left": 10.0, "right": 10.0, "top": 8.0, "bottom": 8.0}

# Fit full source width to A4 width and vertically center it.
A4_MM = (210.0, 297.0)
SCALE = A4_MM[0] / SRC_W
PLACED_H_MM = SRC_H * SCALE
OFFSET_Y_MM = (A4_MM[1] - PLACED_H_MM) / 2


def mm_to_px(value_mm: float) -> float:
    return value_mm / MM_PER_INCH * DPI


def main() -> None:
    WORK.mkdir(parents=True, exist_ok=True)
    im = Image.open(INPUT).convert("RGB")
    resized_h = round(A4_PX[0] * im.height / im.width)
    placed = im.resize((A4_PX[0], resized_h), Image.Resampling.LANCZOS)
    bg = Image.new("RGB", A4_PX, "white")
    top_px = round(OFFSET_Y_MM / MM_PER_INCH * DPI)
    bg.paste(placed, (0, top_px))
    bg.save(WORK / "page1_background.png", dpi=(DPI, DPI))

    # Convert the measured body frame to A4 millimetres and pixels.
    left, top, right, bottom = BODY_BOX_SRC
    body_mm = {
        "left": left * SCALE,
        "top": OFFSET_Y_MM + top * SCALE,
        "right": right * SCALE,
        "bottom": OFFSET_Y_MM + bottom * SCALE,
    }
    safe_mm = {
        "left": body_mm["left"] + SAFE_INSET_MM["left"],
        "top": body_mm["top"] + SAFE_INSET_MM["top"],
        "right": body_mm["right"] - SAFE_INSET_MM["right"],
        "bottom": body_mm["bottom"] - SAFE_INSET_MM["bottom"],
    }
    safe_mm["width"] = safe_mm["right"] - safe_mm["left"]
    safe_mm["height"] = safe_mm["bottom"] - safe_mm["top"]

    # Continuation pages: white A4, same text width/left margin as page 1;
    # only the top margin is reduced because there is no printed header.
    white_mm = {
        "left": safe_mm["left"],
        "right": safe_mm["right"],
        "top": 25.0,
        "bottom": safe_mm["bottom"],
    }
    white_mm["width"] = white_mm["right"] - white_mm["left"]
    white_mm["height"] = white_mm["bottom"] - white_mm["top"]

    safe_px = {k: round(mm_to_px(safe_mm[k])) for k in ("left", "top", "right", "bottom")}

    # The Inko visible label is wider than the nominal 60x18 mm note in the
    # skill docs (the measured label is about 71x14 mm here).  Reserve a
    # generous bottom-right zone below the form body so no body text or
    # printed form content can collide with it.
    label_zone_mm = {"left": 120.0, "top": 270.0, "right": 210.0, "bottom": 297.0}

    metadata = {
        "source_image": str(INPUT.relative_to(ROOT)),
        "page_px": list(A4_PX),
        "dpi": DPI,
        "a4_mm": list(A4_MM),
        "image_placement": {
            "x_mm": 0.0,
            "y_mm": OFFSET_Y_MM,
            "width_mm": A4_MM[0],
            "height_mm": PLACED_H_MM,
            "x_px": 0,
            "y_px": top_px,
            "width_px": A4_PX[0],
            "height_px": resized_h,
        },
        "body_box_mm": body_mm,
        "safe_area_mm": safe_mm,
        "safe_area_px": safe_px,
        "label_zone_mm": label_zone_mm,
        "white_pages_mm": white_mm,
        "header_policy": "题头所有填写栏留空；正文只写在正文框安全区内。",
    }
    (ROOT / "safe_area.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    # Visual check.  This preview is not part of the final report.
    preview = bg.copy()
    draw = ImageDraw.Draw(preview, "RGBA")
    box = [
        round(mm_to_px(safe_mm["left"])),
        round(mm_to_px(safe_mm["top"])),
        round(mm_to_px(safe_mm["right"])),
        round(mm_to_px(safe_mm["bottom"])),
    ]
    draw.rectangle(box, outline=(0, 160, 0, 255), width=12)
    label_box = [
        round(mm_to_px(label_zone_mm["left"])),
        round(mm_to_px(label_zone_mm["top"])),
        round(mm_to_px(label_zone_mm["right"])),
        round(mm_to_px(label_zone_mm["bottom"])),
    ]
    draw.rectangle(label_box, outline=(0, 80, 220, 255), width=8)
    preview.save(WORK / "page1_safe_preview.png", dpi=(DPI, DPI))

    print(json.dumps({"safe_area_mm": safe_mm, "white_pages_mm": white_mm}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
