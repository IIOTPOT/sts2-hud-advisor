// Совет у костра по снимку мода (screenType: rest). Чистая функция: блок rest из мода
// (действия с признаком доступности, сколько HP даст отдых, путь до босса/элиты) + состояние
// забега → «отдохни» или «улучши X» и 3 лучших кандидата на улучшение. Никакого I/O, кроме
// чтения офлайн-снимка Codex (codex-extra.js).
//
// 1. Отдых или улучшение — по единой цене HP (hp-cost.js). По умолчанию улучшение; отдых —
//    когда HP не хватает на ближайший вынужденный бой (босс или элита, которую не обойти до
//    следующего костра) с запасом, растущим с возвышением, плюс средняя потеря по пути. Если до
//    угрозы будет ещё костёр — сейчас улучшение, отдых потом, если HP не хватит дойти до него.
//    Перелечивание считается точно: если отдых вылечит меньше половины лечения — улучшение.
//    Слабое лучшее улучшение (тир C/D) — отдых и при небольшом запасе (< 10% макс. HP).
//    В конце акта HP сверх нужного на босса почти бесплатен: Древний в начале следующего акта
//    вернёт 80–100% недостающего (код игры), — поэтому отдых там ценен только ради самого босса.
//    Статистика костров Codex (A10) — объяснение в причине.
// 2. Прочие действия (Dig, Lift, Cook… от реликвий) — только когда не отдыхаем, и только если
//    у сильных игроков после них прирост винрейта (lift) заметно выше, чем после Smith.
// 3. Какую карту улучшать — Upgrade Elo из Codex для персонажа (срез A10 → все → общий),
//    усадка к медиане среза при малой выборке: elo' = (n·elo + K·медиана) / (n + K).
//    Уже есть улучшенная копия той же карты → −COPY_PENALTY за каждую (второе улучшение той же
//    карты даёт меньше нового). Нет данных — правило: редкость и тип (сила > навык > атака,
//    базовые Strike/Defend последние).

const { getCampfireStats, getUpgradeStats, getUpgradeMedian, normalizeCharacter } = require("../codex-extra");
const { titleFromGameId } = require("../game-save");
const { hpCost, hallwayLoss, needHp } = require("./hp-cost");
const { capitalize, decimal, pair, tr } = require("../i18n");

const HEAL_FRACTION = 0.3;
// Слабое улучшение: отдыхать и при запасе меньше этой доли макс. HP.
const WEAK_UPGRADE_SPARE = 0.1;
const REACH_RISK = 0.03;
// Усадка Elo: псевдо-улучшения в сторону медианы среза.
const ELO_PRIOR_PICKS = 60;
const COPY_PENALTY = 40;
// Прочее действие должно обогнать Smith по lift хотя бы на столько п.п. и иметь выборку.
const ALT_LIFT_MARGIN = 1.5;
const ALT_MIN_CHOSEN = 5000;
// Тир кандидата по отступу Elo от медианы среза.
const TIER_STEPS = [[300, "S"], [150, "A"], [0, "B"], [-200, "C"]];
// Откат без данных: сдвиг Elo от медианы по редкости и типу.
const RARITY_OFFSET = { Rare: 150, Uncommon: 60, Common: 0, Basic: -250, Ancient: 150, Event: 40 };
const TYPE_OFFSET = { Power: 40, Skill: 10, Attack: 0 };
const FALLBACK_MEDIAN = 1500;

const ALT_LABELS = {
  get DIG() { return tr("rest.dig"); }, get LIFT() { return tr("rest.lift"); }, get COOK() { return tr("rest.cook"); }, get CLONE() { return tr("rest.clone"); },
  get KINDLE() { return tr("rest.kindle"); }, get HATCH() { return tr("rest.hatch"); }, get RESTORE() { return tr("rest.mend"); }, get EVOLVE() { return tr("rest.evolve"); }
};

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function pct(value) {
  return `${Math.round(value * 100)}%`;
}

function floorsWord(n) {
  return tr("common.floors", { n });
}

function tierFromDelta(delta) {
  for (const [step, tier] of TIER_STEPS) if (delta >= step) return tier;
  return "D";
}

function isBasicStarter(card) {
  return /^CARD\.(STRIKE|DEFEND)(_|$)/.test(String(card?.id || ""));
}

// Доля отдыха среди выборов у костра при низком и нормальном HP (из lowHpShare по действиям).
function restShareByHp(choices) {
  if (!choices?.HEAL) return null;
  let low = 0;
  let high = 0;
  for (const row of Object.values(choices)) {
    if (!row || !Number.isFinite(row.chosen) || !Number.isFinite(row.lowHpShare)) continue;
    low += row.chosen * row.lowHpShare / 100;
    high += row.chosen * (1 - row.lowHpShare / 100);
  }
  const heal = choices.HEAL;
  const healLow = heal.chosen * heal.lowHpShare / 100;
  const healHigh = heal.chosen * (1 - heal.lowHpShare / 100);
  return { low: low ? healLow / low : null, high: high ? healHigh / high : null };
}

