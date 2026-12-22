#!/usr/bin/env python3
"""Extract which game hooks every relic overrides, from an ilspycmd decompilation of sts2.dll.

Usage: python3 scripts/extract-relic-hooks.py <decompiled-dir> [out.json]
  (decompile: ilspycmd -p -o <dir> sts2.dll -r <game data dir>; read-only)

Writes data/generated-relic-hooks.json: { RELIC_ID: {class, hooks[], vars{}, powers[], cmds[], random} }:
hooks — overridden methods; vars — CanonicalVars (name → value); powers — PowerCmd.Apply<X> targets;
cmds — game commands the relic calls; random — uses the combat RNG. src/advisor/relic-effects.js classifies
relics for the combat advisor from this file.
"""
import glob, json, os, re, sys
from datetime import datetime, timezone

IGNORED = {
    "Rarity", "CanonicalVars", "ShowCounter", "DisplayAmount", "IsStackable", "HasUponPickupEffect", "SpawnsPets",
    "AddsPet", "MerchantCost", "ExtraHoverTips", "HoverTipsExtra", "Title", "Description", "IconPath", "FlavorText",
    "InitInternalData", "IsAllowed", "IsAllowedInternal", "Pool", "ShouldFlash",
}
VAR_RE = re.compile(r"new (\w+?)Var(?:<(\w+)>)?\(\s*(?:\"(\w+)\"\s*,\s*)?(-?[\d.]+)m?")

def relic_id(cls):
    return "RELIC." + re.sub(r"(?<!^)(?=[A-Z])", "_", cls).upper()

def main():
    root = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "..", "data", "generated-relic-hooks.json")
    relics = {}
    for f in sorted(glob.glob(os.path.join(root, "MegaCrit.Sts2.Core.Models.Relics", "*.cs"))):
        cls = os.path.basename(f)[:-3]
        src = open(f, encoding="utf-8", errors="ignore").read()
        if not re.search(r"class\s+" + cls + r"\s*:\s*RelicModel", src):
            continue
        hooks = sorted(set(re.findall(r"(?:public|protected) override (?:async )?[\w<>\?,\. \[\]]+? (\w+)\(", src)) - IGNORED)
        vars_ = {}
        m = re.search(r"CanonicalVars\s*=>(.*?);\s*\n", src, re.S)
        if m:
            for kind, gen, name, val in VAR_RE.findall(m.group(1)):
                key = name or (gen if gen else kind)
                vars_[key] = float(val) if "." in val else int(val)
        powers = sorted(set(re.findall(r"PowerCmd\.Apply<(\w+)>", src)))
        cmds = sorted(set(re.findall(r"\b(\w+Cmd\.\w+)", src)))
        relics[relic_id(cls)] = {
            "class": cls, "hooks": hooks, "vars": vars_, "powers": powers, "cmds": cmds,
            "random": bool(re.search(r"\bRng\b|NextInt|NextFloat|TakeRandom|\.Random\(", src)),
        }
    data = {
        "source": "ilspycmd decompilation of sts2.dll (read-only)",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "relics": relics,
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    print(f"{len(relics)} relics -> {out}")

if __name__ == "__main__":
    main()
