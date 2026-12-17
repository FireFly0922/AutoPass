"""Recalculate derived values from report/data.json and print a verification table."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
data = json.loads((ROOT / "data.json").read_text(encoding="utf-8"))

def rel_error(measured, theory):
    if theory == 0:
        return None
    return abs(measured - theory) / abs(theory) * 100

by_key = {c["key"]: c for c in data["circuits"]}

print("== 反相比例 ==")
c = by_key["inverting"]
print(f"Av_measured={c['Uo']/c['Ui']:.2f} (record={c['Av_measured']}); "
      f"Av_theory={c['Av_theory']:.2f}; error={rel_error(c['Av_measured'], c['Av_theory']):.2f}%")

print("== 同相比例 ==")
c = by_key["non_inverting"]
print(f"Av_measured={c['Uo']/c['Ui']:.2f} (record={c['Av_measured']}); "
      f"Av_theory={c['Av_theory']:.2f}; error={rel_error(c['Av_measured'], c['Av_theory']):.2f}%")

print("== 反相加法 ==")
c = by_key["inverting_adder"]
for col in c["columns"]:
    theory = c["Rf_kohm"] / c["R1_kohm"] * col["Ui1"] + c["Rf_kohm"] / c["R2_kohm"] * col["Ui2"]
    print(f"组{col['n']}: Ui1={col['Ui1']:.2f}, Ui2={col['Ui2']:.2f}, "
          f"|Uo|_theory={theory:.3f}, Uo_record={col['Uo']:.3f}, "
          f"error={rel_error(col['Uo'], theory):.1f}%")

print("== 差放（减法器） ==")
c = by_key["difference"]
for col in c["columns"]:
    theory = c["Rf_kohm"] / c["R1_kohm"] * (col["Ui2"] - col["Ui1"])
    print(f"组{col['n']}: Ui1={col['Ui1']:.2f}, Ui2={col['Ui2']:.2f}, "
          f"Uo_theory={theory:.3f}, Uo_record={col['Uo']:.3f}, "
          f"error={rel_error(col['Uo'], theory):.2f}%")
