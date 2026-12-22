"use strict";

// Экран «выбери карту из колоды» (мод 0.3.8, screenType "deck_select"): зачарование,
// улучшение, удаление, трансформация — в событиях, у костра (Smith) и в магазине.
//
// Зачарование: выигрыш = сколько энергии-эквивалента зачарование добавит карте за бой.
// Розыгрыши за бой = сколько раз карта придёт в руку: бой ~FIGHT_TURNS ходов по HAND карт
// из колоды размера N → FIGHT_TURNS·HAND/N раз; Innate — 1 + (FIGHT_TURNS−1)·HAND/N; карта
// с Exhaust — не больше одного розыгрыша. Ценность розыгрыша — из чисел карты (мод отдаёт
// базовые vars): урон/6, блок/5 (Strike и Defend ≈ 1 энергия), минус стоимость.
// Эффекты зачарований — по коду игры (sts2.dll, Models/Enchantments):
//   SoulsPower — снимает Exhaust; Sharp/Nimble — +N урона/блока; Vigorous — +N урона в первый
//   розыгрыш за бой; Swift — добор N в первый розыгрыш; Momentum — урон растёт на N за розыгрыш;
//   Instinct — урон атаки ×2; Corrupted — урон ×1.5, но 2 HP за розыгрыш; Spiral — Strike/Defend
//   разыгрывается дважды; Glam — раз за бой разыгрывается дважды; Sown — первый розыгрыш даёт
//   N энергии; Slither — при доборе случайная стоимость 0–3; Steady — Retain; PerfectFit — при
//   перемешивании ложится наверх добора; RoyallyApproved — Innate + Retain; Imbued — сама
//   разыгрывается в начале боя; Inky — накладывает Слабость.
// The Hunt (Cards/TheHunt.cs): КАЖДОЕ добивание ею даёт ещё одну награду картой, лимита нет.

const { decimal, tr } = require("../i18n");

const FIGHT_TURNS = 6;
const HAND = 5;
const DAMAGE_PER_ENERGY = 6;
const BLOCK_PER_ENERGY = 5;
// Временное −Сила всем врагам на ход (Piercing Wail): удары за ход по всем врагам.
const ENEMY_HITS_PER_TURN = 1.5;
const DRAW_VALUE = 0.5;
const WEAK_VALUE = 0.4;
const VULN_VALUE = 0.5;
const POISON_VALUE = 0.25;
const HUNT_KILL_BONUS = 0.8;
const UNKNOWN_EFFECT = 1;
const X_COST = 1.5;
const HP_VALUE = 0.15;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function round(value, digits = 1) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function key(id, prefix) {
  return String(id || "").toUpperCase().replace(new RegExp(`^${prefix}\\.`), "");
}

function keywords(card) {
  return new Set(asArray(card.keywords).map((k) => String(k).toLowerCase()));
}

