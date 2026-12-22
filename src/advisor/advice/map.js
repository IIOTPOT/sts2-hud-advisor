// Map advice (MAP-02 / MAP-03) — strategic, объяснимый совет на экране карты,
// выраженный через тот же rule-engine, что battle/event advice (evaluateRules +
// buildRunProfile). Зеркалит advice/battle.js: ordered MAP_RULES → evaluateRules
// → breakdown → steps → {recommendation, detail, pick:null}.
//
// ВАЖНО (MAP-03 / Pitfall 4 / Open Q1 RESOLVED): сейв несёт только backward-looking
// `map_point_history`, а НЕ forward reachable graph. Поэтому hasNodeData === false
// этот milestone, дормантные per-node route-правила остаются inert, и совет
// СТРАТЕГИЧЕСКИЙ (качественные принципы), а не позиционный: НИКОГДА не называем
// конкретный/позиционный узел и НИКОГДА не заявляем «оптимальный путь», пока
// hasNodeData === false. pick === null ВСЕГДА (observe-only инвариант).
//
// Английские node/card-имена остаются английскими, формулировки русские (CLAUDE.md).

const { evaluateRules } = require("../rules/evaluate-rules");
const { buildRunProfile } = require("../reward-scorer");
const { tr } = require("../i18n");

// FALLBACK_STEP — единый русский стратегический принцип, когда ни одно правило не
// сработало (mirror battle FALLBACK_STEP / `if (!steps.length)`).
const FALLBACK_STEP =
  "map.mapPlanAtLowHp";

// HP-порог: ниже него «низкий HP» — приоритет безопасности (Rest > Elite).
const LOW_HP = 0.45;
// HP-порог здоровья: на/выше него дека «может позволить» жадность (Elite).
const HEALTHY_HP = 0.85;

// hasNodeData — ДОРМАНТНЫЙ future seam. TRUE только если mapEntity несёт массив
// forward-узлов. Сейв этого milestone их НЕ даёт (Open Q1 RESOLVED — только
// backward map_point_history), поэтому всегда FALSE → per-node route-правила inert.
function hasNodeData(mapEntity) {
  return Boolean(
    mapEntity && Array.isArray(mapEntity.nodes) && mapEntity.nodes.length > 0
  );
}

// deckStrength — грубая числовая «сила деки» из buildRunProfile-формы полей
// (attack/scaling/архетипы). NaN-safe: отсутствующие поля → 0.
function deckStrength(profile = {}) {
  const attack = Number(profile.attackCount) || 0;
  const scaling = Number(profile.scalingCount) || 0;
  const dominant = Array.isArray(profile.dominantArchetypes)
    ? profile.dominantArchetypes.length
    : 0;
  return attack + scaling * 1.5 + dominant * 2;
}

// scoreNode — ЧИСТЫЙ leaf-скорер (no side effects, no I/O) над ВЕРИФИЦИРОВАННОЙ
// вокабулярой типов узлов (monster/elite/rest_site/shop/treasure/event/unknown/
// ancient/boss — НЕ выдумывать типы). Возвращает {score:number, reasons:string[]}.
// NaN-safe: hpRatio может быть null (hp/maxHp отсутствуют) → пропускаем числовые
// сравнения по HP. Любой неизвестный/мусорный тип → нейтральный балл + reason, без
// throw. Тестируем синтетическими типами (Pitfall 1 — НЕ требует icon detection).
function scoreNode(nodeType, profile = {}, hpRatio = null) {
  const type = String(nodeType || "unknown").toLowerCase();
  const hp = typeof hpRatio === "number" && Number.isFinite(hpRatio) ? hpRatio : null;
  const lowHp = hp !== null && hp < LOW_HP;
  const healthyHp = hp === null || hp >= HEALTHY_HP;
  const strength = deckStrength(profile);
  const strongDeck = strength >= 5;
  const act = Number(profile.act) || 1;

  let score = 0;
  const reasons = [];

  switch (type) {
    case "rest_site": {
      score = 4;
      if (lowHp) {
        score += 5;
        reasons.push(tr("map.restLowHpRestingBeats"));
      } else {
        reasons.push(tr("map.restAFallbackHealUpgrade"));
      }
      if (act >= 2) {
        score += 1;
        reasons.push(tr("map.restDeeperInTheRun"));
      }
      break;
    }
    case "elite": {
      score = 3;
      if (lowHp) {
        score -= 4;
        reasons.push(tr("map.eliteDangerousAtLowHp"));
      } else if (strongDeck && healthyHp) {
        score += 5;
        reasons.push(tr("map.eliteAStrongDeckAt"));
      } else {
        score += 1;
        reasons.push(tr("map.eliteTheRelicIsValuable"));
      }
      break;
    }
    case "shop": {
      score = 3;
      reasons.push(tr("map.shopRemoveWeakCardsAnd"));
      if (act >= 2) {
        score += 1;
        reasons.push(tr("map.shopBeforeTheBossGood"));
      }
      break;
    }
    case "treasure": {
      score = 4;
      reasons.push(tr("map.treasureAFreeRelicWith"));
      break;
    }
    case "event": {
      score = 2.5;
      reasons.push(tr("map.eventVariableOutcomePossibleReward"));
      break;
    }
    case "monster": {
      score = 2;
      reasons.push(tr("map.monsterANormalFightA"));
      if (lowHp) {
        score -= 1;
        reasons.push(tr("map.monsterAtLowHpEven"));
      }
      break;
    }
    case "boss": {
      score = 1;
      reasons.push(tr("map.bossPrepareInAdvanceHp"));
      break;
    }
    case "ancient": {
      score = 3;
      reasons.push(tr("map.ancientASpecialNodeJudge"));
      break;
    }
    case "unknown":
    default: {
      score = 2;
      reasons.push(tr("map.unknownNodeTypeNotRecognized"));
      break;
    }
  }

  return { score: Math.round(score * 10) / 10, reasons };
}

