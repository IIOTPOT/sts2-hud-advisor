// Совет в магазине по снимку мода (screenType: shop). Чистая функция: предложение
// лавки + состояние забега → 0–3 покупки с объяснением. Никакого OCR и I/O.
//
// Модель (детерминированная и объяснимая):
// 1. Каждому товару — «ценность» в баллах оценщиков (шкала 0–10):
//    - карта: (score из reward-scorer в контексте колоды − порог) × CARD_VALUE_SCALE.
//      Порог — порог пропуска награды для этого акта, но не ниже SHOP_CARD_MIN_BAR:
//      в начале забега награду берут почти любую, а за золото стоит брать только
//      карту лучше средней. Масштаб сжимает контекстные бонусы оценщика карт
//      (score бывает >10), чтобы карта и удаление/реликвия были сравнимы;
//    - реликвия: score из relic-scorer минус RELIC_BAR (реликвия не разбавляет колоду,
//      поэтому бар ниже карточного);
//    - удаление карты: см. REMOVAL_* ниже;
//    - зелье: по силе из статистики Codex (potion-advice.js), только при свободном слоте;
//      при занятых слотах зелье показывается с причиной, но не покупается.
// 2. Чистая выгода = ценность − цена × GOLD_VALUE. Золото само чего-то стоит
//    (следующая лавка, удаление, события), поэтому слабую покупку не советуем, даже
//    если хватает денег: «не трать всё, если ничего сильного».
// 3. Перебор наборов до 3 покупок в пределах золота, максимум суммы чистой выгоды.
//    Товар попадает в совет, только если его чистая выгода ≥ MIN_NET.

const { scoreRewardCard, scoreRewardCards } = require("../reward-scorer");
const { scoreRelic, runConditionTags } = require("../relic-scorer");
const { buildRunProfile, tierFromScore } = require("../reward-scorer");
const { potionStrength, slotInfo } = require("../potion-advice");
const { capitalize, each, tr } = require("../i18n");

const SHOP_CARD_MIN_BAR = 5.2;
const CARD_VALUE_SCALE = 0.7;
// Сколько баллов ценности стоит 1 золотой (100 золота ≈ 1 балл). В третьем акте
// лавок впереди мало, золото дешевле.
const GOLD_VALUE = 0.01;
const GOLD_VALUE_ACT3 = 0.006;
// Минимальная чистая выгода товара, чтобы советовать покупку.
const MIN_NET = 0.3;
const MAX_PURCHASES = 3;
// Из скольких лучших кандидатов перебирать наборы (2^8 = 256 наборов).
const MAX_CANDIDATES = 8;
// Реликвия средней силы (6) даёт ценность 2: при цене ~150 это покупка «по делу»,
// при 250+ — только сильная реликвия.
const RELIC_BAR = 4;
// Удаление карты. Почему это частый сильный выбор: базовые Strike/Defend — самые
// слабые карты колоды, а проклятие — чистый вред. Каждое удаление повышает шанс
// добрать сильные карты (в колоде из 10 карт удаление Strike — это +11% к частоте
// каждой оставшейся карты) и не разбавляет колоду, как покупка. Поэтому сообщество
// считает удаление за 75 золота одной из лучших покупок раннего забега.
// Ценность: проклятие > Strike > Defend; в большой колоде и в третьем акте одно
// удаление значит меньше.
const REMOVAL_CURSE_VALUE = 4.5;
const REMOVAL_STRIKE_VALUE = 2.2;
const REMOVAL_DEFEND_VALUE = 1.8;
const REMOVAL_LATE_PENALTY = 0.5;
const REMOVAL_BIG_DECK = 25;
// Проклятия, которые игра не даёт удалить (по аналогии с первой частью; не проверено
// в STS2 v0.111.1 — если удаление их не предложит, совет просто выберет следующую цель).
const UNREMOVABLE_CARD_IDS = new Set(["CARD.ASCENDERS_BANE", "CARD.CURSE_OF_THE_BELL"]);
// Зелье: полезно, но слабее карты/удаления. Только при свободном слоте.
// Ценность = POTION_VALUE + POTION_STRENGTH_SCALE × (сила − 5), сила 1–9 из Codex.
// Среднее зелье (5) стоит как прежнее плоское правило (0.9).
const POTION_VALUE = 0.9;
const POTION_STRENGTH_SCALE = 0.3;
const POTION_VALUE_MIN = 0.1;
// Длина детали, которая помещается в две строки HUD.
const DETAIL_MAX_CHARS = 120;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function goldValue(profile) {
  return profile.actPhase === "act3" || Number(profile.act) >= 3 ? GOLD_VALUE_ACT3 : GOLD_VALUE;
}

