// Реликвии игрока в бою — по коду игры (sts2.dll, Models/Relics; хуки — data/generated-relic-hooks.json).
// Категории (как у карт):
//   none    — на бой не влияет (награды, карта, магазин, отдых, колода вне боя);
//   game    — эффект уже в числах снимка к моменту совета: начало боя/хода (блок, энергия, добор, силы),
//             постоянные модификаторы урона/блока, которые игра считает в превью карт;
//   modeled — триггер внутри хода или в конце хода считается в симуляции (mod-combat.simulate);
//   avg     — со случайностью (случайная цель, случайная карта): в среднем, летал не обещаем;
//   approx  — влияет на ход, но модели нет — совет пишет «не учтена реликвия X — проверь».
// Реликвия, чей эффект на текущий ход нулевой (только будущие ходы/после боя), — modeled с kind "future"
// или "neutral": считается точно.

const fs = require("node:fs");
const path = require("node:path");
const { tr } = require("../i18n");

const HOOKS_PATH = path.resolve(__dirname, "..", "..", "..", "data", "generated-relic-hooks.json");

// Хуки, которыми реликвия меняет числа хода (внутри хода или в его конце, до атак врагов).
const TURN_HOOK = /^(AfterCardPlayed|BeforeCardPlayed|AfterCardExhausted|AfterDamageReceived|AfterCardDiscarded|AfterPotionUsed|AfterShuffle|AfterCardChangedPiles|AfterAttack|AfterStarsSpent|Modify(Damage|Block)|ModifyCardPlayCount|TryModifyEnergyCost|ModifyXValue|AfterHandEmptied|AfterCardGeneratedForCombat|AfterOrbChanneled|ModifyOrb|AfterCurrentHpChanged|AfterBlockBroken|AfterDeath|ModifyPowerAmount|TryModifyPowerAmount|BeforeSideTurnEnd|AfterSideTurnEnd|ModifyHpLost|AfterPreventingDeath|ShouldDieLate|ShouldClearBlock|AfterPreventingBlockClear|TryModifyStarCost|ShouldPlay|AfterCardEnteredCombat|ShouldDraw|AfterPreventingDraw|AfterModifyingBlockAmount|BeforePowerAmountChanged|AfterDiedToDoom|ShouldTakeExtraTurn|AfterAutoPrePlay)/;
// Хуки начала боя/хода: к моменту совета эффект уже в снимке.
const START_HOOK = /^(BeforeCombatStart|AfterSideTurnStart|BeforeSideTurnStart|AfterPlayerTurnStart|BeforeHandDraw|ModifyMaxEnergy|ModifyHandDraw|AfterEnergyReset|AfterModifyingHandDraw|AfterCreatureAddedToCombat|ShouldPlayerResetEnergy|BeforeCombatStartLate|AfterPlayerTurnStartLate|AfterEnergyResetLate|AfterBlockCleared)/;

