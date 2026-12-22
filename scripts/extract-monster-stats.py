#!/usr/bin/env python3
"""Extract monster HP + intent data from decompiled StS2 C# model classes.

Source of truth: the game assembly sts2.dll, decompiled to C# via ilspycmd.
The monster *values* (HP ranges, per-intent damage) live in C# property
initializers in `MegaCrit.Sts2.Core.Models.Monsters.*`, which dnfile's
name-only metadata extraction (extract-assembly-types.py) cannot reach — so
this script parses the decompiled source instead.

Reproduce the decompile (one-time, requires dotnet + ilspycmd):
  brew install dotnet
  dotnet tool install -g ilspycmd
  export DOTNET_ROOT=/opt/homebrew/opt/dotnet/libexec
  export PATH="$PATH:$HOME/.dotnet/tools"
  ilspycmd "<...>/data_sts2_macos_arm64/sts2.dll" -p -o /tmp/sts2src

Then:
  python3 scripts/extract-monster-stats.py [DECOMPILED_DIR]

Writes data/generated-monsters-db.json (array of {name,minHp,maxHp,intents,...}).
Values are the NON-ascension base (the game scales up at higher ascension).
This is local rebuild tooling — extracted data stays local (data/ is untracked),
not distributed. No runtime dependency; pure stdlib.
"""
import json
import os
import re
import sys

DEFAULT_DIR = "/tmp/sts2src/MegaCrit.Sts2.Core.Models.Monsters"
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(PROJECT_ROOT, "data", "generated-monsters-db.json")
ENC_OUT_PATH = os.path.join(PROJECT_ROOT, "data", "generated-encounters-db.json")

# Encounter parsing (the identity bridge: encounter -> which monsters in the fight).
ENC_MONSTER_RE = re.compile(r"ModelDb\.Monster<(\w+)>\(\)")
ENC_ROOMTYPE_RE = re.compile(r"RoomType\s*=>\s*RoomType\.(\w+)")

# `int Name => <expr>;` arrow properties (HP + per-move damage/repeat live here).
PROP_RE = re.compile(r"\bint\s+(\w+)\s*=>\s*([^;]+);")
# GetValueIfAscension(<level>, <ascValue>, <baseValue>) -> baseValue (last int).
ASC_RE = re.compile(r"GetValueIfAscension\([^,]+,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)")
INT_RE = re.compile(r"^-?\d+$")
# Ordered intent constructors as they appear in the move state machine.
# Capture the FULL intent class name (e.g. SingleAttackIntent, MultiAttackIntent,
# BuffIntent, DefendIntent, DebuffIntent, HealIntent, EscapeIntent, ...).
INTENT_RE = re.compile(r"new\s+(\w*Intent)\s*\(([^)]*)\)")
HP_SENTINELS = {1, 999, 9999}  # invincible targets / dummies / non-combat


def humanize(class_name):
    # CalcifiedCultist -> "Calcified Cultist"
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", class_name).strip()


def resolve(expr, props, seen=None):
    """Resolve an int-property RHS expression to its base (non-ascension) value."""
    if seen is None:
        seen = set()
    expr = expr.strip()
    m = ASC_RE.search(expr)
    if m:
        return int(m.group(2))  # base (else) value
    if INT_RE.match(expr):
        return int(expr)
    # alias to another property (e.g. MaxInitialHp => MinInitialHp)
    if expr in props and expr not in seen:
        seen.add(expr)
        return resolve(props[expr], props, seen)
    # `Math.Max(A, B)` / arithmetic — grab first integer literal as a fallback hint
    nums = re.findall(r"-?\d+", expr)
    if nums:
        return int(nums[0])
    return None


def parse_monster(path):
    src = open(path, encoding="utf-8", errors="replace").read()
    cls = os.path.splitext(os.path.basename(path))[0]
    props = {name: rhs.strip() for name, rhs in PROP_RE.findall(src)}
    if "MinInitialHp" not in props:
        return None  # not a concrete combat monster model

    min_hp = resolve(props.get("MinInitialHp", ""), props)
    max_hp = resolve(props.get("MaxInitialHp", ""), props)
    if max_hp is None:
        max_hp = min_hp

    intents = []
    for cls_intent, args in INTENT_RE.findall(src):
        arg_list = [a.strip() for a in args.split(",") if a.strip()]
        # normalize: "SingleAttackIntent" -> "SingleAttack", "BuffIntent" -> "Buff"
        kind = cls_intent[:-6] if cls_intent.endswith("Intent") else cls_intent
        entry = {"type": kind}
        is_attack = "Attack" in cls_intent
        if is_attack and arg_list:
            dmg = resolve(arg_list[0], props)
            if dmg is not None:
                entry["damage"] = dmg
            if cls_intent.startswith("Multi") and len(arg_list) > 1:
                hits = resolve(arg_list[1], props)
                if hits is not None:
                    entry["hits"] = hits
                    if "damage" in entry:
                        entry["totalDamage"] = entry["damage"] * hits
        # de-dupe consecutive identical intents (state machines repeat refs)
        if not intents or intents[-1] != entry:
            intents.append(entry)

    special = (min_hp in HP_SENTINELS) if isinstance(min_hp, int) else True
    return {
        "name": humanize(cls),
        "className": cls,
        "minHp": min_hp,
        "maxHp": max_hp,
        "fixedHp": (min_hp == max_hp) if (min_hp is not None and max_hp is not None) else None,
        "special": special,  # dummies/invincible targets/non-combat
        "intents": intents,
    }


