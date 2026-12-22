#!/usr/bin/env python3
"""Classify what every player-available card does, from an ilspycmd decompilation of sts2.dll.

Usage: python3 scripts/extract-card-effects.py <decompiled-dir> [out.json]
  (decompile: ilspycmd -p -o <dir> sts2.dll -r <game data dir>; read-only)

For each card in the playable pools (all characters, colorless, curses, statuses, tokens, event and
quest cards) the script lists the game commands and hooks its class uses ("tokens") and sorts the card
into one category for the combat advisor:
  game     — only numbers the mod already exports (damage, block, Vulnerable/Weak/Strength vars);
  modeled  — effects the turn simulation models (energy, draw, self-damage, end-of-turn in hand,
             random exhaust of an Attack, Colossus, retaliation);
  approx   — effects valued roughly (other powers, generated cards, discard/select, upgrades, orbs,
             summons, stars, conditions);
  unknown  — a token the table below does not know.
The advisor reads the result (data/generated-card-effects.json) through src/advisor/card-effects.js.
"""
import json
import os
import re
import sys

POOLS = ["Ironclad", "Silent", "Defect", "Regent", "Necrobinder", "Colorless", "Curse", "Status",
         "Token", "Event", "Quest"]

# Commands that only animate or show something.
COSMETIC = {"CreatureCmd.TriggerAnim", "VfxCmd.PlayOnCreatureCenter", "VfxCmd.PlayOnCreature",
            "VfxCmd.PlayFullScreenInCombat", "VfxCmd.PlayVfx", "VfxCmd.GetSideCenterFloor", "SfxCmd.Play",
            "CardCmd.Preview", "CardCmd.PreviewCardPileAdd", "ForgeCmd.PlayCombatRoomForgeVfx",
            "PowerCmd.FindExistingInstanceForStacking"}
GAME = {"DamageCmd.Attack", "CreatureCmd.GainBlock"}
MODELED = {"PlayerCmd.GainEnergy", "CardPileCmd.Draw", "CardPileCmd.DrawWithoutBlockingOnOtherPlayers",
           "CreatureCmd.Damage", "HasTurnEndInHandEffect", "RandomExhaustAttack", "CardCmd.Exhaust",
           "Power:Colossus", "Power:FlameBarrier", "Power:Strength", "Power:Vulnerable", "Power:Weak",
           "Power:Dexterity"}
APPROX_CMDS = {"CardPileCmd.AddGeneratedCardToCombat", "CardPileCmd.AddGeneratedCardsToCombat",
               "CardPileCmd.Add", "CardCmd.Upgrade", "CardSelectCmd.FromHand", "CardSelectCmd.FromCombatPile",
               "CardSelectCmd.FromHandForDiscard", "CardSelectCmd.FromChooseACardScreen",
               "CardSelectCmd.FromHandForUpgrade", "CardCmd.Discard", "CardCmd.DiscardAndDraw",
               "OrbCmd.Channel", "OrbCmd.EvokeNext", "OrbCmd.Passive", "OrbCmd.AddSlots", "OrbCmd.RemoveSlots",
               "ForgeCmd.Forge", "PlayerCmd.GainStars", "OstyCmd.Summon", "CardCmd.AutoPlay",
               "CardPileCmd.AutoPlayFromDrawPile", "CardCmd.Transform", "CardCmd.TransformTo",
               "PowerCmd.ModifyAmount", "PowerCmd.Remove", "CreatureCmd.Heal", "CreatureCmd.Kill",
               "CreatureCmd.Stun", "CreatureCmd.LoseBlock", "CreatureCmd.GainMaxHp", "CreatureCmd.LoseMaxHp",
               "PlayerCmd.LoseEnergy", "PlayerCmd.EndTurn", "CardPileCmd.Shuffle", "CardCmd.ApplyKeyword",
               "CardCmd.Enchant", "CardCmd.ApplySingleTurnSly", "CardCmd.ApplySingleTurnRetain",
               "PlayerCmd.GainGold", "PlayerCmd.LoseGold", "PlayerCmd.CompleteQuest", "PotionCmd.TryToProcure",
               "CardPileCmd.RemoveFromDeck", "OnDrawEffect", "AfterCardPlayedHook", "PowerOther",
               "Conditional", "RandomTarget", "CostChange", "CreateShiv"}

