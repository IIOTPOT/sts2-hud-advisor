// Как силы (powers) существ влияют на расчёт хода в бою.
//
// Каждая сила попадает в один класс:
//   "game"     — влияние уже в числах игры, которые отдаёт мод (урон карты по цели через ModifyDamage
//                с потолками ModifyDamageCap, блок через ModifyBlock, урон намерений, стоимость карт);
//   "modeled"  — реактивный/накопительный эффект, который советник моделирует сам (см. kind);
//   "neutral"  — на расчёт текущего хода не влияет (эффект на будущие ходы, награды, карты в колоде);
//   "nokill"   — убийство не окончательно (оживает, призыв на смерть, бой не кончается) — «Летал» нельзя;
//   "unknown"  — влияние на урон/ход не разобрано — «Летал» нельзя, совет осторожный.
// Источник списка хуков — data/generated-power-hooks.json (scripts/extract-power-hooks.py из
// декомпиляции sts2.dll). Ручная разметка — для всех 68 сил, которые встречаются у монстров v0.111.1;
// остальные классифицируются по набору переопределённых хуков.

const fs = require("node:fs");
const path = require("node:path");
const { tr } = require("./i18n");

const HOOKS_PATH = path.resolve(__dirname, "..", "..", "data", "generated-power-hooks.json");

