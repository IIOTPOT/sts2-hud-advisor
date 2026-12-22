// Единая «цена HP» для костра, маршрута и событий.
//
// Вопрос: сколько стоит потерять (или сберечь) HP сейчас. Ответ складывается из трёх частей.
//
// 1. Сколько HP нужно на ближайший вынужденный бой (needHp). Берём долю смертей в бою этого
//    типа по HP до боя из выгрузки забегов Spire Codex (data/route-stats.json, через lookup
//    маршрута) и ищем наименьшее HP, при котором риск не выше риска при полном HP × (1 + допуск).
//    Допуск сужается с возвышением (riskTolerance): на A9+ враги бьют сильнее (DeadlyEnemies),
//    и к элите или боссу идут почти с полным HP; на низких возвышениях запас меньше. HP делится на
//    силу колоды (factor > 1 — бои этого забега стоят дороже среднего), как в маршруте.
// 2. Вынужденный бой — босс или элита, которую нельзя обойти до следующего костра. Обходимая
//    элита не в счёт: её решает маршрут. Плюс средняя потеря HP в обычных узлах по пути.
// 3. Лечение Древнего в начале следующего акта (код игры v0.111.1: AncientEventModel.
//    BeforeEventStarted лечит недостающее HP целиком, с A2 — AscensionLevel.WearyTraveler — 80%).
//    Значит, если до босса костров больше нет, HP сверх нужного на босса почти бесплатен: после
//    босса Древний вернёт 80–100% недостающего. Если костёр до угрозы есть — HP можно вернуть
//    отдыхом, ценой улучшения, — цена обычная.
//
// perHp — множитель цены одного HP (1 — обычная): < 1 — дёшево (конец акта с запасом),
// > 1 — дорого (HP меньше нужного: каждый потерянный HP заметно повышает риск смерти).

const { tr } = require("../i18n");

const ASC_WEARY_TRAVELER = 2;
const TOLERANCE = [[9, 0.15], [5, 0.5], [0, 1]];
// Средняя потеря HP за обычный узел по пути (часть узлов — не бои): доля от средней потери в бою.
const HALLWAY_SHARE = 0.6;
// Сколько этажей в акте до босса, если мод не дал расстояние (оценка по этажу в акте).
const ACT_FLOORS = 16;
const ESTIMATED_LATE = 3;
const MIN_RISK_LIMIT = 0.02;
const PER_HP_EXPENSIVE = 2;
const PER_HP_EXPENSIVE_MAX = 3;
// Запас сверх нужного, при котором HP в конце акта считается «дешёвым».
const CHEAP_SPARE_SHARE = 0.1;

function ancientRefund(ascension) {
  return Number(ascension) >= ASC_WEARY_TRAVELER ? 0.8 : 1;
}

function riskTolerance(ascension) {
  const a = Number.isFinite(Number(ascension)) ? Number(ascension) : 0;
  for (const [from, tol] of TOLERANCE) if (a >= from) return tol;
  return TOLERANCE[TOLERANCE.length - 1][1];
}

function getLookup(state = {}, lookup) {
  if (lookup) return lookup;
  // Ленивая загрузка: route.js сам использует hp-cost.
  const { createLookup, loadRouteStats } = require("./route");
  return createLookup(loadRouteStats(), state);
}

// Наименьшее HP, при котором риск смерти в бою kind не выше риска при полном HP × (1 + допуск).
function needHp(kind, opts = {}) {
  const maxHp = Number(opts.maxHp) > 0 ? Number(opts.maxHp) : 80;
  const act = Math.min(3, Math.max(1, Number(opts.act) || 1));
  const factor = Number(opts.deckFactor) > 0 ? Number(opts.deckFactor) : 1;
  const lookup = getLookup({ characterId: opts.characterId, ascension: opts.ascension }, opts.lookup);
  const full = lookup.death(kind, act, maxHp / factor);
  // Обычные бои при полном HP почти не убивают: допуск от нуля бессмыслен, нужен нижний предел.
  const limit = Math.max(full * (1 + riskTolerance(opts.ascension)), Number(opts.minRisk) || MIN_RISK_LIMIT);
  for (let hp = 1; hp <= maxHp; hp += 1) {
    if (lookup.death(kind, act, hp / factor) <= limit) return hp;
  }
  return maxHp;
}

