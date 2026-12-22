#!/usr/bin/env python3
"""Extract which game hooks every power overrides, from an ilspycmd decompilation of sts2.dll.

Usage: python3 scripts/extract-power-hooks.py <decompiled-dir> [out.json]
  (decompile: ilspycmd -p -o <dir> sts2.dll -r <game data dir>; read-only)

Writes data/generated-power-hooks.json: { POWER_ID: {class, hooks[], monster} }, where `monster` marks powers
referenced by monster classes (MegaCrit.Sts2.Core.Models.Monsters). src/advisor/power-effects.js classifies
powers for the combat advisor from this file.
"""
import glob, json, os, re, sys
from datetime import datetime, timezone

IGNORED = {
    "Type", "StackType", "ShouldScaleInMultiplayer", "GetScaledAmountForMultiplayer", "InitInternalData",
    "DisplayAmount", "IsInstanced", "AmountLabelColor", "ShouldPlayVfx", "OwnerIsSecondaryEnemy",
    "ShouldPowerBeRemovedAfterOwnerDeath", "ShouldOwnerDeathTriggerFatal", "InstanceType", "AllowNegative",
    "HoverTipsExtra", "IsVisibleInternal", "Title", "Description", "ExtraHoverTips", "CanonicalVars",
    "SmartDescriptionLocKey", "DescriptionLocKey", "IconPath", "CustomPackedIconPath", "IsDebuff", "StackLimit",
    "ShouldFlash",
}

def power_id(cls):
    return "POWER." + re.sub(r"(?<!^)(?=[A-Z])", "_", cls).upper()

def main():
    root = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "..", "data", "generated-power-hooks.json")
    used = set()
    for f in glob.glob(os.path.join(root, "MegaCrit.Sts2.Core.Models.Monsters", "*.cs")):
        used |= set(re.findall(r"<(\w+Power)>", open(f, encoding="utf-8", errors="ignore").read()))
    powers = {}
    for f in sorted(glob.glob(os.path.join(root, "MegaCrit.Sts2.Core.Models.Powers", "*.cs"))):
        cls = os.path.basename(f)[:-3]
        src = open(f, encoding="utf-8", errors="ignore").read()
        if not re.search(r"class\s+" + cls + r"\b", src):
            continue
        hooks = sorted(set(re.findall(r"public override (?:async )?[\w<>\?,\. \[\]]+? (\w+)\(", src)) - IGNORED)
        powers[power_id(cls)] = {"class": cls, "hooks": hooks, "monster": cls in used}
    data = {
        "source": "ilspycmd decompilation of sts2.dll (read-only)",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "powers": powers,
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"{len(powers)} powers, {sum(p['monster'] for p in powers.values())} used by monsters -> {out}")

if __name__ == "__main__":
    main()
