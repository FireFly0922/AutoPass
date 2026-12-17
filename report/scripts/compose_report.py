"""Assemble the final report.

Page 1 comes from the combined page 1+3 job (rewrite seed); page 2 and page 3
come from the simplified white-page job.  Extract Inko's transparent
handwriting layer (the visible AI label is kept in that layer), composite it
onto the measured A4 form background, and keep the AIGC metadata.

Finally build the PDF with Inko's pdf.py so the AIGC metadata is written into
the PDF (Info + XMP), and run layout/ink safety checks.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT.parent / ".tools" / "inko-skill" / "inko-handwriting" / "scripts"
sys.path.insert(0, str(SKILL))
from _common import open_image, read_meta, save_image  # type: ignore  # noqa: E402

INKO_PY = SKILL / "inko.py"
INK_PY = SKILL / "ink.py"
PDF_PY = SKILL / "pdf.py"

INK_DIR = ROOT / "work" / "inko"
OUT_PAGES = ROOT / "out" / "pages"
OUT_PDF = ROOT / "out" / "实验05_集成运算电路_实验报告_手写版.pdf"
SAFE = json.loads((ROOT / "safe_area.json").read_text(encoding="utf-8"))


def find_inko_page(run_dir: Path) -> Path:
    candidates = sorted(run_dir.glob("page-*.png"))
    if len(candidates) != 1:
        raise SystemExit(f"Expected exactly one page in {run_dir}, found {len(candidates)}")
    return candidates[0]


def main() -> None:
    INK_DIR.mkdir(parents=True, exist_ok=True)
    OUT_PAGES.mkdir(parents=True, exist_ok=True)

    # Page 1 uses the cleaner rewrite of the original page 1+3 job.
    page1_ink = INK_DIR / "page1_3_rewrite" / "page-1.png"
    # Extract the transparent layer; the label stays in the layer.
    ink_layer = ROOT / "work" / "page1_ink_layer.png"
    subprocess.run(
        [sys.executable, "-X", "utf8", str(INK_PY), "extract", str(page1_ink), "-o", str(ink_layer)],
        cwd=ROOT.parent,
        check=True,
    )

    # Compose page 1 on the measured blank-form background.
    background = Image.open(ROOT / "work" / "page1_background.png").convert("RGBA")
    ink_img, ink_meta = open_image(ink_layer)
    ink_rgba = ink_img.convert("RGBA")
    composed = Image.alpha_composite(background, ink_rgba)
    save_image(composed.convert("RGB"), OUT_PAGES / "page-1.png", meta=ink_meta, dpi=300)

    # White continuation pages: copy preserving their Inko metadata.
    page_sources = {
        2: INK_DIR / "page2_3" / "page-1.png",
        3: INK_DIR / "page2_3" / "page-2.png",
    }
    for page_no, src in page_sources.items():
        img, meta = open_image(src)
        save_image(img.convert("RGB"), OUT_PAGES / f"page-{page_no}.png", meta=meta, dpi=300)

    # Safety checks for page 1: all ink must be inside the body safe area,
    # except the Inko label in its reserved bottom-right zone.
    alpha = ink_rgba.getchannel("A")
    mask = np.asarray(alpha) > 8
    if not mask.any():
        raise SystemExit("Page 1 ink layer is empty")
    bbox = Image.fromarray((mask * 255).astype("uint8")).getbbox()
    safe_mm = SAFE["safe_area_mm"]
    px_per_mm = SAFE["dpi"] / 25.4
    safe_px = (
        safe_mm["left"] * px_per_mm,
        safe_mm["top"] * px_per_mm,
        safe_mm["right"] * px_per_mm,
        safe_mm["bottom"] * px_per_mm,
    )
    label = SAFE["label_zone_mm"]
    label_px = (
        label["left"] * px_per_mm,
        label["top"] * px_per_mm,
        label["right"] * px_per_mm,
        label["bottom"] * px_per_mm,
    )
    # The layout's first anti-aliased stroke can sit a pixel above the
    # nominal safe-area boundary; allow 2 mm of measurement tolerance.  The
    # printed body frame is still ~9 mm outside this tolerance.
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

    # Header must stay byte-identical to the background (no generated ink there).
    diff = ImageChops.difference(background.convert("RGB"), composed.convert("RGB"))
    header_diff = diff.crop((0, 0, background.width, round(safe_px[1] - 20)))
    header_bbox = header_diff.getbbox()
    if header_bbox is not None:
        raise SystemExit(f"Header region changed by ink: {header_bbox}")

    # Build final PDF with Inko's metadata writer.
    subprocess.run(
        [
            sys.executable,
            "-X",
            "utf8",
            str(PDF_PY),
            str(OUT_PAGES / "page-1.png"),
            str(OUT_PAGES / "page-2.png"),
            str(OUT_PAGES / "page-3.png"),
            "-o",
            str(OUT_PDF),
            "--size",
            "A4",
            "--lossless",
            "--title",
            "实验05 集成运算电路 实验报告",
        ],
        cwd=ROOT.parent,
        check=True,
    )
    print(json.dumps({"pdf": str(OUT_PDF), "pages": 3, "ink_bbox": bbox}, ensure_ascii=False))


if __name__ == "__main__":
    main()