// kind → что делает модель в mod-combat.js.
const MODELED = {
  HARD_TO_KILL_POWER: { kind: "hitCap", note: (n) => tr("power.maxHpPerHit", { n }) },
  INTANGIBLE_POWER: { kind: "hitCap1", note: (n) => tr("power.max1HpPerHit", { n }) },
  SLIPPERY_POWER: { kind: "slippery", note: (n) => tr("power.nextHitsDeal1Hp", { n }) },
  BUFFER_POWER: { kind: "buffer", note: (n) => tr("power.nextHpLossesAreNegated", { n }) },
  HARDENED_SHELL_POWER: { kind: "turnCap", note: (n) => tr("power.maxHpPerTurn", { n }) },
  THORNS_POWER: { kind: "thorns", note: (n) => tr("power.eachAttackHitDealsDamage", { n }) },
  CURL_UP_POWER: { kind: "curlUp", note: (n) => tr("power.gainsBlockAfterTheFirst", { n }) },
  SKITTISH_POWER: { kind: "skittish", note: (n) => tr("power.gainsBlockAfterTheFirst2", { n }) },
  MINION_POWER: { kind: "minion", note: (n) => tr("power.fleesWithoutItsLeader", { n }) },
  RINGING_POWER: { kind: "oneCard", note: (n) => tr("power.only1CardCanBe", { n }) },
  SMOGGY_POWER: { kind: "oneSkill", note: (n) => tr("power.only1SkillCanBe", { n }) },
  ENRAGE_POWER: { kind: "enrage", note: (n) => tr("power.strengthForEachSkillYou", { n }) },
  TENDER_POWER: { kind: "tender", note: (n) => tr("power.eachCardStrengthAndDexterity", { n }) },
  CONSTRICT_POWER: { kind: "constrict", note: (n) => tr("power.damageAtEndOfTurn", { n }) },
  ARTIFACT_POWER: { kind: "artifact", note: (n) => tr("power.removesTheNextDebuffs", { n }) },
  // Сегменты многоножки (ReattachPower): убитый сегмент в этот ход не ходит (DEAD_MOVE), в следующий
  // встаёт с +{n} HP, если жив хоть один сегмент; смерть всех живых сегментов разом кончает бой.
  REATTACH_POWER: { kind: "reattach", note: (n) => tr("power.aKilledSegmentRevivesWith", { n }) },
  // Механики элит и боссов (декомпиляция sts2.dll, только чтение):
  // Plow (Ceremonial Beast): непрогнанный урон довёл HP до ≤ n — снимает силу и оглушает (ход врага пропал).
  PLOW_POWER: { kind: "stunAt", note: (n) => tr("power.getItToHpStuns", { n }) },
  // Shriek (Terror Eel): то же оглушение, но следующий ход — Ужас (Vulnerable 99 на игрока).
  SHRIEK_POWER: { kind: "stunTerror", note: (n) => tr("power.hpStunThenTerrorKill", { n }) },
  // Crab Rage (Kaiser Crab): смерть другого краба — выживший +6 силы и 99 блока.
  CRAB_RAGE_POWER: { kind: "rage", note: (n) => tr("power.killOneCrabAndThe", { n }) },
  // Surrounded (на игроке): краб за спиной бьёт ×1,5; цель карты разворачивает игрока (facing из мода 0.3.5).
  SURROUNDED_POWER: { kind: "surrounded", note: (n) => tr("power.backAttack15Your", { n }) },
  // Slow (Bygone Effigy): каждая сыгранная карта +10% урона атак по нему (числа карт — на момент снимка).
  SLOW_POWER: { kind: "slow", note: (n) => tr("power.eachCard10DamageTo", { n }) },
  // Personal Hive (Entomancer): каждый удар атакой по нему — +n статусов в колоду добора.
  PERSONAL_HIVE_POWER: { kind: "hive", note: (n) => tr("power.eachAttackHitAddsStatus", { n }) },
  // Vital Spark (Infested Prisms): твои Skill испорчены — каждый сыгранный: +n к каждому удару врагов до конца их хода.
  VITAL_SPARK_POWER: { kind: "taint", note: (n) => tr("power.eachSkillYouPlayTo", { n }) },
  // Painful Stabs (Test Subject): непрогнанный удар — +n Wound в сброс.
  PAINFUL_STABS_POWER: { kind: "stabs", note: (n) => tr("power.eachUnblockedHitAddsWound", { n }) },
  // Asleep (Lagavulin Matriarch): спит n ходов; непрогнанный урон будит (Plating снимается).
  ASLEEP_POWER: { kind: "asleep", note: (n) => tr("power.asleepForMoreHpDamage", { n }) },
  // Sandpit (The Insatiable): счётчик −1 в начале хода врага, на 0 — игрок съеден; Frantic Escape +1.
  SANDPIT_POWER: { kind: "sandpit", note: (n) => tr("power.eatsYouInFranticEscape", { n }) },
  // Сверка «нейтральных» сил с кодом игры (только чтение) — эти меняют ход:
  // Burrowed (Tunneler): блок не снимается; сломаешь весь блок — оглушишь (ход врага пропал).
  BURROWED_POWER: { kind: "burrowed", note: (n) => tr("power.breakAllItsBlockTo", { n }) },
  // Slumber (Slumbering Beetle): каждый удар по HP −1; на 0 — проснётся.
  SLUMBER_POWER: { kind: "slumber", note: (n) => tr("power.wakesAfterHpHits", { n }) },
  // Ravenous (Corpse Slug): смерть другого врага — слизень оглушён и +{n} силы.
  RAVENOUS_POWER: { kind: "ravenous", note: (n) => tr("power.killingTheOtherStunsIt", { n }) },
  // Imbalanced (Bowlbug): его атака полностью в блок — он оглушён (следующий ход пропал).
  IMBALANCED_POWER: { kind: "imbalanced", note: (n) => tr("power.fullyBlockItsAttackTo", { n }) },
  // Paper Cuts: пропущенный удар атакой — −{n} макс. HP.
  PAPER_CUTS_POWER: { kind: "paperCuts", note: (n) => tr("power.unblockedHitMaxHp", { n }) },
  // Suck: атака, прошедшая через блок, — +{n} силы.
  SUCK_POWER: { kind: "suck", note: (n) => tr("power.hitThroughBlockStrength", { n }) },
  // Galvanic: каждая сыгранная Сила (Galvanized) — {n} урона тебе.
  GALVANIC_POWER: { kind: "galvanic", note: (n) => tr("power.eachPowerYouPlayDeals", { n }) },
  // Chains of Binding (на тебе): из карт Bound за ход можно сыграть одну.
  CHAINS_OF_BINDING_POWER: { kind: "chains", note: (n) => tr("power.onlyOneBoundCardPer", { n }) },
  // Withering Presence: каждая 6-я карта — Wither в руку (3 урона в конце хода); число — карт до неё.
  WITHERING_PRESENCE_POWER: { kind: "wither", note: (n) => tr("power.inCardsAWitherIn", { n }) },
  // Рост силы в конце хода врага (Ritual, Territorial, High Voltage) — гонка в оценке (rampGrowth).
  RITUAL_POWER: { kind: "growth", note: (n) => tr("power.strengthEveryTurn", { n }) },
  TERRITORIAL_POWER: { kind: "growth", note: (n) => tr("power.strengthEveryTurn", { n }) },
  HIGH_VOLTAGE_POWER: { kind: "growth", note: (n) => tr("power.strengthEveryTurn", { n }) },
  // Силы, которые накладывают твои карты и зелья, — их считает simulate (снимок + наложенное в ходу).
  POISON_POWER: { kind: "sim" },
  DOOM_POWER: { kind: "sim" },
  STRANGLE_POWER: { kind: "sim" },
  SIC_EM_POWER: { kind: "sim" },
  OBLIVION_POWER: { kind: "sim" },
  HANG_POWER: { kind: "sim" },
  DEBILITATE_POWER: { kind: "sim" },
  DEMISE_POWER: { kind: "sim" }
};