function canAfford(item, gold) {
  if (!Number.isFinite(item.cost)) return false;
  if (item.affordable === false) return false;
  return !Number.isFinite(gold) || item.cost <= gold;
}

// Порог пропуска награды для текущего забега — тот же, что считает reward-scorer.
function cardBar(state) {
  const threshold = Number(scoreRewardCards([], state).skipThreshold);
  return Math.max(Number.isFinite(threshold) ? threshold : SHOP_CARD_MIN_BAR, SHOP_CARD_MIN_BAR);
}

function isCurse(card) {
  return /curse/i.test(String(card?.type || "")) || /curse/i.test(String(card?.rarity || ""));
}

function isBasic(card, baseName) {
  const id = String(card?.id || "");
  return new RegExp(`^CARD\\.${baseName}(_|$)`).test(id) && !card.upgraded;
}

// Лучшая цель удаления из колоды (по объектам карт из мода).
function removalTarget(deckCards, profile) {
  const deckSize = deckCards.length || Number(profile.deckSize) || 0;
  const late = Number(profile.act) >= 3 || deckSize >= REMOVAL_BIG_DECK ? REMOVAL_LATE_PENALTY : 0;
  const curse = deckCards.find((card) => isCurse(card) && !UNREMOVABLE_CARD_IDS.has(card.id));
  if (curse) {
    return { card: curse, value: REMOVAL_CURSE_VALUE, why: tr("shop.aCursePureHarm") };
  }
  const strike = deckCards.find((card) => isBasic(card, "STRIKE"));
  if (strike) {
    return { card: strike, value: REMOVAL_STRIKE_VALUE - late, why: tr("shop.drawStrongCardsMoreOften") };
  }
  const defend = deckCards.find((card) => isBasic(card, "DEFEND"));
  if (defend) {
    return { card: defend, value: REMOVAL_DEFEND_VALUE - late, why: tr("shop.drawStrongCardsMoreOften") };
  }
  return null;
}

function cardCandidates(offer, state, bar) {
  return asArray(offer.cards).map((card) => {
    const scored = scoreRewardCard(card.dbCard || card.name, state);
    const value = (scored.score - bar) * CARD_VALUE_SCALE;
    return {
      kind: "card",
      id: card.id,
      name: card.displayName || card.name,
      pickName: card.name,
      cost: card.cost,
      affordable: card.affordable,
      onSale: card.onSale === true,
      score: scored.score,
      tier: scored.tier,
      value,
      // Связка с колодой (пакет, антисвязка) объясняет покупку лучше общей статистики.
      why: scored.synergy?.reason || scored.reasons[0] || null
    };
  });
}

function relicCandidates(offer, state, runTags) {
  return asArray(offer.relics).map((relic) => {
    const scored = scoreRelic({ id: relic.id, name: relic.name }, state, runTags);
    const reason = String(scored.reasons[0] || "").replace(new RegExp(`^${escapeRegExp(relic.name)}:\\s*`), "");
    return {
      kind: "relic",
      id: relic.id,
      name: relic.name,
      cost: relic.cost,
      affordable: relic.affordable,
      score: scored.score,
      tier: scored.tier,
      value: scored.score - RELIC_BAR,
      why: reason || null
    };
  });
}

function potionCandidates(offer, state) {
  const { slots, held, free } = slotInfo(state);
  return asArray(offer.potions).map((potion) => {
    const rated = potionStrength(potion, state);
    const value = Math.max(POTION_VALUE_MIN, POTION_VALUE + POTION_STRENGTH_SCALE * (rated.strength - 5));
    return {
      kind: "potion",
      id: potion.id,
      name: potion.name,
      cost: potion.cost,
      affordable: potion.affordable,
      score: rated.strength,
      tier: rated.tier,
      value,
      // Занятые слоты: показываем зелье с причиной, но в покупку оно не попадёт.
      blocked: !free,
      why: free ? rated.reason : tr("shop.potionSlotsAreFull", { held, slots: slots ?? held }),
      maxCount: free
    };
  });
}

