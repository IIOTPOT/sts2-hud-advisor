#!/usr/bin/env python3
"""List the powers of every elite and boss encounter, from an ilspycmd decompilation of sts2.dll.

Usage: python3 scripts/extract-elite-mechanics.py <decompiled-dir> [out.json]
  (decompile: ilspycmd -p -o <dir> sts2.dll -r <game data dir>; read-only)

Reads data/generated-encounters-db.json (roomType Elite/Boss) and, for each monster class (with its base
class from the same folder), the powers it applies: `self` — PowerCmd.Apply<X>(…, base.Creature, …),
`player` — applied to the targets of a move, `other` — to allies, plus powers created via
ModelDb.Power<X>() (Sandpit). Writes data/generated-elite-mechanics.json; src/advisor/fight-plans.js reports
the coverage of these mechanics by the combat advisor.
"""
import json, os, re, sys
from datetime import datetime, timezone

ROOT = os.path.join(os.path.dirname(__file__), "..")


def power_id(cls):
    return "POWER." + re.sub(r"(?<!^)(?=[A-Z])", "_", cls).upper() + "_POWER"


def monster_id(cls):
    return "MONSTER." + re.sub(r"(?<!^)(?=[A-Z])", "_", cls).upper()


def read_class(folder, cls, seen=None):
    seen = seen or set()
    path = os.path.join(folder, cls + ".cs")
    if cls in seen or not os.path.exists(path):
        return ""
    seen.add(cls)
    src = open(path, encoding="utf-8").read()
    base = re.search(r"class\s+" + cls + r"\s*:\s*(\w+)", src)
    if base and base.group(1) != "MonsterModel":
        src += "\n" + read_class(folder, base.group(1), seen)
    return src


def powers_of(src):
    out = {"self": set(), "player": set(), "other": set()}
    for m in re.finditer(r"PowerCmd\.Apply<(\w+)Power>\(\s*[^,]+,\s*([^,]+),", src):
        target = m.group(2).strip()
        if target == "base.Creature":
            out["self"].add(power_id(m.group(1)))
        elif "target" in target:
            out["player"].add(power_id(m.group(1)))
        else:
            out["other"].add(power_id(m.group(1)))
    for m in re.finditer(r"ModelDb\.Power<(\w+)Power>\(\)", src):
        out["self"].add(power_id(m.group(1)))
    return {k: sorted(v) for k, v in out.items()}


def main():
    decomp = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "data", "generated-elite-mechanics.json")
    folder = os.path.join(decomp, "MegaCrit.Sts2.Core.Models.Monsters")
    encounters = json.load(open(os.path.join(ROOT, "data", "generated-encounters-db.json"), encoding="utf-8"))["encounters"]
    result = []
    for e in encounters:
        if e.get("roomType") not in ("Elite", "Boss"):
            continue
        monsters = []
        for cls in e.get("monsters", []):
            src = read_class(folder, cls)
            monsters.append({"className": cls, "id": monster_id(cls), "found": bool(src), "powers": powers_of(src)})
        result.append({"encounter": e["className"], "roomType": e["roomType"], "monsters": monsters})
    data = {
        "source": {"tool": "scripts/extract-elite-mechanics.py", "generatedAt": datetime.now(timezone.utc).isoformat()},
        "encounters": result,
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"{len(result)} elite/boss encounters -> {out}")


if __name__ == "__main__":
    main()