// MAP_RULES — УПОРЯДОЧЕННЫЙ массив (source order ЕСТЬ поведение: определяет steps[0]
// и порядок detail-join). Порядок: HP-safety-first → greed → act-pressure. HP-safety
// ОБЯЗАН опережать greed (Pitfall 4: никогда не советовать Elite при критическом HP).
// Каждое правило {label, when(ctx)->bool, score:1, value:"<русский принцип>"}.
// Дормантные per-node route-правила добавлены ПОСЛЕ стратегических и `when`-gated на
// hasNodeData(ctx.mapEntity) → inert этот milestone (сейв без forward-графа).
const MAP_RULES = [
  // --- HP-safety-first ---
  {
    label: "low-hp prefer rest",
    when: (ctx) => ctx.hpRatio !== null && ctx.hpRatio < LOW_HP,
    score: 1,
    get value() { return tr("map.lowHpGoToA"); }
  },
  // --- greed (deck strength) ---
  {
    label: "strong-deck take elites",
    when: (ctx) =>
      deckStrength(ctx.profile) >= 5 &&
      (ctx.hpRatio === null || ctx.hpRatio >= HEALTHY_HP),
    score: 1,
    get value() { return tr("map.strongDeckAndHealthyHp"); }
  },
  // --- act-pressure ---
  {
    label: "deep-act top up before boss",
    when: (ctx) => (Number(ctx.profile.act) || 1) >= 2,
    score: 1,
    get value() { return tr("map.deeperInTheRunTop"); }
  },
  {
    label: "general route principle",
    when: () => true,
    score: 1,
    get value() { return tr("map.balanceGreedAndSafetyTreasure"); }
  },
  // --- ДОРМАНТНЫЕ per-node route-правила (future seam) — `when`-gated на hasNodeData,
  // поэтому inert, пока сейв не несёт forward-граф узлов. НЕ называют узел и НЕ
  // заявляют оптимальный путь даже когда оживут — это останется качественным советом.
  {
    label: "node-route (dormant)",
    when: (ctx) => ctx.hasNodeData,
    score: 1,
    get value() { return tr("map.nodesAheadAreVisibleConsider"); }
  }
];

// adviseMap — стратегический, объяснимый совет на карте. Зеркалит adviseBattle:
// buildRunProfile + HP-ratio + evaluateRules(MAP_RULES) → steps → byte-стабильный
// контракт {recommendation, detail, pick:null}. Confidence-gated на уровне analyzer
// (как battle). hasNodeData === false → строго стратегический режим: НИКОГДА не
// называем позиционный узел и НЕ заявляем «оптимальный путь» (Pitfall 4). pick:null.
function adviseMap(state = {}, mapEntity = null) {
  const profile = buildRunProfile(state);
  const ctx = {
    state,
    profile,
    hpRatio: profile.hpRatio,
    mapEntity,
    hasNodeData: hasNodeData(mapEntity)
  };
  const { breakdown } = evaluateRules(MAP_RULES, ctx);
  const steps = breakdown.map((fired) => fired.value);

  if (!steps.length) {
    steps.push(tr(FALLBACK_STEP));
  }

  return {
    recommendation: steps[0],
    detail:
      steps.slice(1).join(" ") ||
      tr("map.mapNodesArentRecognizedYet"),
    pick: null
  };
}

module.exports = { scoreNode, adviseMap, MAP_RULES, hasNodeData, FALLBACK_STEP };
