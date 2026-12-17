"""Expand a layout for Inko API submission using the skill's local transforms.

Usage: python build_expanded_body.py <layout.json> <out-body.json>
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT.parent / ".tools" / "inko-skill" / "inko-handwriting" / "scripts"
sys.path.insert(0, str(SCRIPTS))

src = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "layout_page1_3_combined.json"
out = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "work" / "body_page1_3.json"

spec = importlib.util.spec_from_file_location("inko_local", SCRIPTS / "inko.py")
inko = importlib.util.module_from_spec(spec)
sys.modules["inko_local"] = inko
spec.loader.exec_module(inko)

args = SimpleNamespace(model="logic-1", keep_formulas=False)
expanded, auto_model, fmt = inko._load_layout(str(src), args)

body = {"model": "logic-1", "label": "visible", "layout": expanded}
out.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
print("wrote", out)
print("model", args.model, "auto", auto_model, "keys", list(expanded))
print("math_style", len(fmt.get("math_style", [])), "formula_splits", len(fmt.get("formula_splits", [])))
