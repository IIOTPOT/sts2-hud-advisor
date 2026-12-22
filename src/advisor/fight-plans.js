// «План на бой» для элит и боссов: одна короткая строка по главной особой механике врага.
//
// Механики — из декомпиляции sts2.dll (только чтение; список сил по встречам —
// data/generated-elite-mechanics.json, scripts/extract-elite-mechanics.py). Здесь только текст и
// приоритет; влияние на расчёт хода — в mod-combat.js (через power-effects.js, kind).
// Строки ≤ ~60 символов: компактный HUD, максимум одна причина.

const fs = require("node:fs");
const path = require("node:path");
const { classifyPower } = require("./power-effects");
const { tr } = require("./i18n");

const MECHANICS_PATH = path.resolve(__dirname, "..", "..", "data", "generated-elite-mechanics.json");

function turnsText(n) {
  return tr("common.turns", { n });
}

// Сила → строка плана. pri — что важнее, если механик несколько (смерть по таймеру важнее всего).
const PLANS = {
  SANDPIT_POWER: { code: "sandpit", pri: 100, text: (n) => tr("plan.sandpitEatsYouInFrantic", { turnsText: turnsText(n) }) },
  CRAB_RAGE_POWER: { code: "crab_rage", pri: 90, text: () => tr("plan.crabsKillBothInOne") },
  SURROUNDED_POWER: { code: "surrounded", pri: 85, text: () => tr("plan.backAttack15Your") },
  PLOW_POWER: { code: "stun_threshold", pri: 80, text: (n) => tr("plan.getItToHpStuns", { n }) },
  SHRIEK_POWER: { code: "stun_terror", pri: 80, text: (n) => tr("plan.hpStunThenTerrorKill", { n }) },
  HARDENED_SHELL_POWER: { code: "turn_cap", pri: 75, text: (n) => tr("plan.maxDamagePerTurnDont", { n }) },
  ASLEEP_POWER: { code: "asleep", pri: 72, text: (n) => tr("plan.asleepForSetUpPowers", { turnsText: turnsText(n) }) },
  REATTACH_POWER: { code: "reattach", pri: 70, text: () => tr("plan.segmentsReviveKillAllLiving") },
  INTANGIBLE_POWER: { code: "intangible", pri: 68, text: () => tr("plan.intangible1HpPerHit") },
  NEMESIS_POWER: { code: "nemesis", pri: 66, text: () => tr("plan.intangibleEveryOtherTurnHit") },
  SLIPPERY_POWER: { code: "slippery", pri: 64, text: (n) => tr("plan.firstHitsDeal1Hp", { n }) },
  PERSONAL_HIVE_POWER: { code: "hive", pri: 62, text: (n) => tr("plan.eachHitStatusInYour", { n }) },
  VITAL_SPARK_POWER: { code: "taint", pri: 60, text: (n) => tr("plan.eachSkillToItsHits", { n }) },
  PAINFUL_STABS_POWER: { code: "stabs", pri: 58, text: (n) => tr("plan.eachUnblockedHitWoundIn", { n }) },
  ENRAGE_POWER: { code: "enrage", pri: 56, text: (n) => tr("plan.eachSkillYouPlayStrength", { n }) },
  SKITTISH_POWER: { code: "skittish", pri: 54, text: (n) => tr("plan.afterTheFirstHitEach", { n }) },
  SLOW_POWER: { code: "slow", pri: 52, text: () => tr("plan.eachCard10DamageTo") },
  TERRITORIAL_POWER: { code: "race", pri: 50, text: (n) => tr("plan.raceStrengthPerTurnDamage", { n }) },
  RITUAL_POWER: { code: "race", pri: 50, text: (n) => tr("plan.raceStrengthPerTurnDamage", { n }) },
  ARTIFACT_POWER: { code: "artifact", pri: 45, text: (n) => tr("plan.artifactEatsYourFirstDebuffs", { n }) },
  STEAM_ERUPTION_POWER: { code: "eruption", pri: 44, text: () => tr("plan.explodesAfterDeathKeepBlock") },
  ADAPTABLE_POWER: { code: "phases", pri: 43, text: () => tr("plan.revivesInANewPhase") },
  INFESTED_POWER: { code: "infested", pri: 42, text: () => tr("plan.wrigglersCrawlOutWhenIt") },
  MINION_POWER: { code: "leader", pri: 40, text: () => tr("plan.killTheLeaderMinionsFlee") },
  RINGING_POWER: { code: "one_card", pri: 38, text: () => tr("plan.ringingOneCardPerTurn") },
  CHAINS_OF_BINDING_POWER: { code: "chains", pri: 36, text: () => tr("plan.boundCardsOnlyOneCan") },
  HEX_POWER: { code: "hex", pri: 35, text: () => tr("plan.hexedCardsExhaustAtEnd") },
  PLATING_POWER: { code: "plating", pri: 30, text: (n) => tr("plan.platingBlockEveryTurnHit", { n }) }
};

function keyOf(id) {
  return String(id || "").replace(/^POWER\./, "");
}

function amountOf(power) {
  const v = Number.isFinite(power.displayAmount) ? power.displayAmount : power.amount;
  return Number.isFinite(v) ? v : 1;
}

// Главная механика боя по живым силам врагов и игрока (Surrounded, Chains, Hex — на игроке).
function fightPlanFor(enemies, player) {
  let best = null;
  const consider = (power, owner) => {
    const plan = PLANS[keyOf(power.id)];
    if (!plan) return;
    // Прислужник без живого лидера — не план; лидер есть, только если не все враги прислужники.
    if (plan.code === "leader" && enemies.every((e) => (e.powers || []).some((p) => keyOf(p.id) === "MINION_POWER"))) return;
    if (plan.code === "crab_rage" && enemies.filter((e) => (e.powers || []).some((p) => keyOf(p.id) === "CRAB_RAGE_POWER")).length < 2) return;
    if (!best || plan.pri > best.pri) {
      best = { code: plan.code, pri: plan.pri, text: plan.text(amountOf(power)), enemy: owner?.name || null, enemyId: owner?.id || null, power: power.id };
    }
  };
  for (const e of enemies) for (const p of e.powers || []) consider(p, e);
  for (const p of player?.powers || []) consider(p, null);
  if (!best) return null;
  const { pri, ...plan } = best;
  return plan;
}

// Покрытие: сколько элит/боссов текущей версии имеют строку плана, какие их силы не разобраны.
function fightPlanCoverage() {
  let data = { encounters: [] };
  try {
    data = JSON.parse(fs.readFileSync(MECHANICS_PATH, "utf8"));
  } catch {
    // нет файла — пустое покрытие
  }
  const unknown = new Set();
  const encounters = data.encounters.map((e) => {
    const powers = new Set();
    for (const m of e.monsters) for (const list of Object.values(m.powers || {})) for (const id of list) powers.add(id);
    const plans = [];
    for (const id of powers) {
      if (classifyPower(id).category === "unknown") unknown.add(keyOf(id));
      const plan = PLANS[keyOf(id)];
      if (plan && !plans.includes(plan.code)) plans.push(plan.code);
    }
    // Без особых сил: только числа (сила, дебаффы на игрока) — их считает игра и взгляд вперёд.
    return { encounter: e.encounter, roomType: e.roomType, powers: [...powers].map(keyOf), plans, plain: plans.length === 0 };
  });
  return { encounters, unknownPowers: [...unknown], covered: encounters.filter((e) => e.plans.length).length };
}

module.exports = { fightPlanFor, fightPlanCoverage, PLANS };