# Overrides: not about this turn (art, upgrades, map/rest/event hooks) → ignored; the rest are tokens.
NEUTRAL_HOOKS = {"OnPlay", "OnUpgrade", "CanonicalVars", "ExtraHoverTips", "CanonicalKeywords", "GainsBlock",
                 "CanonicalTags", "MaxUpgradeLevel", "MultiplayerConstraint", "CanonicalStarCost",
                 "CanBeGeneratedInCombat", "ShouldGlowRedInternal", "ShouldGlowGoldInternal", "ExtraRunAssetPaths",
                 "VisualCardPool", "CanBeGeneratedByModifiers", "OnEnqueuePlayVfx", "PortraitPath", "PortraitPngPath",
                 "BetaPortraitPath", "HasBuiltInOverlay", "AddExtraArgsToDescription", "OrbEvokeType",
                 "AfterDowngraded", "AfterCloned", "AfterCreated", "Type", "TargetType", "TryModifyRestSiteOptions",
                 "ModifyUnknownMapPointRoomTypes", "ModifyNextEvent", "ModifyGeneratedMap", "ModifyGeneratedMapLate",
                 "AfterMapGenerated", "BeforeRoomEntered", "AfterCombatEnd", "BeforeCardRemoved",
                 "AfterTransformedFrom", "HasTurnEndInHandEffect", "HasStarCostX"}
MODELED |= {"Hook:OnTurnEndInHand", "Hook:BeforeSideTurnEnd", "Hook:HasEnergyCostX", "Hook:ShouldPlay"}
APPROX_CMDS |= {"Hook:IsPlayable", "Hook:AfterCardDrawn", "Hook:BeforeHandDraw", "Hook:AfterCardPlayed",
                "Hook:AfterCardPlayedLate", "Hook:AfterCardExhausted", "Hook:AfterAutoPostPlayPhaseEntered",
                "Hook:BeforeCardPlayed", "Hook:AfterCardEnteredCombat", "Hook:AfterDeath",
                "Hook:AfterCardChangedPiles", "Hook:AfterAttack", "Hook:AfterAutoPrePlayPhaseEnteredEarly",
                "Hook:GetResultLocationForCardPlay", "Hook:AfterCardGeneratedForCombat"}
HOOK_RE = re.compile(r"override [A-Za-z<>?,\. ]*? ([A-Z][A-Za-z]+)( =>|\()")

CMD_RE = re.compile(r"\b([A-Z][A-Za-z]*Cmd)\.([A-Z][A-Za-z]*)")
POWER_RE = re.compile(r"PowerCmd\.Apply<([A-Za-z]+)Power>")


def snake(name):
    return re.sub(r"(?<=[A-Za-z0-9])(?=[A-Z])", "_", name).upper()