// Цена удаления из кода игры (MerchantCardRemovalEntry): база 75 (A6+ Inflation — 100),
// каждое сделанное удаление дорожает на 25 (A6+ — 50).
const REMOVAL_BASE = 75;
const REMOVAL_STEP = 25;
const REMOVAL_BASE_INFLATION = 100;
const REMOVAL_STEP_INFLATION = 50;
const ASC_INFLATION = 6;

function removalPrice(ascension, used = 0) {
  const inflation = (Number(ascension) || 0) >= ASC_INFLATION;
  return (inflation ? REMOVAL_BASE_INFLATION : REMOVAL_BASE) + (inflation ? REMOVAL_STEP_INFLATION : REMOVAL_STEP) * used;
}

// Сколько удалений уже сделано — по текущей цене; null, если цена не по формуле (скидка).
function removalsUsedFromCost(cost, ascension) {
  const inflation = (Number(ascension) || 0) >= ASC_INFLATION;
  const base = inflation ? REMOVAL_BASE_INFLATION : REMOVAL_BASE;
  const step = inflation ? REMOVAL_STEP_INFLATION : REMOVAL_STEP;
  const used = (Number(cost) - base) / step;
  return Number.isInteger(used) && used >= 0 ? used : null;
}

function removalCandidate(offer, deckCards, profile, ascension) {
  const removal = offer.cardRemoval;
  if (!removal || removal.available !== true) return [];
  const target = removalTarget(deckCards, profile);
  if (!target) return [];
  const known = Number.isFinite(removal.cost);
  const cost = known ? removal.cost : removalPrice(ascension, 0);
  const used = known ? removalsUsedFromCost(cost, ascension) : 0;
  const priceNote = !known
    ? tr("shop.priceFromGameCodeFrom", { cost })
    : used !== null ? tr("shop.nextRemovalG", { removalPrice: removalPrice(ascension, used + 1) }) : "";
  return [{
    kind: "removal",
    id: target.card.id,
    name: tr("shop.remove", { card: target.card.name }),
    targetName: target.card.name,
    cost,
    affordable: null,
    score: null,
    tier: null,
    value: target.value,
    why: `${target.why}${priceNote}`
  }];
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Лучший набор до MAX_PURCHASES покупок в пределах золота (полный перебор по
// MAX_CANDIDATES лучшим кандидатам; при равенстве — меньше потрачено).
function bestBasket(candidates, gold) {
  const pool = candidates.slice(0, MAX_CANDIDATES);
  let best = { items: [], net: 0, spent: 0 };
  const total = 1 << pool.length;
  for (let mask = 1; mask < total; mask += 1) {
    const items = [];
    let spent = 0;
    let net = 0;
    let potions = 0;
    let ok = true;
    for (let i = 0; i < pool.length && ok; i += 1) {
      if (!(mask & (1 << i))) continue;
      const item = pool[i];
      items.push(item);
      spent += item.cost;
      net += item.net;
      if (item.kind === "potion") {
        potions += 1;
        if (potions > item.maxCount) ok = false;
      }
      if (items.length > MAX_PURCHASES) ok = false;
    }
    if (!ok) continue;
    if (Number.isFinite(gold) && spent > gold) continue;
    if (net > best.net + 1e-9 || (Math.abs(net - best.net) < 1e-9 && items.length && spent < best.spent)) {
      best = { items, net, spent };
    }
  }
  return best;
}

function costLabel(item) {
  return `${item.cost}g`;
}

function itemLine(item) {
  const head = `${item.name} ${costLabel(item)}`;
  return item.why ? `${head}: ${item.why}` : head;
}

// adviseShop(offer, state) → { recommendation, detail, pick, ranked, purchases, ... }
// offer — нормализованный блок shop из mod-bridge; state — состояние забега (deck,
// deckCards из мода, gold, potions, potionSlots, character, act).
function adviseShop(offer = {}, state = {}) {
  const profile = buildRunProfile(state);
  const runTags = runConditionTags(profile);
  const gold = Number.isFinite(Number(state.gold)) && state.gold !== null ? Number(state.gold) : null;
  const perGold = goldValue(profile);
  const deckCards = asArray(state.deckCards);
  const bar = cardBar(state);

  const all = [
    ...cardCandidates(offer, state, bar),
    ...relicCandidates(offer, state, runTags),
    ...removalCandidate(offer, deckCards, profile, state.ascension),
    ...potionCandidates(offer, state)
  ].map((item) => ({
    ...item,
    value: round1(item.value),
    net: Number.isFinite(item.cost) && !item.blocked ? round1(item.value - item.cost * perGold) : -Infinity
  }));

  const affordable = all
    .filter((item) => canAfford(item, gold) && item.net >= MIN_NET)
    .sort((a, b) => b.net - a.net);
  const basket = bestBasket(affordable, gold);
  const purchases = basket.items.slice().sort((a, b) => b.net - a.net);

  // Для HUD: покупки, затем лучшие из остального (в т.ч. недоступные по золоту).
  const rest = all
    .filter((item) => !purchases.includes(item))
    .sort((a, b) => b.net - a.net);
  const ranked = [...purchases, ...rest].map((item) => ({
    kind: item.kind,
    id: item.id,
    name: item.name,
    cost: item.cost,
    score: item.score,
    tier: item.tier || tierFromScore(item.value + 4),
    value: item.value,
    net: item.net,
    buy: purchases.includes(item),
    affordable: canAfford(item, gold),
    reasons: item.why ? [item.why] : []
  }));

  if (!purchases.length) {
    const bestOverall = rest[0] || null;
    const unaffordableStrong = rest.find((item) => !item.blocked && !canAfford(item, gold) && item.value - item.cost * perGold >= MIN_NET);
    let detail;
    if (!all.length) {
      detail = tr("shop.shopItemsCouldntBeRead");
    } else if (unaffordableStrong) {
      detail = tr("shop.isWorthItButYou", { unaffordableStrong: unaffordableStrong.name, costLabel: costLabel(unaffordableStrong) });
    } else if (bestOverall?.blocked) {
      detail = tr("shop.noRoomToBuy", { bestOverall: bestOverall.name, why: bestOverall.why });
    } else {
      detail = bestOverall
        ? tr("shop.bestHereIsButIt", { bestOverall: bestOverall.name, costLabel: costLabel(bestOverall) })
        : tr("shop.noStrongPurchases");
    }
    return {
      recommendation: tr("shop.buyNothingSaveYourGold"),
      detail,
      pick: null,
      ranked,
      purchases: [],
      spent: 0,
      goldLeft: gold,
      skipReasons: [tr("shop.nothingHereIsWorthIts")],
      confidence: all.length ? 70 : 20
    };
  }

  const names = purchases.map((item) => item.name);
  const goldLeft = Number.isFinite(gold) ? gold - basket.spent : null;
  const leftNote = Number.isFinite(goldLeft) ? tr("shop.gLeft", { goldLeft }) : "";
  // HUD показывает две строки детали: если причины не влезают, оставляем причину
  // только у первой покупки.
  let detail = `${purchases.map(itemLine).join("; ")}.${leftNote}`;
  detail = each((full, short) => (full.length > DETAIL_MAX_CHARS ? short : full), detail,
    `${[itemLine(purchases[0]), ...purchases.slice(1).map((item) => `${item.name} ${costLabel(item)}`)].join("; ")}.${leftNote}`);
  detail = capitalize(detail);
  const firstCard = purchases.find((item) => item.kind === "card");
  return {
    recommendation: tr("shop.buy", { names: names.join(", ") }),
    detail,
    // pick — только карта (Ctrl+Option+S записывает её как взятую в run-state).
    pick: firstCard ? firstCard.pickName : null,
    ranked,
    purchases: purchases.map((item) => ({ kind: item.kind, id: item.id, name: item.name, cost: item.cost })),
    spent: basket.spent,
    goldLeft,
    skipReasons: [],
    confidence: 78
  };
}

module.exports = {
  adviseShop,
  removalTarget,
  removalPrice,
  removalsUsedFromCost,
  GOLD_VALUE,
  MIN_NET,
  RELIC_BAR
};