def parse_encounter(path):
    src = open(path, encoding="utf-8", errors="replace").read()
    cls = os.path.splitext(os.path.basename(path))[0]
    if "EncounterModel" not in src and "ModelDb.Monster<" not in src:
        return None
    rt = ENC_ROOMTYPE_RE.search(src)
    # unique monster class names, ordered by first appearance
    seen = []
    for m in ENC_MONSTER_RE.findall(src):
        if m not in seen:
            seen.append(m)
    if not seen:
        return None
    return {
        "name": humanize(cls),
        "className": cls,
        "roomType": rt.group(1) if rt else None,
        "monsters": seen,
    }


def extract_encounters(src_dir, monster_by_class):
    enc_dir = os.path.join(os.path.dirname(src_dir), "MegaCrit.Sts2.Core.Models.Encounters")
    if not os.path.isdir(enc_dir):
        return []
    out = []
    for fn in sorted(os.listdir(enc_dir)):
        if not fn.endswith(".cs"):
            continue
        rec = parse_encounter(os.path.join(enc_dir, fn))
        if not rec:
            continue
        # fold in real total HP range from the monster DB when all monsters resolve
        hp_lo = hp_hi = 0
        resolved = True
        for cn in rec["monsters"]:
            mm = monster_by_class.get(cn)
            if mm and isinstance(mm.get("minHp"), int) and not mm.get("special"):
                hp_lo += mm["minHp"]
                hp_hi += mm.get("maxHp") or mm["minHp"]
            else:
                resolved = False
        if resolved and rec["monsters"]:
            rec["totalHpRange"] = [hp_lo, hp_hi]
        out.append(rec)
    return out


def main():
    src_dir = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_DIR
    if not os.path.isdir(src_dir):
        sys.exit(f"ERROR: decompiled monster dir not found: {src_dir}\nRun ilspycmd first (see header).")
    monsters = []
    for fn in sorted(os.listdir(src_dir)):
        if not fn.endswith(".cs"):
            continue
        rec = parse_monster(os.path.join(src_dir, fn))
        if rec:
            monsters.append(rec)
    monsters.sort(key=lambda m: m["className"])
    db = {
        "source": {"from": "sts2.dll decompiled (ilspycmd)", "note": "non-ascension base values"},
        "monsters": monsters,
    }
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(db, f, ensure_ascii=False, indent=2)
        f.write("\n")
    combat = [m for m in monsters if not m["special"]]
    with_intents = [m for m in monsters if m["intents"]]
    print(f"monsters parsed: {len(monsters)}  combat (real HP): {len(combat)}  with intents: {len(with_intents)}")
    print(f"written: {os.path.relpath(OUT_PATH, PROJECT_ROOT)}")
    for m in monsters[:4]:
        print("  e.g.", m["name"], f"HP {m['minHp']}-{m['maxHp']}", "intents", m["intents"][:4])

    # Encounters (identity bridge): encounter -> monster list (+ total HP range).
    by_class = {m["className"]: m for m in monsters}
    encounters = extract_encounters(src_dir, by_class)
    enc_db = {
        "source": {"from": "sts2.dll decompiled (ilspycmd)", "note": "encounter -> monster roster"},
        "encounters": encounters,
    }
    with open(ENC_OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(enc_db, f, ensure_ascii=False, indent=2)
        f.write("\n")
    with_hp = [e for e in encounters if "totalHpRange" in e]
    print(f"encounters parsed: {len(encounters)}  with resolved total HP: {len(with_hp)}")
    print(f"written: {os.path.relpath(ENC_OUT_PATH, PROJECT_ROOT)}")
    for e in encounters[:4]:
        print("  e.g.", e["name"], f"[{e['roomType']}]", e["monsters"], e.get("totalHpRange", ""))


if __name__ == "__main__":
    main()
