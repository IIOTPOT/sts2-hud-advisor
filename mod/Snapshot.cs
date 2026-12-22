// STS2 HUD Bridge — snapshot builder (read-only), written against sts2.dll v0.111.1.
//
// Classifies the active screen via ActiveScreenContext.GetCurrentScreen() (the game's own
// "top-most screen" resolver) and reads the run context + screen-specific offer through the
// public model API. Private screen fields (the offered options live only on the overlay node)
// are read through exactly named, type-checked FieldInfo handles resolved once; if the game
// renames one, the snapshot reports it under "debug" instead of guessing.
//
// READ-ONLY: only getters and field reads; never calls game actions, never writes game state.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using MegaCrit.Sts2.Core.CardSelection;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Entities.CardRewardAlternatives;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Merchant;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.RestSite;
using MegaCrit.Sts2.Core.Events;
using MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent;
using MegaCrit.Sts2.Core.Hooks;
using MegaCrit.Sts2.Core.Localization;
using MegaCrit.Sts2.Core.Localization.DynamicVars;
using MegaCrit.Sts2.Core.Map;
using MegaCrit.Sts2.Core.Nodes.Combat;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Models.Powers;
using MegaCrit.Sts2.Core.MonsterMoves.Intents;
using MegaCrit.Sts2.Core.MonsterMoves.MonsterMoveStateMachine;
using MegaCrit.Sts2.Core.Nodes.Events.Custom.CrystalSphere;
using MegaCrit.Sts2.Core.Nodes.Rewards;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.Map;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Shops;
using MegaCrit.Sts2.Core.Nodes.Screens.TreasureRoomRelic;
using MegaCrit.Sts2.Core.Rewards;
using MegaCrit.Sts2.Core.Rooms;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.ValueProps;

namespace StsHudBridge;

public static class Snapshot
{
    // 0.3: + block "combat" on screenType "combat" (hand, energy, player, enemies with intents).
    // 0.3.1: + combat.turnState / combat.actions (whose turn, dealing, actions resolving) and
    // combat.potions (with their numbers). All 0.2 fields are unchanged.
    // 0.3.2: CalculatedDamage gets value/vs like Damage (per target, with damage caps such as
    // Hard To Kill); powers get displayAmount and description.
    // 0.3.3: + block "rest" on screenType "rest" (rest-site options with IsEnabled, heal amount,
    // upgradable deck indices, distances to boss/elite/rest/shop on the act map), + block "rewards"
    // on screenType "rewards" (unclaimed reward buttons: potion/relic/gold/card…), + event option
    // "wouldKill" (the game's own red-flash check). All earlier fields are unchanged.
    // 0.3.4: + block "map" on screenType "map" (the current act's map graph: nodes with type and
    // visited flag, child links, current point, travelable points, boss encounter of the act).
    // (additive, schema unchanged) combat.enemies[].followUp: the enemy's possible next moves
    // after the current one, with intents (see FollowUps); powers[].facing for Surrounded.
    // 0.3.5: + block "crystalSphere" on screenType "crystal_sphere" (Crystal Sphere minigame):
    // only what the player sees — fog per cell, items on uncovered cells (type, rarity, which part),
    // divinations left, selected tool. Hidden cell contents are NOT exported.
    // 0.3.7: combat.orbs / orbSlots (Defect) and combat.osty (Necrobinder), read only; additive.
    // 0.3.8: + block "deckSelect" on screenType "deck_select" (pick a card from the deck: event
    // enchant/upgrade/remove/transform, campfire Smith, shop removal): kind, purpose (prompt key),
    // min/maxSelect, eventId, enchantment id/name/amount, cards with base cost, keywords, vars.
    // 0.3.6: lighter writer, no content change: compact JSON (no indentation), the file is written
    // only when the content changed (+ keep-alive every 2 s), adaptive poll rate, and a "perf" block
    // (poll interval, counters, snapshot build/serialize time) next to ts/seq. Card names are cached
    // per game language (the title text depends only on the card id).
    // 0.3.13: hand[].affliction / afflictionAmount (card afflictions from enemy powers) and
    // playedThisTurn.bound (Bound cards played this turn); additive, read only.
    // 0.3.14: screenType "combat_card_select" — a card choice inside combat (take from the draw/discard
    // pile: Tutor, Dredge, Foregone Conclusion, Stratagem…; transform/exhaust from a pile: Seance, Charge,
    // Cleanse; choose one of offered cards: Discovery, Attack Potion…; pick cards in the hand: discard,
    // exhaust, upgrade…). The "combat" block is exported as on the combat screen, plus block
    // "combatSelect": kind (pile | grid | choose | hand), pile, prompt table/key/text, min/max, the cards
    // on offer with combat numbers, the card resolving now (play pile). Read only.
    // 0.3.15: combat.enemies[].script — the enemy's move state machine as it stands: current state id,
    // its follow-up id, the move log (StateLog, for "cannot repeat" / cooldown / "only once"), whether
    // the first move was performed, the creature's slot, and the monster's own int/bool fields
    // (counters and flags its conditional branches read: respawns, curse counter, "is front"…).
    // Read only: reflection reads of fields; no lambda, RNG or game method is invoked.
    // 0.3.16: cards carry the enchantment's amount and whether it still works this combat (Swift draws and Sown
    // gives energy only on the first play); Unleash / Protector damage is counted with Osty as the dealer.
    // 0.3.17: other calculated vars also per enemy ("vs": Beat into Shape forges by the hits the target took this
    // turn); pile cards carry extra plays (replays) like hand cards.
    public const string Schema = "sts-hud-bridge/0.3.17";

