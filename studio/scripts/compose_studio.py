"""Compose a variable-page handwritten report from Inko output.

The manifest JSON contains:
  page1_ink, background, safe_area, continuation_pages, outdir, pdf, title
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[2]
SKILL = ROOT / ".tools" / "inko-skill" / "inko-handwriting" / "scripts"
sys.path.insert(0, str(SKILL))
from _common import open_image, save_image  # type: ignore  # noqa: E402

INK_PY = SKILL / "ink.py"
PDF_PY = SKILL / "pdf.py"


def main() -> None:
    manifest = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    page1_ink = Path(manifest["page1_ink"])
    background_path = Path(manifest["background"])
    safe = json.loads(Path(manifest["safe_area"]).read_text(encoding="utf-8"))
    continuation = [Path(p) for p in manifest.get("continuation_pages", [])]
    outdir = Path(manifest["outdir"])
    output_pdf = Path(manifest["pdf"])
    title = manifest.get("title") or "实验报告"
    outdir.mkdir(parents=True, exist_ok=True)

    ink_layer = outdir / "page1_ink_layer.png"
    subprocess.run(
        [sys.executable, "-X", "utf8", str(INK_PY), "extract", str(page1_ink), "-o", str(ink_layer)],
        cwd=ROOT,
        check=True,
    )
    background = Image.open(background_path).convert("RGBA")
    ink_img, ink_meta = open_image(ink_layer)
    ink_rgba = ink_img.convert("RGBA")
    composed = Image.alpha_composite(background, ink_rgba)
    page1_path = outdir / "page-1.png"
    save_image(composed.convert("RGB"), page1_path, meta=ink_meta, dpi=300)

    output_pages = [page1_path]
    for number, source in enumerate(continuation, start=2):
        img, meta = open_image(source)
        dst = outdir / f"page-{number}.png"
        save_image(img.convert("RGB"), dst, meta=meta, dpi=300)
        output_pages.append(dst)

    # Page-1 safety checks: ink belongs in the safe area or the reserved label
    # zone; the header and other printed fields stay untouched.
    alpha = ink_rgba.getchannel("A")
    mask = np.asarray(alpha) > 8
    if not mask.any():
        raise SystemExit("Page 1 ink layer is empty")
    bbox = Image.fromarray((mask * 255).astype("uint8")).getbbox()
    safe_mm = safe["safe_area_mm"]
    px_per_mm = safe["dpi"] / 25.4
    safe_px = (
        safe_mm["left"] * px_per_mm,
        safe_mm["top"] * px_per_mm,
        safe_mm["right"] * px_per_mm,
        safe_mm["bottom"] * px_per_mm,
    )
    label = safe["label_zone_mm"]
    label_px = (
        label["left"] * px_per_mm,
        label["top"] * px_per_mm,
        label["right"] * px_per_mm,
        label["bottom"] * px_per_mm,
    )
    tolerance = round(2.0 * px_per_mm)
    allowed = np.zeros_like(mask)
    allowed[
        round(safe_px[1]) - tolerance : round(safe_px[3]) + tolerance,
        round(safe_px[0]) - tolerance : round(safe_px[2]) + tolerance,
    ] = True
    allowed[
        round(label_px[1]) : round(label_px[3]),
        round(label_px[0]) : round(label_px[2]),
    ] = True
    if (mask & ~allowed).any():
        raise SystemExit("Generated ink exists outside the safe area + label zone")
    if not mask[
        round(label_px[1]) : round(label_px[3]),
        round(label_px[0]) : round(label_px[2]),
    ].any():
        raise SystemExit("Inko label is missing from the reserved bottom-right zone")
    diff = ImageChops.difference(background.convert("RGB"), composed.convert("RGB"))
    header_diff = diff.crop((0, 0, background.width, round(safe_px[1] - 20)))
    if header_diff.getbbox() is not None:
        raise SystemExit("Header region changed by ink")

    args = [sys.executable, "-X", "utf8", str(PDF_PY), *[str(p) for p in output_pages], "-o", str(output_pdf), "--size", "A4", "--lossless", "--title", title]
    subprocess.run(args, cwd=ROOT, check=True)
    print(json.dumps({"pdf": str(output_pdf), "pages": len(output_pages), "ink_bbox": bbox}, ensure_ascii=False))


if __name__ == "__main__":
    main()