// Модели реликвий с хуками хода. kind — что делает simulate; числа — CanonicalVars (снимок мода ≥ 0.3.9
// отдаёт vars и счётчик, иначе — эти значения).
//   counter: каждые n карт типа type (scope turn — счётчик хода, combat — за бой) → fx;
//   fx: block | str | dex | energy | draw | dmgAll | dmgRandom;
const RELICS = {
  // Каждые N карт.
  ORNAMENTAL_FAN: { kind: "counter", type: "Attack", scope: "turn", n: 3, fx: "block", value: 4 },
  KUNAI: { kind: "counter", type: "Attack", scope: "turn", n: 3, fx: "dex", value: 1 },
  SHURIKEN: { kind: "counter", type: "Attack", scope: "turn", n: 3, fx: "str", value: 1 },
  LETTER_OPENER: { kind: "counter", type: "Skill", scope: "turn", n: 3, fx: "dmgAll", value: 5 },
  KUSARIGAMA: { kind: "counter", type: "Attack", scope: "turn", n: 3, fx: "dmgRandom", value: 6, category: "avg" },
  NUNCHAKU: { kind: "counter", type: "Attack", scope: "combat", n: 10, fx: "energy", value: 1 },
  TUNING_FORK: { kind: "counter", type: "Skill", scope: "combat", n: 10, fx: "block", value: 7, reset: true },
  IRON_CLUB: { kind: "counter", type: "Any", scope: "combat", n: 4, fx: "draw", value: 1, category: "avg" },
  // На каждую карту типа.
  DAUGHTER_OF_THE_WIND: { kind: "each", type: "Attack", fx: "block", value: 1 },
  GAME_PIECE: { kind: "each", type: "Power", fx: "draw", value: 1, category: "avg" },
  LOST_WISP: { kind: "each", type: "Power", fx: "dmgAll", value: 8 },
  MUMMIFIED_HAND: { kind: "each", type: "Power", fx: "freeRandom", value: 1, category: "avg" },
  HELICAL_DART: { kind: "each", type: "Shiv", fx: "dex", value: 1 },
  // Раз за бой (state: activatedThisCombat / usedThisCombat; снимок < 0.3.9 — считаем неиспользованной).
  PERMAFROST: { kind: "once", type: "Power", fx: "block", value: 7, flag: "activatedThisCombat" },
  THROWING_AXE: { kind: "replayFirst", flag: "usedThisCombat" },
  // Стоимость/энергия розыгрыша.
  INTIMIDATING_HELMET: { kind: "costAtLeast", n: 2, fx: "block", value: 4, before: true },
  IVORY_TILE: { kind: "costAtLeast", n: 3, fx: "energy", value: 1 },
  BRILLIANT_SCARF: { kind: "freeNth", n: 5 },
  VELVET_CHOKER: { kind: "playCap", n: 6 },
  CHEMICAL_X: { kind: "xBonus", value: 2 },
  // Сочетания за ход.
  RAINBOW_RING: { kind: "rainbow", value: 1 },
  // Атаки/урон.
  PEN_NIB: { kind: "penNib" },
  THE_BOOT: { kind: "boot", min: 5, threshold: 4 },
  HAND_DRILL: { kind: "blockBreak", value: 2 },
  VAMBRACE: { kind: "firstBlockDouble", flag: "blockGainedThisCombat" },
  // Блок/урон в конце хода (до атак врагов).
  ORICHALCUM: { kind: "endNoBlock", value: 6 },
  FAKE_ORICHALCUM: { kind: "endNoBlock", value: 3 },
  RIPPLE_BASIN: { kind: "endNoAttack", value: 4 },
  CLOAK_CLASP: { kind: "endPerCard", value: 1 },
  SCREAMING_FLAGON: { kind: "endEmptyHand", value: 20 },
  STONE_CALENDAR: { kind: "endTurnN", value: 52 },
  PARRYING_SHIELD: { kind: "endBlockAtLeast", n: 10, value: 6, category: "avg" },
  // Сожжение/сброс/зелья/звёзды/сферы.
  CHARONS_ASHES: { kind: "onExhaust", fx: "dmgAll", value: 3 },
  FORGOTTEN_SOUL: { kind: "onExhaust", fx: "dmgRandom", value: 1, category: "avg" },
  JOSS_PAPER: { kind: "exhaustDraw", n: 5 },
  TOUGH_BANDAGES: { kind: "onDiscard", fx: "block", value: 3 },
  TINGSHA: { kind: "onDiscard", fx: "dmgRandom", value: 3, category: "avg" },
  REPTILE_TRINKET: { kind: "onPotion", fx: "str", value: 3 },
  BELT_BUCKLE: { kind: "lastPotionDex", value: 2 },
  SNECKO_SKULL: { kind: "poisonPlus", value: 1 },
  UNSETTLING_LAMP: { kind: "firstDebuffDouble", flag: "isFinishedTriggering" },
  RUINED_HELMET: { kind: "firstStrengthDouble", flag: "usedThisCombat" },
  REGALITE: { kind: "onGenerate", value: 4, flag: "usedThisTurn" },
  GALACTIC_DUST: { kind: "starsBlock", n: 10, value: 10 },
  MINI_REGENT: { kind: "starsStr", value: 1, flag: "usedThisTurn" },
  METRONOME: { kind: "orbCount", n: 7, value: 30 },
  GREMLIN_HORN: { kind: "onKill", category: "avg" },
  BONE_FLUTE: { kind: "ostyBlock", value: 2 },
  // Потеря HP игрока.
  TUNGSTEN_ROD: { kind: "hpLossMinus", value: 1 },
  BEATING_REMNANT: { kind: "hpLossCap", value: 20 },
  DEMON_TONGUE: { kind: "healFirstSelf", flag: "usedThisTurn" },
  LIZARD_TAIL: { kind: "revive", value: 50 },
  CENTENNIAL_PUZZLE: { kind: "selfLossDraw", value: 3, flag: "usedThisCombat", category: "avg" },
  RED_SKULL: { kind: "lowHpStr", value: 3 },
  FIDDLE: { kind: "noMidDraw" },
  // Будущие ходы: на текущий ход не влияют, ценность — как ресурс следующего хода.
  ART_OF_WAR: { kind: "future", get note() { return tr("relics.n1EnergyIfYouPlay"); } },
  POCKETWATCH: { kind: "future", get note() { return tr("relics.n3CardsIfYouPlay"); } },
  PAELS_TEARS: { kind: "future", get note() { return tr("relics.n2EnergyIfYouHave"); } },
  LUNAR_PASTRY: { kind: "future" },
  SELF_FORMING_CLAY: { kind: "future" },
  STURDY_CLAMP: { kind: "future" },
  ICE_CREAM: { kind: "future" },
  PAELS_EYE: { kind: "future" },
  // Эффект вне текущего хода/вне чисел боя (колода, награды, лечение после боя, улучшение карты).
  RAZOR_TOOTH: { kind: "neutral" },
  MEAT_ON_THE_BONE: { kind: "neutral" },
  LAVA_LAMP: { kind: "neutral" },
  BOOK_OF_FIVE_RINGS: { kind: "neutral" },
  LUCKY_FYSH: { kind: "neutral" },
  BING_BONG: { kind: "neutral" },
  DARKSTONE_PERIAPT: { kind: "neutral" },
  BOOK_REPAIR_KNIFE: { kind: "neutral" },
  BIIIG_HUG: { kind: "neutral" },
  GHOST_SEED: { kind: "neutral" },
  HISTORY_COURSE: { kind: "neutral" },
  WHISPERING_EARRING: { kind: "neutral" },
  EMOTION_CHIP: { kind: "neutral" },
  UNCEASING_TOP: { kind: "emptyDraw", category: "avg" },
  THE_ABACUS: { kind: "shuffleBlock", value: 6 },
  MUSIC_BOX: { kind: "copyFirstAttack", flag: "wasUsedThisTurn", category: "avg" },
  BURNING_STICKS: { kind: "copyFirstSkillExhaust", flag: "wasUsedThisCombat", category: "avg" },
  GOLD_PLATED_CABLES: { kind: "firstOrbTwice" },
  PAELS_LEGION: { kind: "firstBlockDouble", status: "Active" },
  UNDYING_SIGIL: { kind: "doomHalf" },
  VITRUVIAN_MINION: { kind: "minionDouble" },
  // Постоянные модификаторы — в превью карт руки (Shiv и прочие созданные: не Strike, не улучшены, без чар).
  STRIKE_DUMMY: { kind: "game" },
  FAKE_STRIKE_DUMMY: { kind: "game" },
  MINIATURE_CANNON: { kind: "game" },
  MYSTIC_LIGHTER: { kind: "game" },
  INFUSED_CORE: { kind: "game" },
  SPIKED_GAUNTLETS: { kind: "game" }
};