// Числа уже учтены игрой (урон/блок/стоимость через хуки модификации).
const GAME = new Set([
  "STRENGTH_POWER", "DEXTERITY_POWER", "VULNERABLE_POWER", "WEAK_POWER", "FRAIL_POWER", "FLUTTER_POWER",
  "SOAR_POWER", "SHRINK_POWER", "VIGOR_POWER", "TANGLED_POWER", "BACK_ATTACK_LEFT_POWER",
  "BACK_ATTACK_RIGHT_POWER",
  // Dampen ухудшает карты — числа карт из мода уже ухудшены; Hex — Ethereal у карт Hexed (ключевые слова мода
  // и hand[].affliction ≥ 0.3.13); Conqueror — ×2 Sovereign Blade по цели (превью мода); временная −Сила
  // (Mangle, Dark Shackles, Enfeebling Touch, Monarch's Gaze, Piercing Wail, Shackling Potion) — в намерениях.
  "DAMPEN_POWER", "HEX_POWER", "CONQUEROR_POWER", "MANGLE_POWER", "DARK_SHACKLES_POWER", "ENFEEBLING_TOUCH_POWER",
  "MONARCHS_GAZE_STRENGTH_DOWN_POWER", "PIERCING_WAIL_POWER", "SHACKLING_POTION_POWER"
]);

const NO_FINAL_KILL = new Set([
  "ADAPTABLE_POWER", "ILLUSION_POWER", "INFESTED_POWER", "STOCK_POWER", "SURPRISE_POWER",
  "STEAM_ERUPTION_POWER"
]);

// Разобраны и на расчёт текущего хода не влияют.
// Проверено по коду игры: Battleworn Dummy/Escape Artist/Hatch — счётчики будущих ходов; Heist/Swipe/Thievery/
// Possess — добыча и украденное возвращаются при смерти; Nemesis — Intangible через ход (текущий — Intangible);
// Plating врага — блок в конце его хода; Rampart — блок в начале твоего хода (уже в снимке); Knockdown,
// Flanking, Tag Team — только против урона союзников (кооператив); Soulbound — Soul в колоду добора.
const NEUTRAL = new Set([
  "BATTLEWORN_DUMMY_TIME_LIMIT_POWER", "ESCAPE_ARTIST_POWER", "HATCH_POWER", "HEIST_POWER", "NEMESIS_POWER",
  "PLATING_POWER", "POSSESS_SPEED_POWER", "POSSESS_STRENGTH_POWER", "RAMPART_POWER", "SWIPE_POWER", "THIEVERY_POWER",
  "KNOCKDOWN_POWER", "FLANKING_POWER", "TAG_TEAM_POWER", "SOULBOUND_POWER"
]);

// Силы, которые твои карты, зелья и реликвии накладывают на врагов (код игры: PowerCmd.Apply по цели/врагам).
const PLAYER_ON_ENEMY = [
  "POISON_POWER", "DOOM_POWER", "WEAK_POWER", "VULNERABLE_POWER", "STRANGLE_POWER", "MANGLE_POWER", "CONQUEROR_POWER",
  "ENFEEBLING_TOUCH_POWER", "DEBILITATE_POWER", "SIC_EM_POWER", "OBLIVION_POWER", "HANG_POWER", "DARK_SHACKLES_POWER",
  "KNOCKDOWN_POWER", "TAG_TEAM_POWER", "FLANKING_POWER", "SOULBOUND_POWER", "MONARCHS_GAZE_STRENGTH_DOWN_POWER",
  "PIERCING_WAIL_POWER", "SHRINK_POWER", "DEMISE_POWER", "SHACKLING_POTION_POWER", "STRENGTH_POWER", "ARTIFACT_POWER"
];

// Разобраны, но влияние на расчёт не смоделировано.
const UNKNOWN = new Set([]);