function varOf(card, ...names) {
  const vars = card.vars || {};
  for (const name of names) {
    const raw = vars[name];
    const value = typeof raw === "object" && raw ? Number(raw.value ?? raw.base) : Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function costOf(card) {
  if (card.costsX) return X_COST;
  const cost = Number(card.cost);
  return Number.isFinite(cost) && cost >= 0 ? cost : 1;
}

// Ценность одного розыгрыша в энергии (до вычета стоимости) и короткое «что даёт».
function cardEffect(card) {
  const k = key(card.id, "CARD");
  const parts = [];
  let value = 0;
  const damage = varOf(card, "Damage", "CalculatedDamage");
  const block = varOf(card, "Block", "CalculatedBlock");
  const strengthLoss = varOf(card, "StrengthLoss");
  const draw = varOf(card, "Cards");
  const weak = varOf(card, "WeakPower", "Weak");
  const vuln = varOf(card, "VulnerablePower", "Vulnerable");
  const poison = varOf(card, "PoisonPower", "Poison");
  const energy = varOf(card, "Energy");
  if (damage) { value += damage / DAMAGE_PER_ENERGY; parts.push(tr("deckSelect.damage", { damage })); }
  if (block) { value += block / BLOCK_PER_ENERGY; parts.push(tr("deckSelect.block", { block })); }
  if (strengthLoss) { value += (strengthLoss * ENEMY_HITS_PER_TURN) / BLOCK_PER_ENERGY; parts.push(tr("deckSelect.strengthToAllEnemiesThis", { strengthLoss })); }
  if (draw && /draw|card/i.test(String(card.description || "draw"))) { value += draw * DRAW_VALUE; parts.push(tr("deckSelect.draw", { draw })); }
  if (weak) { value += weak * WEAK_VALUE; parts.push(tr("deckSelect.weak", { weak })); }
  if (vuln) { value += vuln * VULN_VALUE; parts.push(tr("deckSelect.vulnerable", { vuln })); }
  if (poison) { value += poison * POISON_VALUE * 3; parts.push(tr("deckSelect.poison", { poison })); }
  if (energy) { value += energy; parts.push(tr("deckSelect.energy", { energy })); }
  if (k === "THE_HUNT") { value += HUNT_KILL_BONUS; parts.push(tr("deckSelect.onKillAnotherCardReward")); }
  const known = parts.length > 0;
  return { value: known ? value : UNKNOWN_EFFECT, known, what: parts.join(", "), damage, block };
}

function deckSize(state, offer) {
  const n = asArray(state.deckCards).length || asArray(state.deck).length || asArray(offer.cards).length;
  return Math.max(HAND + 1, n);
}

// Сколько раз карта придёт в руку за бой.
function drawsPerFight(card, size, innate = keywords(card).has("innate")) {
  const perTurn = HAND / size;
  return innate ? 1 + (FIGHT_TURNS - 1) * perTurn : FIGHT_TURNS * perTurn;
}

function times(n) {
  const r = round(n, 1);
  return decimal(r);
}

// «~1 раз», «~0,3 раза», «~2 раза», «~5 раз».
function timesWord(n) {
  const r = round(n, 1);
  if (!Number.isInteger(r)) return tr("deckSelect.times", { times: times(r) });
  return tr("deckSelect.timesWhole", { r });
}

// Оценки зачарований: (card, ctx) → { gain, reason } | null (не подходит/нет модели).
const ENCHANTS = {
  SOULS_POWER(card, ctx) {
    if (!ctx.kw.has("exhaust")) return null;
    const extra = Math.max(0, ctx.draws - Math.min(1, ctx.draws));
    const net = Math.max(0.1, ctx.effect.value - ctx.cost);
    const free = ctx.cost === 0 ? tr("deckSelect.for0Energy") : tr("deckSelect.forEnergy", { cost: ctx.cost });
    const innate = ctx.kw.has("innate") ? tr("deckSelect.andWithInnate") : "";
    const what = ctx.effect.known ? tr("deckSelect.eachTime", { what: ctx.effect.what }) : "";
    return {
      gain: extra * net,
      reason: extra >= 0.3
        ? tr("deckSelect.withoutExhaustItReturnsTo", { free, innate, timesWord: timesWord(extra), what })
        : tr("deckSelect.inACardDeckIt", { size: ctx.size, timesWord: timesWord(extra) })
    };
  },
  SHARP(card, ctx) {
    if (!ctx.effect.damage) return null;
    return { gain: (ctx.amount / DAMAGE_PER_ENERGY) * ctx.plays, reason: tr("deckSelect.damagePerPlayPlaysPer", { amount: ctx.amount, times: times(ctx.plays) }) };
  },
  NIMBLE(card, ctx) {
    if (!ctx.effect.block) return null;
    return { gain: (ctx.amount / BLOCK_PER_ENERGY) * ctx.plays, reason: tr("deckSelect.blockPerPlayPlaysPer", { amount: ctx.amount, times: times(ctx.plays) }) };
  },
  VIGOROUS(card, ctx) {
    return { gain: (ctx.amount / DAMAGE_PER_ENERGY) * Math.min(1, ctx.plays), reason: tr("deckSelect.damageOnTheFirstPlay", { amount: ctx.amount }) };
  },
  SWIFT(card, ctx) {
    return { gain: ctx.amount * DRAW_VALUE * Math.min(1, ctx.plays), reason: tr("deckSelect.drawOnTheFirstPlay", { amount: ctx.amount }) };
  },
  MOMENTUM(card, ctx) {
    const p = ctx.plays;
    return { gain: (ctx.amount * (p * (p - 1)) / 2) / DAMAGE_PER_ENERGY, reason: tr("deckSelect.damageGrowsByPerPlay", { amount: ctx.amount, times: times(p) }) };
  },
  INSTINCT(card, ctx) {
    if (!ctx.effect.damage) return null;
    return { gain: (ctx.effect.damage / DAMAGE_PER_ENERGY) * ctx.plays, reason: tr("deckSelect.damage2", { damage: ctx.effect.damage, damage2: ctx.effect.damage * 2 }) };
  },
  CORRUPTED(card, ctx) {
    if (!ctx.effect.damage) return null;
    return {
      gain: (0.5 * ctx.effect.damage / DAMAGE_PER_ENERGY - 2 * HP_VALUE) * ctx.plays,
      reason: tr("deckSelect.damage15But2", { damage: ctx.effect.damage, damage2: Math.floor(ctx.effect.damage * 1.5) })
    };
  },
  SPIRAL(card, ctx) {
    return { gain: ctx.effect.value * ctx.plays, reason: tr("deckSelect.playsTwiceAnotherPerPlay", { what: ctx.effect.what || tr("deckSelect.effect") }) };
  },
  GLAM(card, ctx) {
    return { gain: ctx.effect.value * Math.min(1, ctx.plays), reason: tr("deckSelect.oncePerFightPlaysTwice", { what: ctx.effect.what || tr("deckSelect.effect") }) };
  },
  SOWN(card, ctx) {
    return { gain: ctx.amount * Math.min(1, ctx.draws), reason: tr("deckSelect.firstPlayEachFightGives", { amount: ctx.amount, extra: ctx.kw.has("innate") ? tr("deckSelect.innateOnTurnOne") : "" }) };
  },
  SLITHER(card, ctx) {
    return { gain: (ctx.cost - X_COST) * ctx.plays, reason: tr("deckSelect.costBecomesRandom03", { cost: ctx.cost }) };
  },
  STEADY(card, ctx) {
    return { gain: 0.3 * Math.max(0, ctx.effect.value) * Math.min(1, ctx.draws) + (ctx.kw.has("ethereal") ? 0.5 : 0), reason: tr("deckSelect.retainHoldItForThe") };
  },
  ROYALLY_APPROVED(card, ctx) {
    const innateDraws = drawsPerFight(card, ctx.size, true);
    const net = Math.max(0.1, ctx.effect.value - ctx.cost);
    const extra = ctx.kw.has("innate") ? 0 : Math.min(ctx.kw.has("exhaust") ? 1 : Infinity, innateDraws) - ctx.plays;
    return { gain: extra * net + 0.2, reason: tr("deckSelect.innateRetainInHandFrom") };
  },
  PERFECT_FIT(card, ctx) {
    const top = drawsPerFight(card, ctx.size, true);
    const net = Math.max(0.1, ctx.effect.value - ctx.cost);
    const capped = ctx.kw.has("exhaust") ? Math.min(1, top) : top;
    return { gain: Math.max(0, capped - ctx.plays) * net, reason: tr("deckSelect.goesOnTopOfThe") };
  },
  IMBUED(card, ctx) {
    return { gain: ctx.cost + 0.3, reason: tr("deckSelect.playsItselfAtTheStart", { cost: ctx.cost }) };
  },
  INKY(card, ctx) {
    return { gain: WEAK_VALUE * ctx.plays, reason: tr("deckSelect.everyPlayAppliesWeak") };
  }
};

function tierOf(gain) {
  if (gain >= 1.5) return "A";
  if (gain >= 0.8) return "B";
  if (gain >= 0.3) return "C";
  return "D";
}

function adviseEnchant(offer, state) {
  const ench = key(offer.enchantment, "ENCHANTMENT");
  const model = ENCHANTS[ench];
  const enchName = offer.enchantmentName || ench;
  const size = deckSize(state, offer);
  const amount = Number(offer.enchantmentAmount) > 0 ? Number(offer.enchantmentAmount) : 1;
  const ranked = asArray(offer.cards).map((card) => {
    const kw = keywords(card);
    const cost = costOf(card);
    const draws = drawsPerFight(card, size);
    const ctx = { kw, cost, draws, plays: kw.has("exhaust") ? Math.min(1, draws) : draws, effect: cardEffect(card), size, amount };
    const est = model ? model(card, ctx) : null;
    const gain = est ? round(est.gain, 2) : null;
    return {
      card: { id: card.id, name: card.displayName || card.name },
      name: card.displayName || card.name,
      score: gain,
      tier: gain === null ? "?" : tierOf(gain),
      reasons: est ? [est.reason] : [model ? tr("deckSelect.thisEnchantmentDoesNothingHere") : tr("deckSelect.noModelFor", { enchName })]
    };
  });
  ranked.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
  const best = ranked[0] && ranked[0].score !== null ? ranked[0] : null;
  if (!best) {
    return {
      recommendation: tr("deckSelect.enchantmentYourCall", { enchName }),
      detail: model ? tr("deckSelect.noCardGetsAReal") : tr("deckSelect.noRatingForYet", { enchName }),
      pick: null,
      ranked,
      skipReasons: [],
      confidence: 40
    };
  }
  return {
    recommendation: tr("deckSelect.enchant", { best: best.name }),
    detail: `${best.name}: ${best.reasons[0]}.`,
    pick: best.name,
    ranked,
    skipReasons: [],
    confidence: ranked.length >= 2 && ranked[1].score !== null && best.score - ranked[1].score < 0.15 ? 60 : 80
  };
}

function adviseUpgrade(offer, state) {
  const { upgradeCandidates } = require("./rest");
  const cards = asArray(offer.cards);
  const top = upgradeCandidates(cards, null, state.character || state.characterId);
  const ranked = top.slice(0, 5).map((c) => ({
    card: { id: c.id, name: c.name },
    name: c.name,
    score: c.elo ?? null,
    tier: c.tier || "?",
    reasons: asArray(c.reasons)
  }));
  const best = ranked[0];
  if (!best) return null;
  return {
    recommendation: tr("deckSelect.upgrade", { best: best.name }),
    detail: `${best.name}: ${best.reasons[0]}.`,
    pick: best.name,
    ranked,
    skipReasons: [],
    confidence: 75
  };
}

// Удаление/трансформация: проклятие → Strike → Defend (как в магазине), иначе карта с
// наименьшей оценкой награды (для трансформации — то же: слабейшая карта меняется на случайную).
function adviseRemove(offer, state, verb) {
  const { removalTarget } = require("./shop");
  const { buildRunProfile, scoreRewardCard } = require("../reward-scorer");
  const cards = asArray(offer.cards);
  if (!cards.length) return null;
  const profile = buildRunProfile(state);
  const target = removalTarget(cards, profile);
  const scored = cards.map((card) => {
    let score = null;
    try { score = scoreRewardCard(card.name, state)?.score ?? null; } catch { score = null; }
    return { card, score };
  }).sort((a, b) => (a.score ?? Infinity) - (b.score ?? Infinity));
  const pick = target ? target.card : scored[0].card;
  const why = target ? target.why : scored[0].score !== null ? tr("deckSelect.weakestCardInTheDeck", { score: round(scored[0].score) }) : tr("deckSelect.weakestCardInTheDeck2");
  const name = pick.displayName || pick.name;
  const ranked = [pick, ...scored.map((s) => s.card).filter((c) => c !== pick)].slice(0, 5).map((card, i) => ({
    card: { id: card.id, name: card.displayName || card.name },
    name: card.displayName || card.name,
    score: scored.find((s) => s.card === card)?.score ?? null,
    tier: i === 0 ? "A" : "C",
    reasons: i === 0 ? [why] : []
  }));
  return {
    recommendation: `${verb} ${name}`,
    detail: `${name}: ${why}.`,
    pick: name,
    ranked,
    skipReasons: [],
    confidence: target ? 80 : 60
  };
}

function purposeOf(offer) {
  const p = String(offer.purpose || "").toUpperCase();
  if (offer.kind === "enchant" || p === "TO_ENCHANT") return "enchant";
  if (offer.kind === "upgrade" || p === "TO_UPGRADE") return "upgrade";
  if (offer.kind === "transform" || p === "TO_TRANSFORM") return "transform";
  if (p === "TO_REMOVE") return "remove";
  return "other";
}

// adviseDeckSelect(offer, state) → совет или null (цель выбора неизвестна).
function adviseDeckSelect(offer = {}, state = {}) {
  const purpose = purposeOf(offer);
  let advice = null;
  if (purpose === "enchant") advice = adviseEnchant(offer, state);
  else if (purpose === "upgrade") advice = adviseUpgrade(offer, state);
  else if (purpose === "remove") advice = adviseRemove(offer, state, tr("deckSelect.remove"));
  else if (purpose === "transform") advice = adviseRemove(offer, state, tr("deckSelect.transform"));
  return advice ? { ...advice, purpose } : null;
}

module.exports = { adviseDeckSelect, adviseEnchant, cardEffect, drawsPerFight, purposeOf, ENCHANTS, FIGHT_TURNS, HAND };