    public static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = false };

    // Card id → localized title, for the current game language (TitleLocString has no variables).
    private static readonly Dictionary<string, string?> CardTitles = new();
    private static string? _cardTitlesLanguage;

    // ---- exactly named private fields (sts2 v0.111.1) -----------------------------------
    private static readonly FieldHandle<IReadOnlyList<CardCreationResult>> CardRewardOptions =
        new(typeof(NCardRewardSelectionScreen), "_options");
    private static readonly FieldHandle<IReadOnlyList<CardRewardAlternative>> CardRewardExtras =
        new(typeof(NCardRewardSelectionScreen), "_extraOptions");
    private static readonly FieldHandle<IReadOnlyList<CardModel>> ChooseCardCards =
        new(typeof(NChooseACardSelectionScreen), "_cards");
    private static readonly FieldHandle<bool> ChooseCardCanSkip =
        new(typeof(NChooseACardSelectionScreen), "_canSkip");
    // "Pick a card from your deck" grids (events, campfire Smith, shop removal): the cards on
    // offer live in the shared base; the prompt (TO_ENCHANT/TO_UPGRADE/...) and counts in _prefs.
    private static readonly FieldHandle<IReadOnlyList<CardModel>> GridCards =
        new(typeof(NCardGridSelectionScreen), "_cards");
    private static readonly FieldHandle<CardSelectorPrefs> EnchantPrefs = new(typeof(NDeckEnchantSelectScreen), "_prefs");
    private static readonly FieldHandle<CardSelectorPrefs> UpgradePrefs = new(typeof(NDeckUpgradeSelectScreen), "_prefs");
    private static readonly FieldHandle<CardSelectorPrefs> TransformPrefs = new(typeof(NDeckTransformSelectScreen), "_prefs");
    private static readonly FieldHandle<CardSelectorPrefs> DeckPrefs = new(typeof(NDeckCardSelectScreen), "_prefs");
    private static readonly FieldHandle<EnchantmentModel> EnchantModel = new(typeof(NDeckEnchantSelectScreen), "_enchantment");
    private static readonly FieldHandle<int> EnchantAmount = new(typeof(NDeckEnchantSelectScreen), "_enchantmentAmount");
    // In-combat card choices (0.3.14): which pile and the prompt; the hand selection mode of NPlayerHand.
    private static readonly FieldHandle<CardPile> CombatPilePile = new(typeof(NCombatPileCardSelectScreen), "_pile");
    private static readonly FieldHandle<CardSelectorPrefs> CombatPilePrefs = new(typeof(NCombatPileCardSelectScreen), "_prefs");
    private static readonly FieldHandle<CardSelectorPrefs> SimpleGridPrefs = new(typeof(NSimpleCardSelectScreen), "_prefs");
    private static readonly FieldHandle<CardSelectorPrefs> HandPrefs = new(typeof(NPlayerHand), "_prefs");
    private static readonly FieldHandle<Func<CardModel, bool>> HandFilter = new(typeof(NPlayerHand), "_currentSelectionFilter");
    private static readonly FieldHandle<List<CardModel>> HandSelected = new(typeof(NPlayerHand), "_selectedCards");
    private static readonly FieldHandle<IReadOnlyList<RelicModel>> ChooseRelicRelics =
        new(typeof(NChooseARelicSelection), "_relics");
    // EventModel.CurrentOptions lazily allocates; read the backing field to stay side-effect free.
    private static readonly FieldHandle<List<EventOption>> EventCurrentOptions =
        new(typeof(EventModel), "_currentOptions");
    // Reward buttons still on the rewards screen (claimed ones are removed from this list).
    private static readonly FieldHandle<List<Godot.Control>> RewardButtons =
        new(typeof(NRewardsScreen), "_rewardButtons");
    private static readonly FieldHandle<List<Godot.Control>> SkippedRewardButtons =
        new(typeof(NRewardsScreen), "_skippedRewardButtons");
    // The Crystal Sphere overlay keeps its minigame model only in this private field.
    private static readonly FieldHandle<CrystalSphereMinigame> CrystalSphereEntity =
        new(typeof(NCrystalSphereScreen), "_entity");

    public static Dictionary<string, object?> Build()
    {
        var debug = new List<string>();
        var language = Safe(() => LocManager.Instance?.Language);
        if (language != _cardTitlesLanguage)
        {
            CardTitles.Clear();
            _cardTitlesLanguage = language;
        }
        var snap = new Dictionary<string, object?>
        {
            ["schema"] = Schema,
            ["mod"] = new Dictionary<string, object?> { ["id"] = ModEntry.ModId, ["version"] = ModEntry.ModVersion },
            ["affects_gameplay"] = false,
        };

        RunState? runState = null;
        Player? me = null;
        try
        {
            if (RunManager.Instance.IsInProgress)
            {
                // Public getter (used by the game's own dev console); returns the live RunState.
                runState = RunManager.Instance.DebugOnlyGetState();
                if (runState != null) me = LocalContext.GetMe(runState);
            }
        }
        catch (Exception e) { debug.Add("run: " + e.Message); }

        object? screen = null;
        try { screen = ActiveScreenContext.Instance.GetCurrentScreen(); }
        catch (Exception e) { debug.Add("screen: " + e.Message); }

        snap["inRun"] = runState != null && me != null;
        snap["screen"] = screen?.GetType().Name;

        string screenType;
        try { screenType = ReadScreen(screen, runState, me, snap, debug); }
        catch (Exception e) { screenType = "other"; debug.Add("screen-read: " + e.Message); }
        snap["screenType"] = screenType;

        if (runState != null && me != null)
        {
            try { snap["run"] = ReadRun(runState, me); }
            catch (Exception e) { debug.Add("run-read: " + e.Message); }
        }

        snap["debug"] = debug;
        return snap;
    }

    // ---- screens ------------------------------------------------------------------------

    private static string ReadScreen(object? screen, RunState? runState, Player? me, Dictionary<string, object?> snap, List<string> debug)
    {
        switch (screen)
        {
            case NCardRewardSelectionScreen s:
            {
                var options = CardRewardOptions.Get(s, debug);
                var extras = CardRewardExtras.Get(s, debug);
                snap["cardReward"] = new Dictionary<string, object?>
                {
                    ["cards"] = options?.Select(o => Card(o.Card)).ToList() ?? new List<Dictionary<string, object?>>(),
                    ["canSkip"] = extras?.Any(a => string.Equals(a.OptionId, "Skip", StringComparison.OrdinalIgnoreCase)),
                    ["canReroll"] = extras?.Any(a => string.Equals(a.OptionId, "REROLL", StringComparison.OrdinalIgnoreCase)),
                    ["alternatives"] = extras?.Select(a => a.OptionId).ToList(),
                };
                return "card_reward";
            }
            case NCombatPileCardSelectScreen s when InCombat(me):
                return CombatSelect(snap, me!, "pile", GridCards.Get(s, debug), CombatPilePrefs.Get(s, debug),
                    Safe(() => CombatPilePile.Get(s, debug)?.Type.ToString()), null, debug);
            case NSimpleCardSelectScreen s when InCombat(me):
                return CombatSelect(snap, me!, "grid", GridCards.Get(s, debug), SimpleGridPrefs.Get(s, debug), null, null, debug);
            case NChooseACardSelectionScreen s when InCombat(me):
            {
                var cards = ChooseCardCards.Get(s, debug);
                snap["cardChoice"] = new Dictionary<string, object?>
                {
                    ["cards"] = cards?.Select(Card).ToList() ?? new List<Dictionary<string, object?>>(),
                    ["canSkip"] = ChooseCardCanSkip.GetNullable(s, debug),
                    ["room"] = RoomType(runState),
                };
                return CombatSelect(snap, me!, "choose", cards, null, null, ChooseCardCanSkip.GetNullable(s, debug), debug);
            }
            case NChooseACardSelectionScreen s:
            {
                var cards = ChooseCardCards.Get(s, debug);
                snap["cardChoice"] = new Dictionary<string, object?>
                {
                    ["cards"] = cards?.Select(Card).ToList() ?? new List<Dictionary<string, object?>>(),
                    ["canSkip"] = ChooseCardCanSkip.GetNullable(s, debug),
                    ["room"] = RoomType(runState),
                };
                return "card_choice";
            }
            case NDeckEnchantSelectScreen s:
                snap["deckSelect"] = ReadDeckSelect(s, "enchant", EnchantPrefs.Get(s, debug), runState, debug,
                    EnchantModel.Get(s, debug), EnchantAmount.Get(s, debug));
                return "deck_select";
            case NDeckUpgradeSelectScreen s:
                snap["deckSelect"] = ReadDeckSelect(s, "upgrade", UpgradePrefs.Get(s, debug), runState, debug);
                return "deck_select";
            case NDeckTransformSelectScreen s:
                snap["deckSelect"] = ReadDeckSelect(s, "transform", TransformPrefs.Get(s, debug), runState, debug);
                return "deck_select";
            case NDeckCardSelectScreen s:
                snap["deckSelect"] = ReadDeckSelect(s, "deck", DeckPrefs.Get(s, debug), runState, debug);
                return "deck_select";
            case NChooseARelicSelection s:
            {
                var relics = ChooseRelicRelics.Get(s, debug);
                snap["relicChoice"] = new Dictionary<string, object?>
                {
                    ["source"] = "choose",
                    ["relics"] = relics?.Select(Relic).ToList() ?? new List<Dictionary<string, object?>>(),
                    ["canSkip"] = true, // NChooseARelicSelection always shows its skip button
                    ["room"] = RoomType(runState),
                };
                return "relic_choice";
            }
            case NTreasureRoom:
            case NTreasureRoomRelicCollection:
            {
                var relics = RunManager.Instance.TreasureRoomRelicSynchronizer?.CurrentRelics;
                if (relics == null || relics.Count == 0) return "treasure";
                snap["relicChoice"] = new Dictionary<string, object?>
                {
                    ["source"] = "treasure",
                    ["relics"] = relics.Select(Relic).ToList(),
                    ["canSkip"] = false,
                    ["room"] = RoomType(runState),
                };
                return "relic_choice";
            }
            case NMerchantInventory inv:
                snap["shop"] = ReadShop(inv.Inventory, debug);
                return "shop";
            case NMerchantRoom:
                return "merchant";
            case NEventRoom:
            {
                snap["event"] = ReadEvent(runState, me, debug);
                return "event";
            }
            case NRewardsScreen s:
            {
                try { snap["rewards"] = ReadRewards(s, debug); }
                catch (Exception e) { debug.Add("rewards-read: " + e.Message); }
                return "rewards";
            }
            case NMapScreen:
            {
                if (runState != null)
                {
                    try { snap["map"] = ReadMap(runState, debug); }
                    catch (Exception e) { debug.Add("map-read: " + e.Message); }
                }
                return "map";
            }
            case NCombatRoom:
            {
                if (me != null)
                {
                    // Cards being picked in the hand (discard, exhaust, upgrade… prompts): same combat block.
                    var hand = Safe(() => NPlayerHand.Instance);
                    if (hand != null && Safe(() => (bool?)hand.IsInCardSelection) == true)
                    {
                        var pcs = me.PlayerCombatState;
                        var filter = HandFilter.Get(hand, debug);
                        var eligible = pcs == null ? null : Safe(() => pcs.Hand.Cards.Where(c => filter == null || filter(c)).ToList());
                        var selected = HandSelected.Get(hand, debug);
                        var kind = CombatSelect(snap, me, "hand", eligible, HandPrefs.Get(hand, debug), "Hand", null, debug);
                        if (snap["combatSelect"] is Dictionary<string, object?> sel)
                        {
                            sel["mode"] = Safe(() => hand.CurrentMode.ToString());
                            sel["selected"] = selected?.Select(c => c.Id.ToString()).ToList();
                        }
                        return kind;
                    }
                    try { snap["combat"] = ReadCombat(me, debug); }
                    catch (Exception e) { debug.Add("combat-read: " + e.Message); }
                }
                return "combat";
            }
            case NRestSiteRoom:
            {
                if (runState != null && me != null)
                {
                    try { snap["rest"] = ReadRest(runState, me, debug); }
                    catch (Exception e) { debug.Add("rest-read: " + e.Message); }
                }
                return "rest";
            }
            case NCrystalSphereScreen s:
            {
                var game = CrystalSphereEntity.Get(s, debug);
                if (game == null) return "other";
                try { snap["crystalSphere"] = ReadCrystalSphere(game); }
                catch (Exception e) { debug.Add("crystal-sphere-read: " + e.Message); return "other"; }
                return "crystal_sphere";
            }
            case null:
                return runState == null ? "menu" : "other";
            default:
                return runState == null ? "menu" : "other";
        }
    }

    // Crystal Sphere: export ONLY what the player can see. Fog per cell as rows of chars
    // ('#' fogged, '.' uncovered and empty, 'o' uncovered with an item part); for every uncovered
    // item part: the item (numbered by first appearance, not by its hidden list order), its kind
    // and the part's offset inside the item (the visible image fragment shows that). Contents and
    // positions of fogged cells/items are never read into the snapshot.
    private static Dictionary<string, object?> ReadCrystalSphere(CrystalSphereMinigame game)
    {
        var size = game.GridSize;
        var rows = new List<string>();
        var parts = new List<Dictionary<string, object?>>();
        var visibleItems = new List<CrystalSphereItem>();
        for (int y = 0; y < size.Y; y++)
        {
            var row = new System.Text.StringBuilder();
            for (int x = 0; x < size.X; x++)
            {
                var cell = game.cells[x, y];
                if (cell.IsHidden) { row.Append('#'); continue; }
                var item = cell.Item;
                if (item == null) { row.Append('.'); continue; }
                row.Append('o');
                int index = visibleItems.IndexOf(item);
                if (index < 0) { visibleItems.Add(item); index = visibleItems.Count - 1; }
                parts.Add(new Dictionary<string, object?>
                {
                    ["x"] = x,
                    ["y"] = y,
                    ["item"] = index,
                    ["dx"] = x - item.Position.X,
                    ["dy"] = y - item.Position.Y,
                });
            }
            rows.Add(row.ToString());
        }
        var items = visibleItems.Select((item, index) =>
        {
            var info = item.ToSerializable(); // pure: builds a small struct describing the kind
            bool allClear = true;
            for (int i = 0; i < item.Size.X; i++)
                for (int j = 0; j < item.Size.Y; j++)
                    if (game.cells[item.Position.X + i, item.Position.Y + j].IsHidden) allClear = false;
            return new Dictionary<string, object?>
            {
                ["item"] = index,
                ["type"] = info.type.ToString(),
                ["rarity"] = info.type == CrystalSphereItemType.CardReward ? info.cardRarity.ToString()
                    : info.type == CrystalSphereItemType.Potion ? info.potionRarity.ToString() : null,
                ["bigGold"] = info.type == CrystalSphereItemType.Gold ? info.isBigGold : null,
                ["good"] = item.IsGood,
                ["w"] = item.Size.X,
                ["h"] = item.Size.Y,
                ["revealed"] = allClear,
            };
        }).ToList();
        return new Dictionary<string, object?>
        {
            ["width"] = size.X,
            ["height"] = size.Y,
            ["rows"] = rows,
            ["parts"] = parts,
            ["items"] = items,
            ["divinationsLeft"] = game.DivinationCount,
            ["tool"] = game.CrystalSphereTool.ToString().ToLowerInvariant(),
            ["finished"] = game.IsFinished,
        };
    }

    private static Dictionary<string, object?> ReadShop(MerchantInventory? inv, List<string> debug)
    {
        var shop = new Dictionary<string, object?>();
        if (inv == null) { debug.Add("shop: inventory null"); return shop; }
        shop["cards"] = inv.CharacterCardEntries.Select(e => ShopCard(e, false))
            .Concat(inv.ColorlessCardEntries.Select(e => ShopCard(e, true)))
            .Where(x => x != null).ToList();
        shop["relics"] = inv.RelicEntries.Where(e => e.IsStocked && e.Model != null)
            .Select(e => WithCost(Relic(e.Model!), e)).ToList();
        shop["potions"] = inv.PotionEntries.Where(e => e.IsStocked && e.Model != null)
            .Select(e => WithCost(Potion(e.Model!), e)).ToList();
        var removal = inv.CardRemovalEntry;
        shop["cardRemoval"] = removal == null ? null : new Dictionary<string, object?>
        {
            ["available"] = removal.IsStocked,
            ["cost"] = SafeCost(removal),
        };
        return shop;
    }

    private static Dictionary<string, object?>? ShopCard(MerchantCardEntry e, bool colorless)
    {
        var card = e.CreationResult?.Card;
        if (!e.IsStocked || card == null) return null;
        var d = WithCost(Card(card), e);
        d["onSale"] = e.IsOnSale;
        d["colorless"] = colorless;
        return d;
    }

    private static Dictionary<string, object?> WithCost(Dictionary<string, object?> d, MerchantEntry e)
    {
        d["cost"] = SafeCost(e);
        d["affordable"] = Safe(() => (bool?)e.EnoughGold);
        return d;
    }

    private static int? SafeCost(MerchantEntry e) => Safe(() => (int?)e.Cost);

    private static bool InCombat(Player? me) =>
        me != null && Safe(() => (bool?)(me.PlayerCombatState != null && me.Creature?.CombatState != null)) == true;

    // In-combat card choice: combat block as usual + what is offered and why. Cards carry combat numbers
    // (cost with modifiers, vars with Strength/Dexterity, damage vs each enemy) like hand cards.
    private static string CombatSelect(Dictionary<string, object?> snap, Player me, string kind, IReadOnlyList<CardModel>? cards,
        CardSelectorPrefs? prefs, string? pile, bool? canSkip, List<string> debug)
    {
        try { snap["combat"] = ReadCombat(me, debug); }
        catch (Exception e) { debug.Add("combat-read: " + e.Message); }
        var sel = new Dictionary<string, object?> { ["kind"] = kind, ["pile"] = pile };
        try
        {
            var pcs = me.PlayerCombatState;
            var cs = me.Creature?.CombatState;
            var enemies = cs?.Enemies.Where(e => e != null && e.IsAlive).ToList() ?? new List<Creature>();
            if (prefs is CardSelectorPrefs p)
            {
                sel["promptTable"] = Safe(() => p.Prompt?.LocTable);
                sel["purpose"] = Safe(() => p.Prompt?.LocEntryKey);
                sel["prompt"] = Safe(() => p.Prompt?.GetFormattedText());
                sel["minSelect"] = Safe(() => (int?)p.MinSelect);
                sel["maxSelect"] = Safe(() => (int?)p.MaxSelect);
                sel["cancelable"] = Safe(() => (bool?)p.Cancelable);
            }
            else
            {
                sel["minSelect"] = canSkip == true ? 0 : 1;
                sel["maxSelect"] = 1;
                sel["canSkip"] = canSkip;
            }
            // The card or potion whose effect opened the choice is in the play pile while it resolves.
            sel["resolving"] = pcs == null ? null : Safe(() => pcs.PlayPile.Cards.Select(c => c.Id.ToString()).ToList());
            sel["cards"] = cards == null || cs == null ? new List<Dictionary<string, object?>>()
                : cards.Select(c => HandCard(c, me, cs, enemies, debug)).ToList();
        }
        catch (Exception e) { debug.Add("combat-select: " + e.Message); }
        snap["combatSelect"] = sel;
        return "combat_card_select";
    }

    // Deck card picker. purpose: the prompt key (TO_ENCHANT, TO_UPGRADE, TO_REMOVE, TO_TRANSFORM...);
    // kind: the screen class. Cards carry base cost, keywords and base vars (out of combat: no
    // Strength etc.), enough to value a card per play. Read-only.
    private static Dictionary<string, object?> ReadDeckSelect(NCardGridSelectionScreen s, string kind, CardSelectorPrefs prefs,
        RunState? runState, List<string> debug, EnchantmentModel? enchantment = null, int amount = 0)
    {
        var cards = GridCards.Get(s, debug);
        var d = new Dictionary<string, object?>
        {
            ["kind"] = kind,
            ["purpose"] = Safe(() => prefs.Prompt?.LocEntryKey),
            ["minSelect"] = Safe(() => (int?)prefs.MinSelect),
            ["maxSelect"] = Safe(() => (int?)prefs.MaxSelect),
            ["cancelable"] = Safe(() => (bool?)prefs.Cancelable),
            ["room"] = RoomType(runState),
            ["eventId"] = Safe(() => runState?.CurrentRoom is EventRoom er ? (er.CanonicalEvent?.Id.ToString()) : null),
            ["cards"] = cards?.Select(DeckCard).ToList() ?? new List<Dictionary<string, object?>>(),
        };
        if (enchantment != null)
        {
            d["enchantment"] = Safe(() => enchantment.Id.ToString());
            d["enchantmentName"] = Text(Safe(() => enchantment.Title));
            d["enchantmentAmount"] = amount;
        }
        return d;
    }

    private static Dictionary<string, object?> DeckCard(CardModel c)
    {
        var d = Card(c);
        d["cost"] = Safe(() => (int?)c.EnergyCost.GetWithModifiers(CostModifiers.None));
        d["costsX"] = Safe(() => (bool?)c.EnergyCost.CostsX);
        d["keywords"] = Safe(() => c.Keywords.Select(k => k.ToString()).ToList());
        var vars = new Dictionary<string, object?>();
        try
        {
            foreach (var pair in c.DynamicVars)
                vars[pair.Key] = (int)pair.Value.BaseValue;
        }
        catch { }
        d["vars"] = vars;
        return d;
    }

    private static Dictionary<string, object?> ReadEvent(RunState? runState, Player? me, List<string> debug)
    {
        var ev = new Dictionary<string, object?>();
        if (runState?.CurrentRoom is not EventRoom room) { debug.Add("event: current room is not EventRoom"); return ev; }
        EventModel? model = null;
        try { model = room.LocalMutableEvent; } catch (Exception e) { debug.Add("event model: " + e.Message); }
        model ??= room.CanonicalEvent;
        if (model == null) return ev;
        ev["id"] = model.Id.ToString();
        ev["name"] = Text(model.Title);
        ev["finished"] = Safe(() => (bool?)model.IsFinished);
        var options = EventCurrentOptions.Get(model, debug);
        ev["options"] = options?.Select((o, i) => new Dictionary<string, object?>
        {
            ["index"] = i,
            ["key"] = o.TextKey,
            ["title"] = Text(o.Title),
            ["description"] = Text(o.Description),
            ["locked"] = o.IsLocked,
            ["proceed"] = o.IsProceed,
            ["relic"] = o.Relic?.Id.ToString(),
            // The game's own check that makes the option flash red (HP or Max HP too low to survive it).
            ["wouldKill"] = me == null || o.WillKillPlayer == null ? null : Safe(() => (bool?)o.WillKillPlayer(me)),
        }).ToList() ?? new List<Dictionary<string, object?>>();
        return ev;
    }

    // ---- rest site (read-only) ------------------------------------------------------------
    //
    // RestSiteRoom.Options is the synchronizer's list for the local player (the same list the buttons
    // are built from); IsEnabled and GetHealAmount are the getters the buttons/description use.

    private static Dictionary<string, object?> ReadRest(RunState rs, Player me, List<string> debug)
    {
        var rest = new Dictionary<string, object?>();
        if (rs.CurrentRoom is not RestSiteRoom room) { debug.Add("rest: current room is not RestSiteRoom"); return rest; }
        var options = Safe(() => room.Options);
        rest["options"] = options?.Select(o => new Dictionary<string, object?>
        {
            ["id"] = o.OptionId,
            ["title"] = Text(Safe(() => o.Title)),
            // Mend's description getter caches per-target text; skip it (co-op only).
            ["description"] = o.OptionId == "MEND" ? null : Text(Safe(() => o.Description)),
            ["enabled"] = Safe(() => (bool?)o.IsEnabled),
        }).ToList() ?? new List<Dictionary<string, object?>>();
        rest["healAmount"] = Safe(() => (int?)HealRestSiteOption.GetHealAmount(me));
        rest["upgradable"] = me.Deck.Cards.Select((c, i) => (c, i)).Where(x => Safe(() => x.c.IsUpgradable)).Select(x => x.i).ToList();
        rest["ahead"] = ReadAhead(rs, debug);
        return rest;
    }

    // Distances in floors from the current map point along the act map's child links (the boss
    // point is linked as a child of the last row). eliteAvoidable: some path to the boss has no elite.
    private static Dictionary<string, object?>? ReadAhead(RunState rs, List<string> debug)
    {
        try
        {
            var map = rs.Map;
            var cur = rs.CurrentMapPoint;
            if (map == null || cur == null) return null;
            var boss = Safe(() => map.BossMapPoint);
            var dist = new Dictionary<MapPoint, int> { [cur] = 0 };
            var queue = new Queue<MapPoint>();
            queue.Enqueue(cur);
            while (queue.Count > 0)
            {
                var p = queue.Dequeue();
                foreach (var c in p.Children)
                {
                    if (c == null || dist.ContainsKey(c)) continue;
                    dist[c] = dist[p] + 1;
                    queue.Enqueue(c);
                }
            }
            int? Nearest(MapPointType t)
            {
                int? best = null;
                foreach (var kv in dist)
                    if (kv.Value > 0 && kv.Key.PointType == t && (best == null || kv.Value < best)) best = kv.Value;
                return best;
            }
            int? bossIn = null;
            if (boss != null) bossIn = dist.TryGetValue(boss, out var bd) ? bd : boss.coord.row - cur.coord.row;
            bool? eliteAvoidable = boss == null ? null : ReachesAvoiding(cur, boss, MapPointType.Elite);
            return new Dictionary<string, object?>
            {
                ["row"] = cur.coord.row,
                ["bossIn"] = bossIn,
                ["eliteIn"] = Nearest(MapPointType.Elite),
                ["restIn"] = Nearest(MapPointType.RestSite),
                ["shopIn"] = Nearest(MapPointType.Shop),
                ["eliteAvoidable"] = eliteAvoidable,
                ["next"] = cur.Children.Where(c => c != null).Select(c => c.PointType.ToString()).ToList(),
            };
        }
        catch (Exception e) { debug.Add("ahead: " + e.Message); return null; }
    }

    // ---- act map graph (read-only) ---------------------------------------------------------
    //
    // ActMap.GetAllMapPoints() (grid points) + StartingMapPoint + BossMapPoint (+ SecondBossMapPoint),
    // MapPoint.Children links, RunState.VisitedMapCoords; travelable points exactly as NMapScreen
    // marks them (start if nothing visited, boss after the last row, else MapTravel.GetTravelablePointsFrom).

    private static Dictionary<string, object?>? ReadMap(RunState rs, List<string> debug)
    {
        var map = rs.Map;
        if (map == null || map is NullActMap) { debug.Add("map: no act map"); return null; }
        var boss = Safe(() => map.BossMapPoint);
        var secondBoss = Safe(() => map.SecondBossMapPoint);
        var start = Safe(() => map.StartingMapPoint);
        var visited = new HashSet<MapCoord>(rs.VisitedMapCoords);
        var points = new List<MapPoint>();
        var seen = new HashSet<MapPoint>();
        void AddPoint(MapPoint? p) { if (p != null && seen.Add(p)) points.Add(p); }
        AddPoint(start);
        foreach (var p in map.GetAllMapPoints()) AddPoint(p);
        AddPoint(boss);
        AddPoint(secondBoss);

        var cur = rs.CurrentMapPoint;
        var available = new List<MapPoint>();
        if (visited.Count == 0 || cur == null)
        {
            if (start != null) available.Add(start);
        }
        else if (secondBoss != null && boss != null && cur.coord == boss.coord) available.Add(secondBoss);
        else if (boss != null && cur.coord.row == map.GetRowCount() - 1) available.Add(boss);
        else
        {
            var travel = Safe(() => MapTravel.GetTravelablePointsFrom(rs, cur)?.ToList());
            available.AddRange((travel ?? cur.Children.ToList()).Where(c => c != null));
        }

        List<int> Coord(MapPoint p) => new() { p.coord.col, p.coord.row };
        var act = Safe(() => rs.Act);
        return new Dictionary<string, object?>
        {
            ["act"] = rs.CurrentActIndex + 1,
            ["actId"] = act?.Id.ToString(),
            ["boss"] = Encounter(Safe(() => act?.BossEncounter)),
            ["secondBoss"] = Encounter(Safe(() => act?.SecondBossEncounter)),
            ["rows"] = Safe(() => (int?)map.GetRowCount()),
            ["cols"] = Safe(() => (int?)map.GetColumnCount()),
            ["current"] = cur == null ? null : Coord(cur),
            ["start"] = start == null ? null : Coord(start),
            ["bossPoint"] = boss == null ? null : Coord(boss),
            ["secondBossPoint"] = secondBoss == null ? null : Coord(secondBoss),
            ["freeTravel"] = Safe(() => (bool?)Hook.ShouldAllowFreeTravel(rs)),
            ["available"] = available.Select(Coord).ToList(),
            ["nodes"] = points.Select(p => new Dictionary<string, object?>
            {
                ["col"] = p.coord.col,
                ["row"] = p.coord.row,
                ["type"] = p.PointType.ToString(),
                ["visited"] = visited.Contains(p.coord),
                ["children"] = p.Children.Where(c => c != null).Select(Coord).ToList(),
            }).ToList(),
        };
    }

    private static Dictionary<string, object?>? Encounter(EncounterModel? e) => e == null ? null : new()
    {
        ["id"] = e.Id.ToString(),
        ["name"] = Text(Safe(() => e.Title)),
    };

    private static bool ReachesAvoiding(MapPoint from, MapPoint target, MapPointType avoid)
    {
        var seen = new HashSet<MapPoint> { from };
        var stack = new Stack<MapPoint>();
        stack.Push(from);
        while (stack.Count > 0)
        {
            var p = stack.Pop();
            if (p.Equals(target)) return true;
            foreach (var c in p.Children)
            {
                if (c == null || c.PointType == avoid || !seen.Add(c)) continue;
                stack.Push(c);
            }
        }
        return false;
    }

    // ---- rewards screen (read-only) ---------------------------------------------------------

    private static Dictionary<string, object?> ReadRewards(NRewardsScreen s, List<string> debug)
    {
        var buttons = RewardButtons.Get(s, debug);
        var skipped = SkippedRewardButtons.Get(s, debug);
        var items = new List<Dictionary<string, object?>>();
        foreach (var b in buttons ?? new List<Godot.Control>())
        {
            var wasSkipped = skipped?.Contains(b) == true;
            if (b is NRewardButton rb && rb.Reward != null)
            {
                items.Add(RewardItem(rb.Reward, wasSkipped));
            }
            else if (b is NLinkedRewardSet ls && ls.LinkedRewardSet != null)
            {
                var d = RewardItem(ls.LinkedRewardSet, wasSkipped);
                d["linked"] = Safe(() => ls.LinkedRewardSet.Rewards.Select(r => RewardItem(r, wasSkipped)).ToList());
                items.Add(d);
            }
        }
        return new Dictionary<string, object?> { ["items"] = items };
    }

    private static Dictionary<string, object?> RewardItem(Reward r, bool skipped)
    {
        var d = new Dictionary<string, object?>
        {
            ["type"] = r.GetType().Name,
            ["skipped"] = skipped,
        };
        switch (r)
        {
            case PotionReward p:
                d["potion"] = Safe(() => p.Potion == null ? null : Potion(p.Potion));
                break;
            case RelicReward rr:
                d["relic"] = Safe(() => rr.Relic == null ? null : Relic(rr.Relic));
                break;
            case GoldReward g:
                d["amount"] = Safe(() => (int?)g.Amount);
                break;
        }
        return d;
    }

    // ---- combat (read-only) ---------------------------------------------------------------
    //
    // Everything here is a public getter or a pure calculation the game itself runs every frame to
    // draw the UI: Hook.ModifyDamage/ModifyBlock (card number previews, NCard.UpdateVisuals),
    // AttackIntent.GetSingleDamage/GetTotalDamage (intent labels, NIntent), CardModel.CanPlay
    // (playable glow). Nothing is played, spent or changed.

    private static Dictionary<string, object?>? ReadCombat(Player me, List<string> debug)
    {
        var pcs = me.PlayerCombatState;
        var creature = me.Creature;
        var cs = creature?.CombatState;
        if (pcs == null || creature == null || cs == null) { debug.Add("combat: no combat state yet"); return null; }

        var enemies = cs.Enemies.Where(e => e != null && e.IsAlive).ToList();
        var players = cs.Players.Select(p => p.Creature).Where(c => c != null).ToList();

        return new Dictionary<string, object?>
        {
            ["turn"] = pcs.TurnNumber,
            ["round"] = Safe(() => (int?)cs.RoundNumber),
            ["side"] = Safe(() => cs.CurrentSide.ToString()),
            ["phase"] = Safe(() => pcs.Phase.ToString()),
            ["energy"] = pcs.Energy,
            ["maxEnergy"] = Safe(() => (int?)pcs.MaxEnergy),
            ["stars"] = Safe(() => (int?)pcs.Stars),
            ["player"] = new Dictionary<string, object?>
            {
                ["hp"] = creature.CurrentHp,
                ["maxHp"] = creature.MaxHp,
                ["block"] = creature.Block,
                ["powers"] = Powers(creature),
            },
            ["drawPile"] = pcs.DrawPile.Cards.Count,
            ["discardPile"] = pcs.DiscardPile.Cards.Count,
            ["exhaustPile"] = pcs.ExhaustPile.Cards.Count,
            // Pile contents without order (the player can see them in the pile views; order is hidden).
            ["handLimit"] = CardPile.MaxCardsInHand,
            ["drawPileCards"] = Safe(() => PileCards(pcs.DrawPile, me, cs)),
            ["discardPileCards"] = Safe(() => PileCards(pcs.DiscardPile, me, cs)),
            // 0.3.10: exhaust pile contents (visible in the exhaust view): Howl from Beyond, Knife Trap and co.
            ["exhaustPileCards"] = Safe(() => PileCards(pcs.ExhaustPile, me, cs)),
            ["turnState"] = TurnState(pcs, cs),
            ["actions"] = new Dictionary<string, object?>
            {
                ["running"] = Safe(() => (bool?)RunManager.Instance.ActionExecutor.IsRunning),
                ["queueEmpty"] = Safe(() => (bool?)RunManager.Instance.ActionQueueSet.IsEmpty),
                ["playerActionsDisabled"] = Safe(() => (bool?)CombatManager.Instance.PlayerActionsDisabled),
                ["enemyTurnStarted"] = Safe(() => (bool?)CombatManager.Instance.IsEnemyTurnStarted),
                ["endingTurn"] = Safe(() => (bool?)(CombatManager.Instance.EndingPlayerTurnPhaseOne || CombatManager.Instance.EndingPlayerTurnPhaseTwo)),
                ["effectResolving"] = Safe(() => (bool?)CombatManager.Instance.IsExecutingCardOrPotionEffect(me)),
            },
            // 0.3.7: Defect orbs, front (next to evoke) first; passive/evoke as the orb shows them (Focus
            // already applied by the game's Hook.ModifyOrbValue). OrbQueue.Orbs/Capacity — public getters.
            ["orbSlots"] = Safe(() => (int?)pcs.OrbQueue.Capacity),
            ["orbs"] = Safe(() => pcs.OrbQueue.Orbs.Select(o => new Dictionary<string, object?>
            {
                ["id"] = o.Id.ToString(),
                ["passive"] = Safe(() => (double?)o.PassiveVal),
                ["evoke"] = Safe(() => (double?)o.EvokeVal),
            }).ToList()),
            // 0.3.7: Necrobinder's Osty (a pet creature; Player.Osty / IsOstyAlive are public getters).
            ["osty"] = Safe(() => me.Osty == null ? null : new Dictionary<string, object?>
            {
                ["alive"] = me.IsOstyAlive,
                ["hp"] = me.Osty.CurrentHp,
                ["maxHp"] = me.Osty.MaxHp,
                ["block"] = me.Osty.Block,
                ["powers"] = Powers(me.Osty),
            }),
            ["potions"] = Safe(() => me.Potions.Select(PotionWithVars).ToList()),
            // 0.3.9: relics with their combat state (counter, Active/Disabled, stack, vars) and this turn's
            // card plays — relics like Kunai/Shuriken/Pen Nib count cards and attacks.
            ["relics"] = Safe(() => me.Relics.Select(CombatRelic).ToList()),
            ["playedThisTurn"] = Safe(() => PlayedThisTurn(me, cs)),
            ["hand"] = pcs.Hand.Cards.Select(c => HandCard(c, me, cs, enemies, debug)).ToList(),
            ["enemies"] = enemies.Select((e, i) => Enemy(e, i, players, debug)).ToList(),
        };
    }

    // "player" — the player's Play phase with nothing resolving (cards may be planned);
    // "busy" — Play phase, but a card/potion or a queued action is still resolving (draw, discard…);
    // "dealing" — start of the player's turn (block clear, energy reset, hand draw, auto-plays);
    // "ending" — end of the player's turn; "enemy" — the enemies' turn.
    private static string TurnState(PlayerCombatState pcs, ICombatState cs)
    {
        var cm = CombatManager.Instance;
        if (Safe(() => cs.CurrentSide) != CombatSide.Player || Safe(() => cm.IsEnemyTurnStarted)) return "enemy";
        var phase = Safe(() => pcs.Phase);
        if (phase == PlayerTurnPhase.Start || phase == PlayerTurnPhase.AutoPrePlay) return "dealing";
        if (phase == PlayerTurnPhase.AutoPostPlay || phase == PlayerTurnPhase.End
            || Safe(() => cm.EndingPlayerTurnPhaseOne || cm.EndingPlayerTurnPhaseTwo)) return "ending";
        if (phase != PlayerTurnPhase.Play) return "dealing";
        var running = Safe(() => RunManager.Instance.ActionExecutor.IsRunning);
        var queueEmpty = Safe(() => (bool?)RunManager.Instance.ActionQueueSet.IsEmpty) ?? true;
        var disabled = Safe(() => cm.PlayerActionsDisabled);
        return running || !queueEmpty || disabled ? "busy" : "player";
    }

    private static Dictionary<string, object?> PotionWithVars(PotionModel p)
    {
        var d = Potion(p);
        d["target"] = Safe(() => p.TargetType.ToString());
        var vars = new Dictionary<string, object?>();
        try
        {
            foreach (var pair in p.DynamicVars)
                vars[pair.Key] = new Dictionary<string, object?> { ["base"] = (int)pair.Value.BaseValue };
        }
        catch { }
        d["vars"] = vars;
        return d;
    }

    private static Dictionary<string, object?> HandCard(CardModel c, Player me, ICombatState cs, List<Creature> enemies, List<string> debug)
    {
        var d = Card(c);
        d["cost"] = Safe(() => (int?)c.EnergyCost.GetWithModifiers(CostModifiers.All));
        // 0.3.15: cost without global modifiers (Void Form shows 0 on every card) and extra plays
        // (Transfigure, Hidden Gem, Glam, Spiral; Sword Sage on Sovereign Blade).
        d["localCost"] = Safe(() => c.EnergyCost.CostsX ? null : (int?)c.EnergyCost.GetWithModifiers(CostModifiers.Local));
        d["replays"] = Safe(() => (int?)c.GetEnchantedReplayCount());
        d["costsX"] = Safe(() => (bool?)c.EnergyCost.CostsX);
        d["starCost"] = Safe(() => { var v = c.CurrentStarCost; return v >= 0 ? (int?)v : null; });
        d["canPlay"] = Safe(() => (bool?)c.CanPlay());
        d["target"] = Safe(() => c.TargetType.ToString());
        d["keywords"] = Safe(() => c.Keywords.Select(k => k.ToString()).ToList());

        d["vars"] = CardVars(c, me, cs, enemies, debug);
        // 0.3.10: what an upgrade would change (Armaments, upgrade effects): base vars, cost, keywords.
        d["upgrade"] = Safe(() => UpgradePreview(c));
        // 0.3.12: Mad Science (Tinker Time) — chosen rider (Sapping, Violence, Choking, Energized, Wisdom, Chaos,
        // Expertise, Curious, Improvement); the card type is already in "type".
        if (c is MegaCrit.Sts2.Core.Models.Cards.MadScience ms) d["rider"] = Safe(() => ms.TinkerTimeRider.ToString());
        // 0.3.13: affliction an enemy power put on the card (Bound — Chains of Binding, Galvanized — Galvanic,
        // Hexed, Ringing, Smog, Tainted — Vital Spark, Entangled — Tangled), with its amount; read only.
        var aff = Safe(() => c.Affliction);
        if (aff != null)
        {
            d["affliction"] = Safe(() => aff.Id.ToString());
            d["afflictionAmount"] = Safe(() => (int?)aff.Amount);
        }
        return d;
    }

    // Upgrade preview of a hand card, read-only: a fresh copy of the canonical model (ModelDb, not in combat,
    // the same path the game uses in DowngradeInternal) gets the upgrades the card has plus one. Nothing in
    // the combat changes. Constant per (id, level) — cached.
    private static readonly Dictionary<string, Dictionary<string, object?>?> UpgradeCache = new();
    private static Dictionary<string, object?>? UpgradePreview(CardModel c)
    {
        if (!c.IsUpgradable) return null;
        var key = c.Id + "#" + c.CurrentUpgradeLevel;
        if (UpgradeCache.TryGetValue(key, out var cached)) return cached;
        Dictionary<string, object?>? result = null;
        try
        {
            var u = ModelDb.GetById<CardModel>(c.Id).ToMutable();
            for (int i = 0; i <= c.CurrentUpgradeLevel; i++) u.UpgradeInternal();
            u.FinalizeUpgradeInternal();
            var vars = new Dictionary<string, object?>();
            foreach (var pair in u.DynamicVars) vars[pair.Key] = (int)pair.Value.BaseValue;
            result = new Dictionary<string, object?>
            {
                ["cost"] = u.EnergyCost.CostsX ? null : (int?)u.EnergyCost.GetWithModifiers(CostModifiers.None),
                ["vars"] = vars,
                ["keywords"] = u.Keywords.Select(k => k.ToString()).ToList(),
            };
        }
        catch { result = null; }
        UpgradeCache[key] = result;
        return result;
    }

    // Pile card: the same numbers as in hand (cost with modifiers, vars with Strength/Dexterity), no per-enemy vs.
    private static List<Dictionary<string, object?>> PileCards(CardPile pile, Player me, ICombatState cs)
    {
        var none = new List<Creature>();
        var debug = new List<string>();
        return pile.Cards
            .Select(c =>
            {
                var d = Card(c);
                d["cost"] = Safe(() => (int?)c.EnergyCost.GetWithModifiers(CostModifiers.All));
                d["costsX"] = Safe(() => (bool?)c.EnergyCost.CostsX);
                d["replays"] = Safe(() => (int?)c.GetEnchantedReplayCount());
                d["target"] = Safe(() => c.TargetType.ToString());
                d["keywords"] = Safe(() => c.Keywords.Select(k => k.ToString()).ToList());
                d["vars"] = CardVars(c, me, cs, none, debug);
                return d;
            })
            .OrderBy(d => d["id"]?.ToString(), StringComparer.Ordinal)
            .ToList();
    }

    private static Dictionary<string, object?> CardVars(CardModel c, Player me, ICombatState cs, List<Creature> enemies, List<string> debug)
    {
        var vars = new Dictionary<string, object?>();
        foreach (var pair in Safe(() => c.DynamicVars.ToList()) ?? new List<KeyValuePair<string, DynamicVar>>())
        {
            // One var per try: a var that cannot be read must not drop the others.
            try
            {
                var v = pair.Value;
                var entry = new Dictionary<string, object?> { ["base"] = Safe(() => (int?)v.BaseValue), ["preview"] = Safe(() => (int?)v.PreviewValue) };
                switch (v)
                {
                    case DamageVar dv:
                    {
                        // Same call DamageVar.UpdateCardPreview makes for the hand display (no target → Strength,
                        // Weak and relics; per enemy → also Vulnerable and the like).
                        entry["value"] = Safe(() => (int?)Hook.ModifyDamage(me.RunState, cs, null, me.Creature, dv.BaseValue, dv.Props, c, null, ModifyDamageHookType.All, CardPreviewMode.None, out _));
                        entry["vs"] = enemies.Select(e => Safe(() => (int?)Hook.ModifyDamage(me.RunState, cs, e, me.Creature, dv.BaseValue, dv.Props, c, null, ModifyDamageHookType.All, CardPreviewMode.None, out _))).ToList();
                        break;
                    }
                    case OstyDamageVar ov:
                    {
                        // Same as OstyDamageVar.UpdateCardPreview: the dealer is Osty (no Osty → no numbers).
                        var osty = Safe(() => me.Osty);
                        if (osty != null)
                        {
                            entry["value"] = Safe(() => (int?)Hook.ModifyDamage(me.RunState, cs, null, osty, ov.BaseValue, ov.Props, c, null, ModifyDamageHookType.All, CardPreviewMode.None, out _));
                            entry["vs"] = enemies.Select(e => Safe(() => (int?)Hook.ModifyDamage(me.RunState, cs, e, osty, ov.BaseValue, ov.Props, c, null, ModifyDamageHookType.All, CardPreviewMode.None, out _))).ToList();
                        }
                        break;
                    }
                    case CalculatedDamageVar cv:
                    {
                        // Same as CalculatedDamageVar.UpdateCardPreview: Calculate(target) + ModifyDamage.
                        // 0.3.16: Unleash / Protector hit from Osty (IsFromOsty): the dealer is Osty, not the player.
                        var dealer = cv.IsFromOsty ? me.Osty : me.Creature;
                        if (cv.IsFromOsty) entry["osty"] = true;
                        entry["value"] = Safe(() => (int?)Math.Max(0m, Hook.ModifyDamage(me.RunState, cs, null, dealer, cv.Calculate(null), cv.Props, c, null, ModifyDamageHookType.All, CardPreviewMode.None, out _)));
                        entry["vs"] = enemies.Select(e => Safe(() => (int?)Math.Max(0m, Hook.ModifyDamage(me.RunState, cs, e, dealer, cv.Calculate(e), cv.Props, c, null, ModifyDamageHookType.All, CardPreviewMode.None, out _)))).ToList();
                        break;
                    }
                    case CalculatedBlockVar cb:
                        // Same as CalculatedBlockVar.UpdateCardPreview: Calculate(null) + ModifyBlock.
                        entry["value"] = Safe(() => (int?)Math.Max(0m, Hook.ModifyBlock(cs, me.Creature, cb.Calculate(null), cb.Props, c, null, out _)));
                        break;
                    case CalculatedVar calc:
                        // Base + extra × multiplier (pure; e.g. "for each card in hand").
                        entry["value"] = Safe(() => (int?)calc.Calculate(null));
                        entry["vs"] = enemies.Select(e => Safe(() => (int?)calc.Calculate(e))).ToList();
                        break;
                    case BlockVar bv:
                        entry["value"] = Safe(() => (int?)Hook.ModifyBlock(cs, me.Creature, bv.BaseValue, bv.Props, c, null, out _));
                        break;
                }
                vars[pair.Key] = entry;
            }
            catch (Exception e) { debug.Add("card var " + c.Id + "." + pair.Key + ": " + e.Message); }
        }
        return vars;
    }

    private static Dictionary<string, object?> Enemy(Creature e, int index, List<Creature> players, List<string> debug)
    {
        var monster = e.Monster;
        var intents = new List<Dictionary<string, object?>>();
        try
        {
            if (monster != null) intents = IntentList(monster.NextMove.Intents, players, e);
        }
        catch (Exception ex) { debug.Add("intents " + e.ModelId + ": " + ex.Message); }
        List<Dictionary<string, object?>>? followUp = null;
        try { followUp = FollowUps(monster, players, e); }
        catch (Exception ex) { debug.Add("followUp " + e.ModelId + ": " + ex.Message); }

        return new Dictionary<string, object?>
        {
            ["index"] = index,
            // 0.3.6: screen x of the creature node (left → right order for "left/right" targets); read only.
            ["x"] = Safe(() => (double?)NCombatRoom.Instance?.GetCreatureNode(e)?.GlobalPosition.X),
            ["combatId"] = e.CombatId,
            ["id"] = e.ModelId.ToString(),
            ["name"] = Safe(() => e.Name),
            ["hp"] = e.CurrentHp,
            ["maxHp"] = e.MaxHp,
            ["block"] = e.Block,
            ["hittable"] = Safe(() => (bool?)e.IsHittable),
            ["move"] = Safe(() => monster?.NextMove.Id),
            ["powers"] = Powers(e),
            ["intents"] = intents,
            ["followUp"] = followUp,
            ["script"] = Safe(() => Script(monster, e, debug)),
        };
    }

    private static readonly FieldInfo? PerformedFirstMove =
        typeof(MonsterMoveStateMachine).GetField("_performedFirstMove", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly Dictionary<Type, FieldInfo[]> MonsterFields = new();

    // 0.3.15: the move state machine's state (read only). Fields: declared int/bool/decimal instance
    // fields of the concrete monster class and its MonsterModel subclasses (auto-property backing fields
    // are named after the property).
    private static Dictionary<string, object?>? Script(MonsterModel? monster, Creature e, List<string> debug)
    {
        var machine = monster?.MoveStateMachine;
        var cur = monster?.NextMove;
        if (monster == null || machine == null || cur == null) return null;
        var fields = new Dictionary<string, object?>();
        try
        {
            var type = monster.GetType();
            if (!MonsterFields.TryGetValue(type, out var list))
            {
                var found = new List<FieldInfo>();
                for (var t = type; t != null && t != typeof(MonsterModel); t = t.BaseType)
                    found.AddRange(t.GetFields(BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.DeclaredOnly)
                        .Where(f => f.FieldType == typeof(int) || f.FieldType == typeof(bool) || f.FieldType == typeof(decimal)));
                list = found.ToArray();
                MonsterFields[type] = list;
            }
            foreach (var f in list)
            {
                var name = f.Name.StartsWith("<") && f.Name.Contains(">k__BackingField") ? f.Name.Substring(1, f.Name.IndexOf('>') - 1) : f.Name;
                fields[name] = f.GetValue(monster);
            }
        }
        catch (Exception ex) { debug.Add("script fields " + e.ModelId + ": " + ex.Message); }
        return new Dictionary<string, object?>
        {
            ["state"] = cur.Id,
            ["followId"] = cur.FollowUpState?.Id ?? cur.FollowUpStateId,
            ["mustPerformOnce"] = cur.MustPerformOnceBeforeTransitioning,
            ["performedFirst"] = PerformedFirstMove?.GetValue(machine) as bool?,
            ["log"] = machine.StateLog.Select(st => st.Id).ToList(),
            ["slot"] = Safe(() => e.SlotName),
            ["fields"] = fields,
        };
    }

    private static List<Dictionary<string, object?>> IntentList(IEnumerable<AbstractIntent> source, List<Creature> players, Creature e)
    {
        var intents = new List<Dictionary<string, object?>>();
        foreach (var intent in source)
        {
            var it = new Dictionary<string, object?>
            {
                ["type"] = intent.IntentType.ToString(),
                ["kind"] = intent.GetType().Name,
            };
            if (intent is AttackIntent a)
            {
                it["damage"] = Safe(() => (int?)a.GetSingleDamage(players, e));
                it["hits"] = Safe(() => (int?)Math.Max(1, a.Repeats));
                it["total"] = Safe(() => (int?)a.GetTotalDamage(players, e));
            }
            intents.Add(it);
        }
        return intents;
    }

    // 0.3.5: the enemy's possible moves after the current one (read-only walk of its move state
    // machine: MoveState.FollowUpState, RandomBranchState.States, ConditionalBranchState branches).
    // No RNG is rolled and no branch condition or weight lambda is invoked — only the options are
    // listed; "certain" is true when the follow-up is a single fixed move. Damage numbers use the
    // creature's current powers (the same AttackIntent calculation as the current intents).
    private static List<Dictionary<string, object?>>? FollowUps(MonsterModel? monster, List<Creature> players, Creature e)
    {
        var machine = monster?.MoveStateMachine;
        var cur = monster?.NextMove;
        if (machine == null || cur == null) return null;
        MonsterState? next = cur.FollowUpState;
        if (next == null && cur.FollowUpStateId != null) machine.States.TryGetValue(cur.FollowUpStateId, out next);
        if (next == null) return null;
        var result = new List<Dictionary<string, object?>>();
        var seen = new HashSet<string>();
        bool certain = next is MoveState;
        void Walk(MonsterState? s, int depth)
        {
            if (s == null || depth > 3 || !seen.Add(s.Id)) return;
            switch (s)
            {
                case MoveState m:
                    result.Add(new Dictionary<string, object?> { ["move"] = m.Id, ["intents"] = IntentList(m.Intents, players, e) });
                    break;
                case RandomBranchState r:
                    foreach (var w in r.States)
                        if (machine.States.TryGetValue(w.stateId, out var child)) Walk(child, depth + 1);
                    break;
                case ConditionalBranchState c:
                    var branches = typeof(ConditionalBranchState)
                        .GetProperty("States", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(c) as System.Collections.IEnumerable;
                    if (branches == null) break;
                    foreach (var b in branches)
                    {
                        var id = b?.GetType().GetField("id", BindingFlags.Instance | BindingFlags.Public)?.GetValue(b) as string;
                        if (id != null && machine.States.TryGetValue(id, out var child)) Walk(child, depth + 1);
                    }
                    break;
            }
        }
        Walk(next, 0);
        foreach (var r in result) r["certain"] = certain && result.Count == 1;
        return result;
    }

    private static List<Dictionary<string, object?>> Powers(Creature c)
    {
        return c.Powers.Where(p => p != null).Select(p =>
        {
            var d = new Dictionary<string, object?>
            {
                ["id"] = p.Id.ToString(),
                ["name"] = Text(Safe(() => p.Title)),
                ["amount"] = p.Amount,
                ["displayAmount"] = Safe(() => (int?)p.DisplayAmount),
                ["type"] = Safe(() => p.Type.ToString()),
                ["description"] = Text(Safe(() => p.Description)),
            };
            // 0.3.5: Kaiser Crab's Surrounded — which way the player faces (the crab behind hits ×1.5).
            if (p is SurroundedPower sp) d["facing"] = Safe(() => sp.Facing.ToString());
            return d;
        }).ToList();
    }

    // ---- run context --------------------------------------------------------------------

    private static Dictionary<string, object?> ReadRun(RunState rs, Player me)
    {
        return new Dictionary<string, object?>
        {
            ["characterId"] = me.Character?.Id.ToString(),
            ["character"] = me.Character == null ? null : Text(me.Character.Title),
            ["act"] = rs.CurrentActIndex + 1,
            ["floor"] = rs.VisitedMapCoords.Count,
            ["totalFloor"] = Safe(() => (int?)rs.TotalFloor),
            ["ascension"] = rs.AscensionLevel,
            ["room"] = RoomType(rs),
            ["hp"] = me.Creature?.CurrentHp,
            ["maxHp"] = me.Creature?.MaxHp,
            ["gold"] = me.Gold,
            ["maxEnergy"] = me.MaxEnergy,
            ["deck"] = me.Deck.Cards.Select(Card).ToList(),
            ["relics"] = me.Relics.Select(Relic).ToList(),
            ["potions"] = me.Potions.Select(Potion).ToList(),
            ["potionSlots"] = me.MaxPotionCount,
        };
    }

    private static string? RoomType(RunState? rs) => Safe(() => rs?.CurrentRoom?.RoomType.ToString());

    // ---- model → JSON -------------------------------------------------------------------

    private static Dictionary<string, object?> Card(CardModel c)
    {
        var id = c.Id.ToString();
        return new()
        {
            ["id"] = id,
            ["name"] = CardTitle(c, id),
            ["upgraded"] = c.IsUpgraded,
            ["upgrades"] = c.CurrentUpgradeLevel,
            ["type"] = c.Type.ToString(),
            ["rarity"] = c.Rarity.ToString(),
            ["enchantment"] = c.Enchantment?.Id.ToString(),
            ["enchantmentAmount"] = Safe(() => (int?)c.Enchantment?.Amount),
            ["enchantmentActive"] = Safe(() => c.Enchantment == null ? null
                : (bool?)(c.Enchantment.Status == MegaCrit.Sts2.Core.Entities.Enchantments.EnchantmentStatus.Normal)),
        };
    }

    private static string? CardTitle(CardModel c, string id)
    {
        if (CardTitles.TryGetValue(id, out var cached)) return cached;
        var title = Text(c.TitleLocString);
        if (title != null) CardTitles[id] = title; // failures are retried next time
        return title;
    }

    private static Dictionary<string, object?> Relic(RelicModel r) => new()
    {
        ["id"] = r.Id.ToString(),
        ["name"] = Text(Safe(() => r.Title)),
    };

    private static Dictionary<string, object?> CombatRelic(RelicModel r)
    {
        var d = Relic(r);
        d["counter"] = Safe(() => r.ShowCounter ? (int?)r.DisplayAmount : null);
        d["status"] = Safe(() => r.Status.ToString());
        d["stack"] = Safe(() => (int?)r.StackCount);
        d["melted"] = Safe(() => (bool?)r.IsMelted);
        var vars = new Dictionary<string, object?>();
        try
        {
            foreach (var pair in r.DynamicVars)
                vars[pair.Key] = new Dictionary<string, object?> { ["base"] = (int)pair.Value.BaseValue };
        }
        catch { }
        d["vars"] = vars;
        // The relic's own state fields (read-only reflection): once-per-combat flags (_usedThisCombat),
        // counters (_attacksPlayedThisTurn) — the advisor needs them for triggers within the turn.
        var state = new Dictionary<string, object?>();
        try
        {
            foreach (var f in r.GetType().GetFields(System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic
                         | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.DeclaredOnly))
            {
                var v = f.GetValue(r);
                if (v is bool || v is int || v is decimal) state[f.Name.TrimStart('_')] = v is decimal m ? (double)m : v;
            }
        }
        catch { }
        d["state"] = state;
        return d;
    }

    private static Dictionary<string, object?> PlayedThisTurn(Player me, ICombatState? cs)
    {
        var plays = CombatManager.Instance.History.CardPlaysStarted
            .Where(e => e.HappenedThisTurn(cs) && e.CardPlay.Player == me).ToList();
        return new Dictionary<string, object?>
        {
            ["cards"] = plays.Count,
            ["attacks"] = plays.Count(e => e.CardPlay.Card.Type == CardType.Attack),
            ["skills"] = plays.Count(e => e.CardPlay.Card.Type == CardType.Skill),
            ["powers"] = plays.Count(e => e.CardPlay.Card.Type == CardType.Power),
            // 0.3.13: Bound cards played this turn (Chains of Binding allows one per turn).
            ["bound"] = plays.Count(e => e.CardPlay.Card.Affliction is MegaCrit.Sts2.Core.Models.Afflictions.Bound),
        };
    }

    private static Dictionary<string, object?> Potion(PotionModel p) => new()
    {
        ["id"] = p.Id.ToString(),
        ["name"] = Text(p.Title),
    };

    private static string? Text(LocString? s)
    {
        if (s == null) return null;
        try { return s.GetFormattedText(); } catch { return null; }
    }

    private static T? Safe<T>(Func<T?> f)
    {
        try { return f(); } catch { return default; }
    }

    // ---- exact private field handle -----------------------------------------------------

    private sealed class FieldHandle<T>
    {
        private readonly FieldInfo? _field;
        private readonly string _label;

        public FieldHandle(Type owner, string name)
        {
            _label = owner.Name + "." + name;
            var f = owner.GetField(name, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            if (f != null && typeof(T).IsAssignableFrom(f.FieldType)) _field = f;
        }

        public T? Get(object instance, List<string> debug)
        {
            if (_field == null) { debug.Add("api-drift: field " + _label + " missing or retyped"); return default; }
            try { return (T?)_field.GetValue(instance); }
            catch (Exception e) { debug.Add(_label + ": " + e.Message); return default; }
        }

        public bool? GetNullable(object instance, List<string> debug)
        {
            if (_field == null) { debug.Add("api-drift: field " + _label + " missing or retyped"); return null; }
            try { return _field.GetValue(instance) is bool b ? b : null; }
            catch (Exception e) { debug.Add(_label + ": " + e.Message); return null; }
        }
    }
}