// Хуки, которые сами по себе не меняют результат текущего хода сверх чисел игры.
const SAFE_HOOKS = new Set([
  "ModifyDamageAdditive", "ModifyDamageMultiplicative", "ModifyDamageCap", "ModifyBlockAdditive",
  "ModifyBlockMultiplicative", "TryModifyEnergyCostInCombat", "AfterModifyingDamageAmount",
  "AfterModifyingBlockAmount", "AfterSideTurnEnd", "AfterSideTurnStart", "AfterSideTurnStartLate",
  "BeforeSideTurnStart", "BeforeSideTurnEnd", "BeforeSideTurnEndEarly", "BeforeSideTurnEndVeryEarly",
  "AfterTurnEnd", "AfterCombatEnd", "BeforeCombatStart", "AfterCardEnteredCombat", "AfterCardDrawn",
  "AfterModifyingPowerAmountReceived", "AfterModifyingPowerAmountGiven", "AfterEnergyReset",
  "AfterBlockCleared", "ModifyHandDraw", "ModifyMaxEnergy", "AfterShuffle", "TryModifyKeywordsInCombat",
  "ModifyRewards", "AfterPowerAmountChanged"
]);

let hooksCache = null;
function powerHooks() {
  if (hooksCache) return hooksCache;
  try {
    hooksCache = JSON.parse(fs.readFileSync(HOOKS_PATH, "utf8")).powers || {};
  } catch {
    hooksCache = {};
  }
  return hooksCache;
}

function keyOf(id) {
  return String(id || "").replace(/^POWER\./, "");
}

function classifyPower(id) {
  const key = keyOf(id);
  if (MODELED[key]) return { category: "modeled", ...MODELED[key] };
  if (GAME.has(key)) return { category: "game" };
  if (NO_FINAL_KILL.has(key)) return { category: "nokill" };
  if (NEUTRAL.has(key)) return { category: "neutral" };
  if (UNKNOWN.has(key)) return { category: "unknown" };
  const record = powerHooks()[`POWER.${key}`];
  if (!record) return { category: "unknown" };
  // Не монстровая сила (обычно наложена твоими картами: Poison, Doom…): разбираем по хукам.
  const risky = record.hooks.filter((hook) => !SAFE_HOOKS.has(hook) && !/^ModifyHpLost/.test(hook));
  if (record.hooks.some((hook) => /^ModifyHpLost/.test(hook))) return { category: "unknown" };
  return risky.length ? { category: "unknown", hooks: risky } : { category: "neutral" };
}

// Хуки, которыми сила меняет числа текущего хода (урон, блок, число розыгрышей, триггеры на сыгранную карту).
const TURN_HOOK = /^(Modify(Damage|Block|CardPlayCount|HitCount|EnergyCost|Attack)|AfterCardPlayed|BeforeCardPlayed|AfterDamageGiven|AfterAttack|BeforeAttack|AfterCardExhausted|AfterBlockGained|AfterCardDrawn|AfterCardGenerated)/;
function turnHooks(id) {
  const record = powerHooks()[`POWER.${keyOf(id)}`];
  return record ? record.hooks.filter((hook) => TURN_HOOK.test(hook)) : [];
}

function powerNote(power) {
  const c = classifyPower(power.id);
  if (!c.note) return null;
  return c.note(power.displayAmount ?? power.amount ?? "");
}

// Все силы, которые бывают на врагах или от врагов на тебе: у монстров (код Monsters) и наложенные тобой.
function enemyPowerIds() {
  const hooks = powerHooks();
  const ids = Object.keys(hooks).filter((id) => hooks[id].monster);
  for (const key of PLAYER_ON_ENEMY) if (!ids.includes(`POWER.${key}`)) ids.push(`POWER.${key}`);
  return ids.sort();
}

// Покрытие сил врагов (для отчёта и тестов): game/modeled — точно, neutral — проверено, ход не меняет,
// nokill — смерть не окончательна (летал не объявляем), unknown — без модели.
function monsterPowerCoverage() {
  const counts = { game: 0, modeled: 0, neutral: 0, nokill: 0, unknown: 0 };
  const byCategory = { game: [], modeled: [], neutral: [], nokill: [], unknown: [] };
  for (const id of enemyPowerIds()) {
    const { category } = classifyPower(id);
    counts[category] += 1;
    byCategory[category].push(keyOf(id));
  }
  return { counts, byCategory };
}

module.exports = { turnHooks, classifyPower, powerNote, monsterPowerCoverage, enemyPowerIds, MODELED, PLAYER_ON_ENEMY };