let hooksCache = null;
function relicHooks() {
  if (hooksCache) return hooksCache;
  try {
    hooksCache = JSON.parse(fs.readFileSync(HOOKS_PATH, "utf8")).relics || {};
  } catch {
    hooksCache = {};
  }
  return hooksCache;
}

function relicKey(id) {
  return String(id || "").replace(/^RELIC\./, "");
}

function classifyRelic(id) {
  const key = relicKey(id);
  const rule = RELICS[key];
  if (rule) {
    if (rule.kind === "game") return { category: "game", key, rule };
    return { category: rule.category || "modeled", key, rule };
  }
  const record = relicHooks()[`RELIC.${key}`];
  if (!record) return { category: "approx", key, rule: null };
  if (record.hooks.some((h) => TURN_HOOK.test(h))) return { category: "approx", key, rule: null, hooks: record.hooks.filter((h) => TURN_HOOK.test(h)) };
  if (record.hooks.some((h) => START_HOOK.test(h))) return { category: "game", key, rule: null };
  return { category: "none", key, rule: null };
}

function varBase(vars, names, fallback) {
  for (const n of names) {
    const v = vars?.[n];
    const x = v && typeof v === "object" ? v.base : v;
    if (Number.isFinite(x)) return x;
  }
  return fallback;
}

// Реликвии игрока из снимка (combat.relics ≥ 0.3.9: counter/status/state/vars; иначе run.relics — только id).
function playerRelics(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const c = classifyRelic(r.id);
    out.push({
      id: r.id, key: c.key, name: r.name || c.key, category: c.category, rule: c.rule,
      counter: Number.isFinite(r.counter) ? r.counter : null,
      status: r.status || null,
      state: r.state && typeof r.state === "object" ? r.state : null,
      vars: r.vars || {},
      stack: Number.isFinite(r.stack) ? r.stack : 1,
      known: Boolean(r.state || r.status || Number.isFinite(r.counter))
    });
  }
  return out;
}

const VALUE_VARS = {
  block: ["Block"], str: ["StrengthPower", "Strength"], dex: ["DexterityPower", "Dexterity"], energy: ["Energy"],
  draw: ["Cards"], dmgAll: ["Damage"], dmgRandom: ["Damage"]
};

// Величина эффекта реликвии: var из снимка, иначе константа модели.
function relicValue(r) {
  const rule = r.rule || {};
  const names = VALUE_VARS[rule.fx] || ["Block", "Damage", "Energy", "StrengthPower", "DexterityPower", "Heal", "Cards"];
  return varBase(r.vars, names, rule.value || 0);
}

function relicN(r) {
  const rule = r.rule || {};
  if (rule.kind === "counter") return varBase(r.vars, ["Cards"], rule.n);
  if (rule.kind === "exhaustDraw") return varBase(r.vars, ["ExhaustAmount"], rule.n);
  if (rule.kind === "starsBlock") return varBase(r.vars, ["Stars"], rule.n);
  if (rule.kind === "orbCount") return varBase(r.vars, ["OrbCount"], rule.n);
  if (rule.kind === "costAtLeast") return varBase(r.vars, ["EnergyThreshold", "Energy"], rule.n);
  if (rule.kind === "playCap" || rule.kind === "freeNth") return varBase(r.vars, ["Cards"], rule.n);
  return rule.n;
}

module.exports = { RELICS, classifyRelic, playerRelics, relicValue, relicN, relicKey, relicHooks, TURN_HOOK, START_HOOK };