// Кандидаты на улучшение: уникальные карты колоды, которые можно улучшить.
function upgradeCandidates(deckCards, upgradable, character) {
  const cards = asArray(deckCards);
  const allowed = Array.isArray(upgradable) ? new Set(upgradable) : null;
  const median = getUpgradeMedian(character) ?? FALLBACK_MEDIAN;
  const groups = new Map();
  cards.forEach((card, index) => {
    if (!card?.id) return;
    const group = groups.get(card.id) || { card, copies: 0, upgradedCopies: 0, upgradableCopies: 0 };
    group.copies += 1;
    if (card.upgraded) group.upgradedCopies += 1;
    const canUpgrade = allowed
      ? allowed.has(index)
      : !card.upgraded && !/curse|status/i.test(`${card.type || ""} ${card.rarity || ""}`);
    if (canUpgrade) {
      group.upgradableCopies += 1;
      if (!group.sample || group.sample.upgraded) group.sample = card;
    }
    groups.set(card.id, group);
  });

  const out = [];
  for (const group of groups.values()) {
    if (!group.upgradableCopies) continue;
    const card = group.sample || group.card;
    const stats = getUpgradeStats(card.id, character);
    let elo;
    let center;
    let reason;
    if (stats) {
      center = stats.median ?? median;
      elo = (stats.picks * stats.elo + ELO_PRIOR_PICKS * center) / (stats.picks + ELO_PRIOR_PICKS);
      const strong = String(stats.slice).startsWith("a10") ? tr("rest.strongPlayers") : tr("rest.players");
      const volume = stats.picks >= 1000 ? tr("rest.k", { replace: decimal((stats.picks / 1000).toFixed(1)) }) : String(stats.picks);
      reason = tr("rest.upgradeElo", { elo: Math.round(stats.elo), strong, volume });
    } else {
      center = median;
      elo = median + (RARITY_OFFSET[card.rarity] ?? 0) + (TYPE_OFFSET[card.type] ?? 0) + (isBasicStarter(card) ? -150 : 0);
      reason = tr("rest.noStatsRatedByRarity");
    }
    if (group.upgradedCopies) {
      elo -= COPY_PENALTY * group.upgradedCopies;
      reason += tr("rest.alreadyHave", { titleFromGameId: titleFromGameId(card.id) });
    } else if (group.copies > 1) {
      reason += tr("rest.copies", { copies: group.copies });
    }
    const name = titleFromGameId(card.id);
    out.push({
      id: card.id,
      name,
      displayName: name,
      type: card.type || null,
      rarity: card.rarity || null,
      copies: group.copies,
      elo: Math.round(elo),
      delta: Math.round(elo - center),
      source: stats ? "codex" : "rule",
      tier: tierFromDelta(elo - center),
      score: null,
      reasons: [reason]
    });
  }
  return out.sort((a, b) => b.elo - a.elo || a.name.localeCompare(b.name));
}

function optionMap(options) {
  const map = new Map();
  for (const option of asArray(options)) {
    if (option?.id) map.set(String(option.id).toUpperCase(), option);
  }
  return map;
}

function available(map, id) {
  const option = map.get(id);
  return Boolean(option && option.enabled !== false);
}