// Средняя потеря HP за floors обычных узлов в акте act.
function hallwayLoss(floors, opts = {}) {
  if (!(floors > 0)) return 0;
  const act = Math.min(3, Math.max(1, Number(opts.act) || 1));
  const factor = Number(opts.deckFactor) > 0 ? Number(opts.deckFactor) : 1;
  const lookup = getLookup({ characterId: opts.characterId, ascension: opts.ascension }, opts.lookup);
  const mean = lookup.fight("monster", act, Number(opts.floorIndex) || 6).mean;
  return Math.round(floors * mean * HALLWAY_SHARE * factor);
}

function finite(value) {
  return Number.isFinite(value) ? value : null;
}

// Ближайший вынужденный бой по блоку ahead мода (костёр) или по этажу в акте.
function nextThreat(state = {}, ahead = null) {
  const a = ahead || {};
  let bossIn = finite(a.bossIn);
  const estimated = bossIn === null;
  if (bossIn === null && Number.isFinite(Number(state.floor))) bossIn = Math.max(1, ACT_FLOORS - Number(state.floor));
  const eliteIn = finite(a.eliteIn);
  const restIn = finite(a.restIn);
  const eliteForced = eliteIn !== null && a.eliteAvoidable === false &&
    (bossIn === null || eliteIn < bossIn) && (restIn === null || eliteIn <= restIn);
  if (eliteForced) return { kind: "elite", in: eliteIn, restBefore: false, estimated: false };
  return {
    kind: "boss",
    in: bossIn,
    restBefore: restIn !== null && bossIn !== null && restIn < bossIn,
    estimated
  };
}

// hpCost(state, ahead, options) → { threat, need, hallway, spare, refund, perHp, cheap, reason, needLine, refundLine }
// state: hp, maxHp, ascension, act, floor, characterId; ahead: блок rest.ahead мода (или null);
// options: deckFactor, lookup.
function hpCost(state = {}, ahead = null, options = {}) {
  const maxHp = Number(state.maxHp) > 0 ? Number(state.maxHp) : null;
  const hp = Number.isFinite(Number(state.hp)) ? Number(state.hp) : null;
  if (maxHp === null || hp === null) return null;
  const opts = {
    act: state.act,
    ascension: state.ascension,
    characterId: state.characterId,
    maxHp,
    deckFactor: options.deckFactor,
    lookup: options.lookup
  };
  const threat = nextThreat(state, ahead);
  const need = needHp(threat.kind, opts);
  const hallwayFloors = threat.in !== null ? Math.max(0, threat.in - 1) : 0;
  const hallway = threat.restBefore ? 0 : hallwayLoss(hallwayFloors, opts);
  const spare = hp - need - hallway;
  const refund = ancientRefund(state.ascension);
  // Без карты (событие) костры впереди неизвестны: «конец акта» — только за ESTIMATED_LATE этажей до босса.
  const endOfAct = threat.kind === "boss" && !threat.restBefore &&
    (!threat.estimated || (threat.in !== null && threat.in <= ESTIMATED_LATE));
  const cheap = endOfAct && spare >= maxHp * CHEAP_SPARE_SHARE;

  let perHp = 1;
  if (spare < 0) perHp = Math.min(PER_HP_EXPENSIVE_MAX, PER_HP_EXPENSIVE + -spare / (maxHp * 0.2));
  else if (cheap) perHp = Math.max(0.1, 1 - refund + 0.2);
  else if (threat.restBefore) perHp = 0.8;

  const label = threat.kind === "elite" ? tr("hpCost.theElite") : tr("hpCost.theBoss");
  const where = threat.in !== null && !threat.estimated ? tr("hpCost.in", { in: threat.in }) : "";
  const refundLine = tr("hpCost.afterTheBossTheAncient", { extra: refund >= 1 ? tr("hpCost.allMissingHp") : tr("hpCost.n80OfMissingHp") });
  const needLine = spare < 0
    ? tr("hpCost.hpNeeds", { hp, maxHp, label, need: need + hallway, where })
    : tr("hpCost.hpIsEnoughNeeds", { hp, maxHp, label, need: need + hallway, where });
  let reason = needLine;
  if (spare >= 0 && cheap) reason = tr("hpCost.hpToSpare", { extra: threat.estimated ? tr("hpCost.endOfTheAct") : tr("hpCost.noRestSitesBeforeThe"), refundLine });

  return { threat, need, hallway, spare, refund, perHp: Math.round(perHp * 100) / 100, cheap, endOfAct, reason, needLine, refundLine };
}

module.exports = { ancientRefund, hallwayLoss, hpCost, needHp, nextThreat, riskTolerance };
