"""Build per-page Inko layout specs from report_text.md and safe_area.json.

Page 1 uses the measured body-safe margins on the printed form; later pages
use white A4 with the same text width and left margin.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEXT = (ROOT / "report_text.md").read_text(encoding="utf-8")
SAFE = json.loads((ROOT / "safe_area.json").read_text(encoding="utf-8"))

STYLE = "374"  # Logic-1, neat choice selected from Inko previews
SIZE_MM = 4.8
LINE = 1.5
INDENT = 0
PEN = "gel|black|0|0"

parts = re.split(r"<!--\s*page-(\d+)\s*-->", TEXT)
pages = {}
for i in range(1, len(parts), 2):
    pages[int(parts[i])] = parts[i + 1].strip()

for page_no, content in sorted(pages.items()):
    # Inko treats every newline as a paragraph; empty lines would consume
    # vertical space.  Keep the typed markdown readable, but remove blank
    # lines from the handwriting layout.
    content = "\n".join(line for line in content.splitlines() if line.strip())
    if page_no == 1:
        safe = SAFE["safe_area_mm"]
        margins = [
            safe["top"],
            SAFE["a4_mm"][0] - safe["right"],
            SAFE["a4_mm"][1] - safe["bottom"],
            safe["left"],
        ]
    else:
        white = SAFE["white_pages_mm"]
        margins = [
            white["top"],
            SAFE["a4_mm"][0] - white["right"],
            SAFE["a4_mm"][1] - white["bottom"],
            white["left"],
        ]
    layout = {
        "text": content,
        "paperId": "blank",
        "d": {
            "size": SIZE_MM,
            "line": LINE,
            "indent": INDENT,
            "margins": margins,
            "style": STYLE,
            "pen": PEN,
        },
    }
    out = ROOT / f"layout_page{page_no}.json"
    out.write_text(json.dumps(layout, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {out.name}: {len(content)} chars, margins={margins}")