// adviseRest(rest, state) → { recommendation, detail, restAction, ranked, ... }
// rest — нормализованный блок rest из mod-bridge: { options[{id,title,enabled}], healAmount,
// upgradable[индексы колоды], ahead{bossIn, eliteIn, restIn, shopIn, eliteAvoidable} }.
function adviseRest(rest = {}, state = {}) {
  const options = optionMap(rest.options);
  const character = normalizeCharacter(state.characterId || state.character);
  const hp = Number(state.hp);
  const maxHp = Number(state.maxHp);
  const hasHp = Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0;
  const heal = Number.isFinite(rest.healAmount) ? rest.healAmount : (hasHp ? Math.floor(maxHp * HEAL_FRACTION) : null);
  const ratio = hasHp ? hp / maxHp : null;
  const missing = hasHp ? maxHp - hp : null;

  const ranked = upgradeCandidates(state.deckCards, rest.upgradable, character);
  const best = ranked[0] || null;
  const canHeal = available(options, "HEAL");
  const canSmith = available(options, "SMITH") && Boolean(best);

  const campfire = getCampfireStats("a10");
  const shares = restShareByHp(campfire?.choices);
  const weakUpgrade = !best || best.tier === "C" || best.tier === "D";
  const cost = hasHp ? hpCost(state, rest.ahead) : null;
  // Причина: хватит ли HP на ближайший вынужденный бой; в конце акта — что HP вернёт Древний.
  const context = cost ? [cost.needLine, cost.cheap ? cost.refundLine : null].filter(Boolean).join(", ") : null;
  const costOpts = { act: state.act, ascension: state.ascension, characterId: state.characterId, maxHp };

  let action;
  const reasons = [];
  if (!options.size) {
    return {
      recommendation: tr("rest.restSiteUsedProceed"),
      detail: context ? `${context}.` : tr("rest.restSiteActionAlreadyChosen"),
      restAction: null,
      pick: null,
      ranked: [],
      confidence: 60
    };
  }
  if (canHeal && !canSmith) {
    action = "HEAL";
    reasons.push(best ? tr("rest.upgradingIsntAvailableNow") : tr("rest.nothingToUpgrade"));
  } else if (!canHeal && canSmith) {
    action = "SMITH";
  } else if (!canHeal && !canSmith) {
    action = null;
  } else if (ratio === null) {
    action = "SMITH";
    reasons.push(tr("rest.hpUnknownDefaultingToAn"));
  } else if (heal !== null && missing < heal * 0.5) {
    action = "SMITH";
    reasons.push(tr("rest.restingHealsOnlyOfHp", { missing, heal }));
  } else {
    let restNow;
    if (cost.threat.restBefore) {
      // До угрозы будет ещё костёр: отдых сейчас — только если не дойти до него.
      const restIn = Number(rest.ahead?.restIn);
      // HP перед последним боем по пути к костру (бои между — средняя потеря по пути).
      const toNext = hallwayLoss(Math.max(0, restIn - 2), costOpts);
      // Дойти до костра: риск смерти в обычном бою не выше REACH_RISK.
      const floor = needHp("monster", { ...costOpts, minRisk: REACH_RISK });
      restNow = hp - toNext < floor;
      if (!restNow) reasons.push(tr("rest.nextRestSiteInYou", { restIn }));
    } else {
      restNow = cost.spare < 0 || (weakUpgrade && cost.spare < maxHp * WEAK_UPGRADE_SPARE);
      if (restNow && cost.spare >= 0) reasons.push(tr("rest.theBestUpgradeIsWeak"));
    }
    action = restNow ? "HEAL" : "SMITH";
    if (restNow && shares?.low) reasons.push(tr("rest.atLowHpStrongPlayers", { pct: pct(shares.low) }));
    if (!restNow && shares?.high) reasons.push(tr("rest.withHpToSpareStrong", { pct: pct(shares.high) }));
  }

  // Прочие действия костра (от реликвий): только вместо улучшения, по lift сильных игроков.
  if (action === "SMITH" || (action === null && options.size)) {
    const smithLift = campfire?.choices?.SMITH?.lift ?? 0;
    let alt = null;
    for (const [id, option] of options) {
      if (id === "HEAL" || id === "SMITH" || id === "MEND" || option.enabled === false) continue;
      const stats = campfire?.choices?.[id];
      if (!stats || !Number.isFinite(stats.lift) || (stats.chosen || 0) < ALT_MIN_CHOSEN) continue;
      if (stats.lift >= smithLift + ALT_LIFT_MARGIN && (!alt || stats.lift > alt.stats.lift)) alt = { id, option, stats };
    }
    if (alt) {
      action = alt.id;
      const lift = (x) => `${x >= 0 ? "+" : ""}${decimal(Math.round(x * 10) / 10)}`;
      reasons.unshift(tr("rest.afterWinRateIsPp", { title: pair(alt.option.title || alt.id, ALT_LABELS[alt.id] || alt.option.title || alt.id), lift: lift(alt.stats.lift), lift2: lift(smithLift) }));
    }
  }

  let recommendation;
  if (action === "HEAL") {
    recommendation = heal !== null ? tr("rest.restHp", { heal: Math.min(heal, missing ?? heal) }) : tr("rest.rest");
  } else if (action === "SMITH") {
    recommendation = tr("rest.upgrade", { best: best.name });
    reasons.push(`${best.name}: ${best.reasons[0]}`);
  } else if (action) {
    const option = options.get(action);
    recommendation = pair(option.title || ALT_LABELS[action] || action, ALT_LABELS[action] || option.title || action);
  } else {
    recommendation = tr("rest.pickAnAvailableAction");
  }

  const detailParts = [context, ...reasons].filter(Boolean).map(capitalize);
  return {
    recommendation,
    detail: detailParts.length ? `${detailParts.join(". ")}.` : "",
    restAction: action,
    pick: null,
    heal,
    // Доля макс. HP, которой хватит на ближайший вынужденный бой (для чипа HP в HUD).
    hpTarget: cost ? Math.round(Math.min(1, (cost.need + cost.hallway) / maxHp) * 100) : null,
    hpCost: cost,
    ahead: rest.ahead || null,
    ranked: ranked.slice(0, 3),
    confidence: hasHp ? 75 : 50
  };
}

module.exports = { adviseRest, upgradeCandidates, restShareByHp };