def tokens_of(src, name):
    toks = set()
    for a, b in CMD_RE.findall(src):
        cmd = f"{a}.{b}"
        if cmd in COSMETIC:
            continue
        if cmd == "PowerCmd.Apply":
            continue
        toks.add(cmd)
    for power in POWER_RE.findall(src):
        # Every power is named (Power:Poison, Power:Focus…); which of them the simulation models is decided
        # in src/advisor/card-effects.js, so new modeling does not need a re-extraction.
        toks.add(f"Power:{power}")
    for hook, _ in HOOK_RE.findall(src):
        if hook not in NEUTRAL_HOOKS:
            toks.add(f"Hook:{hook}")
    if "HasTurnEndInHandEffect => true" in src:
        toks.add("HasTurnEndInHandEffect")
    if re.search(r"override\s+(async\s+)?Task\s+(AfterCardDrawn|OnDrawn|AfterDrawn)", src) or "InvokeDrawn" in src:
        toks.add("OnDrawEffect")
    if re.search(r"override\s+(async\s+)?Task\s+AfterCardPlayed", src):
        toks.add("AfterCardPlayedHook")
    if "CombatCardSelection.NextItem" in src and "CardType.Attack" in src and "CardCmd.Exhaust" in src:
        toks.add("RandomExhaustAttack")
    # Shivs are created through a static helper (Shiv.CreateInHand), not a *Cmd call.
    if "Shiv.CreateInHand" in src and name != "Shiv":
        toks.add("CreateShiv")
    if "TargetType.RandomEnemy" in src:
        toks.add("RandomTarget")
    if re.search(r"EnergyCost\.(SetThisTurn|SetUntilPlayed|AddThisTurn|Set)", src):
        toks.add("CostChange")
    # Self damage: CreatureCmd.Damage on the owner (Offering, Bloodletting) vs on an enemy.
    if "CreatureCmd.Damage" in toks and "Owner.Creature" not in src:
        toks.discard("CreatureCmd.Damage")
        toks.add("DamageCmd.Attack")
    return toks


def category(toks):
    toks = {t if t in MODELED or not t.startswith("Power:") else "PowerOther" for t in toks}
    if any(t not in GAME | MODELED | APPROX_CMDS for t in toks):
        return "unknown"
    if any(t in APPROX_CMDS for t in toks):
        return "approx"
    if any(t in MODELED for t in toks):
        return "modeled"
    return "game"


def main():
    src_dir = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "..", "data", "generated-card-effects.json")
    pools_dir = os.path.join(src_dir, "MegaCrit.Sts2.Core.Models.CardPools")
    cards_dir = os.path.join(src_dir, "MegaCrit.Sts2.Core.Models.Cards")
    cards = {}
    for pool in POOLS:
        text = open(os.path.join(pools_dir, f"{pool}CardPool.cs"), encoding="utf-8").read()
        for name in re.findall(r"ModelDb\.Card<([A-Za-z0-9]+)>", text):
            path = os.path.join(cards_dir, f"{name}.cs")
            if not os.path.exists(path):
                continue
            src = open(path, encoding="utf-8").read()
            toks = tokens_of(src, name)
            ctype = re.search(r"CardType\.([A-Za-z]+)", src)
            entry = cards.setdefault(f"CARD.{snake(name)}", {"class": name, "pools": [], "type": ctype.group(1) if ctype else None})
            entry["pools"].append(pool)
            entry["tokens"] = sorted(toks)
            entry["category"] = category(toks)
            entry["unplayable"] = "CardKeyword.Unplayable" in src
            # Базовые числа (для оценки случайных карт: Infernal Blade, автоигра верхней карты): Damage/Block/
            # Repeat из CanonicalVars, цена и редкость из конструктора.
            base = {}
            for var, key in (("DamageVar", "Damage"), ("BlockVar", "Block"), ("RepeatVar", "Repeat")):
                m = re.search(r"new " + var + r"\((\d+)m", src)
                if m:
                    base[key] = int(m.group(1))
            hits = re.search(r"WithHitCount\((\d+)\)", src)
            if hits and "Repeat" not in base:
                base["Repeat"] = int(hits.group(1))
            ctor = re.search(r"base\((-?\d+), CardType\.[A-Za-z]+, CardRarity\.([A-Za-z]+)", src)
            if ctor:
                base["cost"] = int(ctor.group(1))
                entry["rarity"] = ctor.group(2)
            entry["base"] = base
    summary = {}
    for c in cards.values():
        for pool in c["pools"]:
            summary.setdefault(pool, {}).setdefault(c["category"], 0)
            summary[pool][c["category"]] += 1
    json.dump({"source": "ilspycmd decompilation of sts2.dll (read-only)", "summary": summary, "cards": cards},
              open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    unknown = sorted({t for c in cards.values() for t in c["tokens"]
                      if t not in GAME | MODELED | APPROX_CMDS and not t.startswith("Power:")})
    print("unknown tokens:", unknown)


if __name__ == "__main__":
    main()
