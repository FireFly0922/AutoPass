"""Build a two-page Inko layout with boxes for two selected report pages.

Usage: python build_combined_layout.py [first_page second_page]
Default is 1 and 3.  Page 1 uses the measured form safe area; all other pages
use the white-page area with the same text width.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEXT = (ROOT / "report_text.md").read_text(encoding="utf-8")
SAFE = json.loads((ROOT / "safe_area.json").read_text(encoding="utf-8"))

STYLE = "374"
SIZE_MM = 4.8
LINE = 1.5
PEN = "gel|black|0|0"

parts = re.split(r"<!--\s*page-(\d+)\s*-->", TEXT)
pages = {}
for i in range(1, len(parts), 2):
    pages[int(parts[i])] = "\n".join(
        line for line in parts[i + 1].strip().splitlines() if line.strip()
    )

requested = [int(x) for x in sys.argv[1:3]] if len(sys.argv) >= 3 else [1, 3]
if len(requested) != 2 or requested[0] not in pages or requested[1] not in pages:
    raise SystemExit("usage: python build_combined_layout.py <pageA> <pageB> (both must exist)")

safe = SAFE["safe_area_mm"]
white = SAFE["white_pages_mm"]


def box(box_id, page_index, report_page, text):
    if report_page == 1:
        area = safe
    else:
        area = white
    return {
        "id": box_id,
        "page": page_index,
        "kind": "rect",
        "x": area["left"],
        "y": area["top"],
        "w": area["width"],
        "h": area["height"],
        "form": {"size": SIZE_MM, "line": LINE, "indent": 0, "style": STYLE, "pen": PEN},
        "text": text,
    }


layout = {
    "paperId": "blank",
    "d": {"style": STYLE, "pen": PEN},
    "boxes": [
        box(f"page{requested[0]}", 0, requested[0], pages[requested[0]]),
        box(f"page{requested[1]}", 1, requested[1], pages[requested[1]]),
    ],
}
out = ROOT / f"layout_page{requested[0]}_{requested[1]}_combined.json"
out.write_text(json.dumps(layout, ensure_ascii=False, indent=2), encoding="utf-8")
print("wrote", out.name)
