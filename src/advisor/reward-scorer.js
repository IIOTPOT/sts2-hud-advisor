const { findCardByName, normalizeCardName } = require("./card-db");
const { getRelicTags } = require("./relic-db");
const { hasSignal } = require("./text-signals");
const { formatCommunityReason, getCardCommunityStats } = require("./codex-metrics");
const { contextParts, formatContextReasons, getCardContext } = require("./codex-context");
const { enchantmentReason } = require("./enchantments");
const { buildDeckProfile, classifyCard } = require("./deck-profile");
const { evaluateDeckNeeds } = require("./deck-needs");
const { evaluateSynergy, formatSynergyDetail, formatSynergyReason, isPartnerReason } = require("./synergy");
const { dataText, each, getLanguage, tr } = require("./i18n");

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasTag(card, tag) {
  return asArray(card.tags).includes(tag) || asArray(card.mechanicTags).includes(tag);
}

function deckCards(state = {}) {
  return asArray(state.deck)
    .map((name) => findCardByName(name) || { name, tags: [] });
}

function countDeck(state, predicate) {
  return deckCards(state).filter(predicate).length;
}

function hasDeckCard(state, cardName) {
  const target = normalizeCardName(cardName);
  return asArray(state.deck).some((name) => normalizeCardName(name) === target);
}

function isEarlyRun(state = {}) {
  const deckSize = asArray(state.deck).length;
  const act = Number(state.act);
  if (Number.isFinite(act) && act > 1) return deckSize > 0 && deckSize <= 14;
  return !state.floor || state.floor <= 15 || deckSize <= 14;
}

// Closed archetype vocabulary driven off MERGED card tags (roles+archetypes
// flattened by card-db.mergeCard) — NEVER card.class (540/577 "Unknown") nor
// the mostly-empty mechanicTags. Shared by buildRunProfile's census and the
// scoreRewardCard archetypeSynergy contributor.
const ARCHETYPE_VOCAB = [
  "orb", "discard", "vulnerable", "strength", "exhaust",
  "summon", "stars", "poison", "forge", "shiv", "debris"
];

// Minimum count of an archetype in the deck before we treat it as a committed
// plan worth rewarding (FND-04 magic-number discipline). 2 = at least a
// deliberate two-card package (e.g. Venerate + Falling Star = a Stars plan),
// not an incidental single off-archetype card. This mirrors the legacy
// hard-coded Stars/Exhaust synergies that triggered on a single named anchor
// card, generalized so any archetype that reaches a real package is rewarded.
const ARCHETYPE_COMMITMENT_FLOOR = 2;

// Base archetype-synergy bonus per matched dominant archetype (FND-04). Kept
// conservative (Open Q2): scaled by commitmentFactor it tops out around
// ~1.1, in line with the legacy hard-coded Stars/Exhaust bonuses it replaces,
// so it never alone flips a clearly-bad card above a good one.
const ARCHETYPE_SYN_BASE = 0.5;

// Commitment factor over the deck's count of an archetype. Grows with deeper
// commitment but saturates so a heavily-stacked archetype can't snowball the
// bonus unboundedly. count is already >= ARCHETYPE_COMMITMENT_FLOOR here.
function commitmentFactor(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // With ARCHETYPE_COMMITMENT_FLOOR=2: cf(2)=1.0, cf(3)=1.5, cf(4)=2.0, saturating at 2.2 (cap).
  return Math.min(2.2, n / ARCHETYPE_COMMITMENT_FLOOR);
}

// Deck-dilution penalty tunables (REW-03, FND-04 magic-number discipline).
// Past LEAN_TARGET cards a deck is "thick": every extra weak card lowers your
// odds of drawing the cards that actually win fights. A lean Slay-the-Spire
// deck is roughly 12-15 cards once the run is going, so 14 is the point past
// which adding low-value filler starts hurting consistency.
const LEAN_TARGET = 14;
// Below this baseScore a card is "weak filler" — not worth thickening a deck
// that is already past LEAN_TARGET. Cards at/above this carry their own weight.
const DILUTION_FLOOR = 4;
// Penalty per card the deck is over LEAN_TARGET. Kept small so the additive
// penalty stays conservative (Open Q2): it never alone flips a clear
// archetypeSynergy match below an off-archetype card.
const DILUTION_RATE = 0.15;
// Clamp on the total dilution penalty (mirrors the duplicatePenalty clamp
// idiom) so a hugely-bloated deck can't drive the penalty unboundedly negative.
const MAX_DILUTION = 2.0;

// Act/floor-scaled dilution multipliers (REW-03 deepening, FND-04 discipline).
// The SAME weak filler hurts differently depending on how far along the run is:
// early filler is cheap insurance (a thin Act-1 deck can absorb a body), late
// filler erodes a finished deck (every dead card lowers the odds of drawing the
// pieces that actually win Act-3 fights).
const DILUTION_ACT_FACTOR_EARLY = 0.5; // act1_early — light penalty, filler is acceptable insurance.
const DILUTION_ACT_FACTOR_BASE = 1.0;  // act1_late / act2 / unknown — neutral baseline.
const DILUTION_ACT_FACTOR_LATE = 1.5;  // act3 — late filler dilutes a strong deck the most.

// dilutionActFactor — per-actPhase multiplier for the dilution penalty.
// NaN-safe: any unrecognized / missing actPhase falls back to the neutral
// baseline (never throws, never returns NaN).
function dilutionActFactor(actPhase) {
  if (actPhase === "act1_early") return DILUTION_ACT_FACTOR_EARLY;
  if (actPhase === "act3") return DILUTION_ACT_FACTOR_LATE;
  // act1_late / act2 / undefined / anything else → neutral baseline.
  return DILUTION_ACT_FACTOR_BASE;
}

// Deck-strength skip tunables (REW-02 deepening, FND-04 magic-number discipline).
// SCALING_MATURE_FLOOR — at/above this many scaling/strength cards the deck is a
// committed scaling plan worth protecting from filler dilution. 3 = a real
// scaling package, not an incidental single piece.
const SCALING_MATURE_FLOOR = 3;
// MATURE_SKIP_RAISE — how much to lift the skip bar when the deck is already a
// finished plan. Kept small so it never alone outranks a real synergy pick;
// the synergy-protection guard further ensures a synergy best is never raised.
const MATURE_SKIP_RAISE = 0.6;

// --- Пропуск на данных сообщества (Spire Codex) ---------------------------------
// Оценка пропуска: на экране награды берут не больше одной карты, поэтому
// 1 − Σ (доля взятия показанной карты) ≈ доля игроков, пропускающих такой набор.
// Контекст забега (синергии, архетип, разбавление, акт, размер колоды) уже
// собран в score − base каждой карты. Он сдвигает логит «взять хоть что-то» на
// средний контекстный сдвиг карт, взвешенный их долей взятия, той же шкалой, на
// которой codex-metrics строит базу из доли взятия: 1.6 балла = 1 единица логита
// (PICK_SLOPE в codex-metrics.js; держать равными). Один сдвиг на весь набор, а
// не на каждую карту: поштучный перевод в шансы выпуклый и даже при нулевом
// среднем сдвиге раздувает сумму долей взятия (пропуск занижался бы).
const SCORE_PER_LOGIT = 1.6;
// Порог пропуска по оценке с учётом контекста. Акт 2+: пропускаем, когда так
// поступило бы большинство (≥50%). Акт 1: колода ещё не собрана, карты берут
// почти всегда, а доля взятия Codex усреднена по всем этажам и для акта 1
// занижена — пропускаем только явный мусор (три четверти игроков прошли бы мимо).
const SKIP_BAR_ACT1 = 0.75;
const SKIP_BAR_LATE = 0.5;
// В причине HUD «берут редко», если каждую карту берут реже этого.
const RARELY_TAKEN_PICK_RATE = 20;
// Граница эквивалентного порога score (за пределами любых реальных score).
const SKIP_THRESHOLD_LIMIT = 20;
// Доля «взять хоть что-то» ограничена (0.5%..99.5%), чтобы логит был конечным.
const SKIP_TAKE_CAP = 0.995;
// Контекст заметно ухудшил набор (пропуск вырос на 5 п.п.+) — сказать об этом.
const CONTEXT_NOTE_MIN = 0.05;

// Поправка за карту со стоимостью в HP при низком HP (см. scoreRewardCard).
const HP_COST_LOW_RATIO = 0.35;
const HP_COST_LOW_ADJUST = -0.2; // −0.10 логита × 1.6 балла/логит

function isHpCostCard(card = {}) {
  return hasTag(card, "hp-cost") || hasSignal(card, "hpCost");
}

// «Чего не хватает колоде» (deck-needs.js): подтверждённые данными правила гайдов.
// DECK_NEEDS_SCORE — поправка к баллу включена (иначе только причина в HUD);
// переопределение через STS2_DECK_NEEDS_SCORE=0/1 нужно проверке на отложенных.
// Проверка на 3000 отложенных A10-забегах (39 279 экранов, 2026-12-20): top-1
// 52.5→53.2% (акт 1 +0.1, акт 2 +1.1, акт 3 +2.4 п.п.) — включено.
const DECK_NEEDS_SCORE = true;
const DECK_NEEDS_CAP = 0.8; // логиты

function deckNeedsScoring() {
  const env = process.env.STS2_DECK_NEEDS_SCORE;
  if (env === "1") return true;
  if (env === "0") return false;
  return DECK_NEEDS_SCORE;
}

// Связки/пакеты (synergy.js): подтверждённые на винрейте эффекты (смешение
// пакетов, собранность) в балл — только если это подтвердила проверка выбора на
// отложенных забегах (npm run eval:codex-context -- --compare synergy).
// Объяснение в причинах показывается в любом случае.
const SYNERGY_SCORE = false;
const SYNERGY_CAP = 0.8; // логиты выбора
// Логит победы → логит выбора (переводной множитель; подбор на половине отложенных).
const SYNERGY_PICK_SCALE = 1;
// Логитов выбора за часть пакета колоды (минус — за начатый чужой пакет).
// Подбор на половине 0 отложенных (0.1/0.2/0.3/0.4 → +0.3/+0.4/+0.3/0.0 п.п.),
// проверка на половине 1: top-1 53.4→53.7% (акт 1 +0.4, акт 2 +0.3, акт 3 +0.3).
const SYNERGY_PIECE_BONUS = 0.2;

function synergyScoring() {
  const env = process.env.STS2_SYNERGY_SCORE;
  if (env === "1") return true;
  if (env === "0") return false;
  return SYNERGY_SCORE;
}

function synergyPieceBonus() {
  const raw = process.env.STS2_SYNERGY_PIECE_BONUS;
  const env = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(env) ? env : SYNERGY_PIECE_BONUS;
}

function synergyScale() {
  const env = Number(process.env.STS2_SYNERGY_SCALE);
  return Number.isFinite(env) && env > 0 ? env : SYNERGY_PICK_SCALE;
}

const deckProfileCache = new WeakMap();
function deckProfileFor(state = {}) {
  const deck = Array.isArray(state.deck) ? state.deck : [];
  if (!deckProfileCache.has(deck)) deckProfileCache.set(deck, buildDeckProfile(deck));
  return deckProfileCache.get(deck);
}

function logitOf(p) {
  const clamped = Math.min(0.995, Math.max(0.005, p));
  return Math.log(clamped / (1 - clamped));
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function uniqueByName(ranked) {
  const seen = new Set();
  return ranked.filter((entry) => {
    const key = normalizeCardName(entry.card.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isFormedDeck(profile = {}) {
  return Number(profile.act) >= 2
    && (Number(profile.deckSize) > LEAN_TARGET || asArray(profile.dominantArchetypes).length > 0);
}

// communitySkipModel — оценка пропуска по данным, если у всех показанных карт
// есть статистика сообщества; иначе null (→ прежний порог по score).
function communitySkipModel(ranked, profile) {
  if (!ranked.length) return null;
  const options = uniqueByName(ranked);
  const known = options.every((entry) => entry.community
    && Number.isFinite(Number(entry.community.pickRate))
    && entry.community.pickRate !== null
    && Number.isFinite(Number(entry.community.base)));
  if (!known) return null;

  // Есть контекстные таблицы у всех карт — доля взятия берётся по клетке
  // «акт × размер колоды» персонажа (Σ таких долей = доля пропуска похожих
  // экранов в этой клетке), поэтому порог единый для всех актов, а из сдвига
  // убирается часть контекстной поправки, отвечающая за акт (она уже в доле).
  const contextual = options.every((entry) => entry.context && Number.isFinite(Number(entry.context.cellRate)));
  const bar = contextual || Number(profile.act) >= 2 ? SKIP_BAR_LATE : SKIP_BAR_ACT1;
  const rate = contextual
    ? (e) => Number(e.context.cellRate)
    : (e) => Number(e.community.pickRate) / 100;
  const delta = contextual
    ? (e) => Number(e.score) - Number(e.community.base) - Number(e.context.actScore || 0)
    : (e) => Number(e.score) - Number(e.community.base);
  const communityTake = Math.min(SKIP_TAKE_CAP, Math.max(1 - SKIP_TAKE_CAP,
    options.reduce((sum, e) => sum + rate(e), 0)));
  const communitySkip = 1 - communityTake;
  // Сдвиг шансов взять хоть что-то: средний контекстный сдвиг карт, взвешенный
  // их долей взятия (карту, которую почти не берут, контекст почти не двигает).
  const best = options[0];
  const weightOthers = options
    .filter((e) => e !== best)
    .reduce((sum, e) => sum + rate(e) * delta(e), 0);
  const shift = (weightOthers + rate(best) * delta(best)) / (communityTake * SCORE_PER_LOGIT);
  const contextSkip = 1 - sigmoid(logitOf(communityTake) + shift);

  // Эквивалентный порог score для лучшей карты: при каком score пропуск опустился
  // бы ровно до порога (остальные карты неизменны). Пропуск ⟺ best.score <
  // threshold, поэтому HUD-число «порог пропуска» остаётся честным. Округление
  // вверх до 0.1: score кратен 0.1.
  const neededShift = logitOf(1 - bar) - logitOf(communityTake);
  const raw = Number(best.community.base)
    + (neededShift * communityTake * SCORE_PER_LOGIT - weightOthers) / Math.max(rate(best), 1e-3);
  const threshold = Math.ceil(Math.round(raw * 1000) / 100) / 10;
  const round3 = (v) => Math.round(v * 1000) / 1000;
  return {
    source: contextual ? "context" : "community",
    bar,
    communitySkip: round3(communitySkip),
    contextSkip: round3(contextSkip),
    threshold: Math.min(SKIP_THRESHOLD_LIMIT, Math.max(-SKIP_THRESHOLD_LIMIT, threshold)),
    pickRates: options.map((e) => (contextual
      ? Math.round(rate(e) * 1000) / 10
      : Number(e.community.pickRate)))
  };
}

const OPTION_COUNT_WORDS = { get 2() { return tr("reward.both"); }, get 3() { return tr("reward.allThree"); }, get 4() { return tr("reward.allFour"); } };

// Короткая причина пропуска для HUD: «все три берут редко (5–12%), колода уже собрана».
function communitySkipReason(model, profile, ranked) {
  const rates = model.pickRates.map((r) => Math.round(r));
  const min = Math.min(...rates);
  const max = Math.max(...rates);
  const range = min === max ? `${min}%` : `${min}–${max}%`;
  const n = rates.length;
  let lead;
  if (n === 1) lead = tr("reward.theCardIsRarelyPicked", { range });
  else if (max < RARELY_TAKEN_PICK_RATE) lead = tr("reward.rarelyPicked", { OPTIONCOUNTWORDS: OPTION_COUNT_WORDS[n] || tr("reward.all", { n }), range });
  else lead = tr("reward.suchAnOfferIsSkipped", { communitySkip: Math.round(model.communitySkip * 100), range });
  const tail = [];
  if (ranked.length && ranked.every((r) => Number(r.breakdown?.dilutionPenalty) < 0)) {
    tail.push(tr("reward.allOfThemDiluteThe"));
  } else if (isFormedDeck(profile)) {
    tail.push(tr("reward.theDeckIsAlreadyFormed"));
  } else if (model.contextSkip - model.communitySkip >= CONTEXT_NOTE_MIN) {
    tail.push(tr("reward.evenWeakerInThisDeck"));
  }
  return [lead, ...tail].join(", ");
}

// isArchetypePiece — true when the candidate carries any tag the deck is
// already committed to (profile.dominantArchetypes). An engine piece for a
// committed plan (e.g. a cheap Shiv in a shiv deck) is NEVER dilution: it
// improves consistency rather than thickening the deck with dead cards. This
// is the Pitfall 3 double-count guard for the dilution penalty.
function isArchetypePiece(card, profile = {}) {
  const dominant = asArray(profile.dominantArchetypes);
  if (!dominant.length) return false;
  return dominant.some((tag) => hasTag(card, tag));
}

function buildRunProfile(state = {}) {
  const deck = deckCards(state);
  const deckSize = asArray(state.deck).length;
  const act = Number(state.act);
  const floor = Number(state.floor);
  const actNumber = Number.isFinite(act) && act > 0
    ? act
    : Number.isFinite(floor)
      ? Math.max(1, Math.ceil(floor / 16))
      : 1;
  const actPhase = actNumber <= 1
    ? (floor && floor > 10 ? "act1_late" : "act1_early")
    : actNumber === 2
      ? "act2"
      : "act3";

  // Relic-tag aggregation lifted from the scoreRewardCard relic loop so the
  // profile carries the player's aggregated relic vocabulary (REW-01). Deduped.
  const relicTagSet = new Set();
  for (const relicName of asArray(state.relics)) {
    const tags = getRelicTags(relicName);
    if (tags) tags.forEach((t) => relicTagSet.add(t));
    if (/potion/i.test(relicName)) relicTagSet.add("potion-synergy");
  }
  const relicTags = [...relicTagSet];

  // Archetype census over the closed vocabulary, driven by merged tags via
  // hasTag (REW-01/REW-04). Only archetypes actually present land in the map.
  const archetypeCounts = {};
  for (const tag of ARCHETYPE_VOCAB) {
    const count = deck.filter((card) => hasTag(card, tag)).length;
    if (count > 0) archetypeCounts[tag] = count;
  }
  const dominantArchetypes = ARCHETYPE_VOCAB.filter(
    (tag) => (archetypeCounts[tag] || 0) >= ARCHETYPE_COMMITMENT_FLOOR
  );

  const profile = {
    act: actNumber,
    actPhase,
    deckSize,
    hpRatio: hpRatio(state),
    starterCount: deck.filter((card) => hasTag(card, "basic")).length,
    attackCount: deck.filter((card) => card.type === "Attack" && !hasTag(card, "basic")).length,
    cheapAttackCount: deck.filter((card) => card.type === "Attack" && Number(card.cost ?? 1) <= 1 && !hasTag(card, "basic")).length,
    blockCount: deck.filter((card) => hasTag(card, "block") && !hasTag(card, "basic")).length,
    drawCount: deck.filter((card) => hasTag(card, "draw")).length,
    energyCount: deck.filter((card) => hasTag(card, "energy")).length,
    scalingCount: deck.filter((card) => hasTag(card, "scaling") || hasTag(card, "strength")).length,
    hasStars: deck.some((card) => hasTag(card, "stars")),
    hasExhaust: deck.some((card) => hasTag(card, "exhaust")),
    hasDebris: deck.some((card) => hasTag(card, "debris")),
    hasForge: deck.some((card) => hasTag(card, "forge")),
    // REW-01: character/relic/archetype awareness — appended AFTER existing
    // golden-master-sensitive fields (do not reorder the keys above).
    relicTags,
    archetypeCounts,
    dominantArchetypes
  };
  // character/characterId are attached ONLY when the reconciled state carries
  // them (game-save.parseGameSaveState supplies a string). Omitting the key
  // when unknown keeps the seam's presence an honest "character is known"
  // signal (string-when-present) rather than a null that misreports the type.
  if (state.character) profile.character = state.character;
  if (state.characterId) profile.characterId = state.characterId;
  return profile;
}

function hpRatio(state = {}) {
  const hp = Number(state.hp);
  const maxHp = Number(state.maxHp);
  if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return null;
  return hp / maxHp;
}

function tierFromScore(score) {
  if (score >= 9) return "S";
  if (score >= 7.2) return "A";
  if (score >= 5.8) return "B";
  if (score >= 4.2) return "C";
  return "D";
}

function tierForCard(card, score) {
  if (card.priorSource === "auto") return tierFromScore(score);
  return card.tier || tierFromScore(score);
}

const REASON_TRANSLATIONS = new Map([
  ["early deck still needs reliable damage", "reward.theEarlyDeckStillNeeds"],
  ["debuffs help starter attacks convert into damage", "reward.debuffsHelpYourStarterAttacks"],
  ["starter-heavy deck can use efficient block", "reward.aStarterDeckCanUse"],
  ["draw helps move through starter cards", "reward.drawCyclesYouThroughStarter"],
  ["adds more Vulnerable access alongside Bash", "reward.addsMoreVulnerableAlongsideBash"],
  // Canonical lowercase archetypeSynergy keys — one per ARCHETYPE_VOCAB entry
  // (REW-04/REW-05). EN archetype label preserved; RU explains the synergy.
  ["fits existing orb package", "reward.fitsYourOrbPackage"],
  ["fits existing discard package", "reward.fitsYourDiscardPackage"],
  ["fits existing vulnerable package", "reward.fitsYourVulnerablePackage"],
  ["fits existing strength package", "reward.fitsYourStrengthPackage"],
  ["fits existing exhaust package", "reward.fitsYourExhaustPackage"],
  ["fits existing summon package", "reward.fitsYourSummonPackage"],
  ["fits existing stars package", "reward.fitsYourStarsPackage"],
  ["fits existing poison package", "reward.fitsYourPoisonPackage"],
  ["fits existing forge package", "reward.fitsYourForgePackage"],
  ["fits existing shiv package", "reward.fitsYourShivPackage"],
  ["fits existing debris package", "reward.fitsYourDebrisPackage"],
  // Legacy mixed-case keys retained (harmless — no longer emitted by the loop).
  ["fits existing Stars package", "reward.fitsYourStarsPackage2"],
  ["fits existing Exhaust support", "reward.fitsYourExhaustSynergy"],
  ["extra energy improves expensive turns", "reward.extraEnergyPowersExpensiveTurns"],
  ["slow setup is less urgent than early output", "reward.slowSetupMattersLessThan"],
  ["current HP is too low for HP-cost cards", "reward.hpIsTooLowFor"],
  ["healing is less urgent at current HP", "reward.healingIsntAPriorityAt"],
  ["duplicate value decays without a density payoff", "reward.aDuplicateIsWeakerWithout"],
  ["weak card bloats an already large deck", "reward.aWeakCardBloatsAn"],
  // Act-3 late-game dilution reason (REW-03 deepening) — distinct from the
  // early/normal reason above; surfaces only when the act factor is at its peak.
  ["late-game filler especially dilutes a strong deck", "reward.inTheLateGameA"],
  // Pre-existing reasons that silently dropped to "" (REW-05 fix): translateReason
  // returned empty for these EN strings, so relic/potion synergy never surfaced.
  ["relic synergy", "reward.synergyWithARelic"],
  ["potion synergy", "reward.synergyWithAPotion"],
  ["deck can convert Strength with cheap attacks", "reward.theDeckTurnsStrengthInto"],
  ["self-copy damage can bloat the deck", "reward.selfCopyingCanBloatThe"],
  ["Act 2 wants scaling or energy for longer fights", "reward.act2WantsScalingOr"],
  ["Act 2 rewards AoE and multi-enemy coverage", "reward.act2RewardsAoeAgainst"],
  ["frontloaded damage is already covered", "reward.frontLoadedDamageIsAlready"],
  ["Act 3 rewards consistency and deck-plan cards", "reward.act3RewardsConsistencyAnd"],
  ["low-impact late reward is below skip threshold", "reward.aWeakLateRewardIs"],
  ["fits existing Debris package", "reward.fitsYourDebrisPackage2"],
  ["fits existing Forge package", "reward.fitsYourForgePackage2"],
  ["block is valuable while defense density is low", "reward.blockIsValuableWhileThe"],
  ["current HP makes HP-cost cards risky", "reward.currentHpMakesCardsThat"]
]);

// Русский текст причины (в режиме двух языков он есть в каждой переведённой строке).
const CYRILLIC = /[\u0400-\u04FF]/;

function translateReason(reason) {
  const key = REASON_TRANSLATIONS.get(reason);
  if (key) return tr(key);
  const text = String(reason || "");
  if (getLanguage() === "en" || CYRILLIC.test(text)) return text;
  if (/[A-Za-z]{4,}/.test(text)) return "";
  return text;
}

function formatRussianDetail(best) {
  if (!best) return tr("reward.rewardCardsWerentRecognizedReliably");

  const reasons = (best.reasons || [])
    .slice(0, 3)
    .map(translateReason)
    .filter(Boolean);
  const detail = reasons.length
    ? reasons.join("; ")
    : tr("reward.bestWeightedOptionForThe");
  const suffix = each((s) => (/[.!?。]$/.test(s) ? "" : "."), detail);
  return tr("reward.tier", { card: best.card.name, tier: best.tier, detail, suffix });
}

function scoreRewardCard(cardInput, state = {}) {
  const card = typeof cardInput === "string"
    ? findCardByName(cardInput) || { name: cardInput, baseScore: 5, tags: [], mechanicTags: [] }
    : cardInput;
  // Предложена уже улучшенная карта: имя с «+» или флаг upgraded у объекта.
  const upgradedOffer = typeof cardInput === "string"
    ? /\+\s*$/.test(cardInput)
    : Boolean(cardInput?.upgraded || Number(cardInput?.upgrades) > 0);
  // Базовая сила: статистика сообщества Spire Codex для текущего персонажа
  // (data/codex-metrics.json, с усадкой при малой выборке). Нет снимка или карты
  // в нём — откат на прежние приоры (auto/curated baseScore).
  const priorBase = Number(card.baseScore ?? 5);
  const community = getCardCommunityStats(card, state.character || state.characterId);
  const baseStrength = community ? community.base : priorBase;
  let score = baseStrength;
  const reasons = [];
  const communityReason = formatCommunityReason(community);
  if (communityReason) reasons.push(communityReason);
  // Контекст забега по выгрузке Codex (data/codex-context.json): что берут
  // сильные игроки этого персонажа в этом акте, при таком размере колоды и с
  // такими картами/реликвиями. Есть данные — они заменяют ручные правила роли,
  // синергий, акта, дубликатов и разбавления (не складываем дважды); нет —
  // ручные правила остаются откатом. Риск по HP данные не видят: он остаётся.
  const context = getCardContext(card, state);
  for (const reason of formatContextReasons(context)) reasons.push(reason);
  const deckProfile = deckProfileFor(state);
  const deckNeeds = evaluateDeckNeeds(
    { ...classifyCard(card), upgraded: upgradedOffer },
    deckProfile,
    Math.min(3, Math.max(1, Number(state.act) || 1)),
    { cellBased: Boolean(context), character: state.character || state.characterId }
  );
  const deckNeedReason = deckNeeds.find((need) => need.reason);
  if (deckNeedReason) reasons.push(deckNeedReason.reason);
  // Зачарование предложенной карты (Nimble от Fresnel Lens и т.п.) — только в
  // объяснение: балл не меняет (см. enchantments.js).
  const enchantNote = typeof cardInput === "object" ? enchantmentReason(cardInput, state) : null;
  if (enchantNote) reasons.push(enchantNote);
  // Связки и пакеты колоды: одна строка причины (антисвязка / пакет / половина связки).
  // Простую «связку с X» не дублируем, если причина контекста уже называет X.
  const synergy = evaluateSynergy(card, state);
  let synergyReason = formatSynergyReason(synergy);
  if (synergyReason && isPartnerReason(synergy)) {
    const partners = synergy.packages.flatMap((pkg) => pkg.have);
    if (reasons.some((r) => partners.some((name) => r.includes(name)))) synergyReason = null;
  }
  if (synergyReason) reasons.push(synergyReason);
  const breakdown = {
    basePrior: score,
    roleNeed: 0,
    deckSynergy: 0,
    actPressure: 0,
    hpRiskAdjustment: 0,
    relicSynergy: 0,
    archetypeSynergy: 0,
    duplicatePenalty: 0,
    dilutionPenalty: 0,
    skipOpportunityCost: 0
  };
  if (context) breakdown.contextData = context.scoreAdjust;
  if (deckNeeds.length && deckNeedsScoring()) {
    const total = deckNeeds.reduce((sum, need) => sum + need.delta, 0);
    breakdown.deckNeeds = Math.round(Math.min(DECK_NEEDS_CAP, Math.max(-DECK_NEEDS_CAP, total)) * SCORE_PER_LOGIT * 10) / 10;
  }
  // Связки в балле: (а) подтверждённые на винрейте эффекты — только при
  // STS2_SYNERGY_SCORE=1 (на выборе прироста нет); (б) «собранность»: за каждую
  // часть своего пакета в колоде (до 3) — бонус, за каждый начатый чужой пакет
  // (до 2) — такой же минус (SYNERGY_PIECE_BONUS, проверено на отложенных).
  let synergyLogit = 0;
  if (synergy && synergy.winDelta && synergyScoring()) synergyLogit += synergy.winDelta * synergyScale();
  const pieceBonus = synergyPieceBonus();
  if (synergy && synergy.pickSignal && pieceBonus) synergyLogit += pieceBonus * synergy.pickSignal;
  if (synergyLogit) {
    breakdown.synergy = Math.round(Math.min(SYNERGY_CAP, Math.max(-SYNERGY_CAP, synergyLogit)) * SCORE_PER_LOGIT * 10) / 10;
  }

  const profile = buildRunProfile(state);
  const earlyRun = isEarlyRun(state);
  const damageNeed = earlyRun && profile.attackCount < 3;
  const ratio = profile.hpRatio;
  const isDamage = card.type === "Attack" || hasTag(card, "damage");
  const isScaling = hasTag(card, "scaling") || hasTag(card, "strength") || hasTag(card, "dexterity");

  if (!context) {
    if (damageNeed && isDamage) {
      breakdown.roleNeed += 2.5;
      reasons.push("early deck still needs reliable damage");
    }
    if (damageNeed && (hasTag(card, "vulnerable") || hasTag(card, "weak"))) {
      breakdown.roleNeed += 0.8;
      reasons.push("debuffs help starter attacks convert into damage");
    }
    if (earlyRun && hasTag(card, "block") && profile.starterCount >= 7) {
      breakdown.roleNeed += 0.4;
      reasons.push("starter-heavy deck can use efficient block");
    }
    if (earlyRun && hasTag(card, "draw") && profile.starterCount >= 6) {
      breakdown.roleNeed += 0.6;
      reasons.push("draw helps move through starter cards");
    }
    if (earlyRun && hasTag(card, "energy")) {
      breakdown.roleNeed += 0.6;
      reasons.push("extra energy improves expensive turns");
    }

    if (hasDeckCard(state, "Bash") && hasTag(card, "vulnerable")) {
      breakdown.deckSynergy += 0.7;
      reasons.push("adds more Vulnerable access alongside Bash");
    }
    // Data-driven archetypeSynergy (REW-04): a candidate that carries an
    // archetype tag the deck is already committed to (dominantArchetypes) earns
    // an ADDITIVE bonus scaled by commitment depth. This generalizes the four
    // former hard-coded special-cases (Stars/Exhaust/Debris/Forge) into one
    // census over ARCHETYPE_VOCAB. Emits exactly ONE canonical lowercase reason
    // per matched archetype ("fits existing <a> package"); off-archetype cards
    // receive 0 and no negative effect (never a gate). Golden-master is
    // re-baselined in Wave 3, so the lowercase string change is intentional.
    for (const a of ARCHETYPE_VOCAB) {
      if (hasTag(card, a) && profile.dominantArchetypes.includes(a)) {
        breakdown.archetypeSynergy += ARCHETYPE_SYN_BASE * commitmentFactor(profile.archetypeCounts[a]);
        reasons.push(`fits existing ${a} package`);
      }
    }
    if (profile.cheapAttackCount >= 2 && hasTag(card, "strength")) {
      breakdown.deckSynergy += 1.0;
      reasons.push("deck can convert Strength with cheap attacks");
    }

    if (profile.actPhase === "act1_early" && (hasTag(card, "power") || hasTag(card, "scaling")) && !hasTag(card, "damage") && !hasTag(card, "strength")) {
      breakdown.actPressure -= 0.6;
      reasons.push("slow setup is less urgent than early output");
    }
    if (profile.actPhase === "act1_early" && (hasTag(card, "self-copy") || hasTag(card, "deck-bloat"))) {
      breakdown.actPressure -= 1.1;
      reasons.push("self-copy damage can bloat the deck");
    }
    if (profile.actPhase === "act2") {
      if (isScaling || hasTag(card, "energy")) {
        breakdown.actPressure += 1.2;
        reasons.push("Act 2 wants scaling or energy for longer fights");
      }
      if (hasTag(card, "aoe")) {
        breakdown.actPressure += 0.8;
        reasons.push("Act 2 rewards AoE and multi-enemy coverage");
      }
      if (isDamage && profile.attackCount >= 5 && !hasTag(card, "aoe") && !hasTag(card, "vulnerable")) {
        breakdown.actPressure -= 0.7;
        reasons.push("frontloaded damage is already covered");
      }
      if (hasTag(card, "block") && profile.blockCount < 3) {
        breakdown.roleNeed += 0.7;
        reasons.push("block is valuable while defense density is low");
      }
    }
    if (profile.actPhase === "act3") {
      if (hasTag(card, "draw") || hasTag(card, "energy") || hasTag(card, "deck-control") || isScaling) {
        breakdown.actPressure += 0.7;
        reasons.push("Act 3 rewards consistency and deck-plan cards");
      }
      if (!hasTag(card, "draw") && !hasTag(card, "energy") && !hasTag(card, "deck-control") && !isScaling && !hasTag(card, "aoe") && score < 5.2) {
        breakdown.skipOpportunityCost -= 0.8;
        reasons.push("low-impact late reward is below skip threshold");
      }
    }
  }

  // Риск по HP: выбор карты постоянный, а текущее HP временное (после босса
  // акта Ancient лечит, в бою карту с самоуроном можно не играть). Выгрузка Codex
  // (scripts/analyze-hp-risk.js, a10, 2026-12-20): при HP<35% карты со стоимостью
  // в HP берут лишь чуть реже ожидаемого — Δ логита −0.10 (n=25 032), при 35–55%
  // −0.04, выше — 0; лечение при HP>65% берут как обычно (+0.01). Поэтому вместо
  // прежних −4/−1.2 — малая поправка из данных и только при HP<35%.
  if (ratio !== null && ratio < HP_COST_LOW_RATIO && isHpCostCard(card)) {
    breakdown.hpRiskAdjustment += HP_COST_LOW_ADJUST;
  }

  if (!context && state.relics?.length) {
    const playerRelicTags = new Set();
    for (const relicName of asArray(state.relics)) {
      const tags = getRelicTags(relicName);
      if (tags) tags.forEach((t) => playerRelicTags.add(t));
      if (/potion/i.test(relicName)) playerRelicTags.add("potion-synergy");
    }
    for (const tag of playerRelicTags) {
      if (hasTag(card, tag)) {
        breakdown.relicSynergy += 1.0;
        if (!reasons.includes("relic synergy")) reasons.push("relic synergy");
      }
    }
    if (playerRelicTags.has("potion-synergy") && /potion/i.test(card.name || "")) {
      breakdown.relicSynergy += 0.8;
      if (!reasons.includes("potion synergy")) reasons.push("potion synergy");
    }
  }

  const duplicateCount = asArray(state.deck)
    .filter((name) => normalizeCardName(name) === normalizeCardName(card.name))
    .length;
  const stackableDuplicate = ["stars", "exhaust", "strength", "discard", "debris", "poison", "shiv"].some((tag) => hasTag(card, tag));
  if (!context && duplicateCount > 0 && !stackableDuplicate) {
    const duplicateRate = hasTag(card, "power") || hasTag(card, "deck-bloat") ? 1.1 : 0.7;
    breakdown.duplicatePenalty -= Math.min(2.4, duplicateCount * duplicateRate);
    reasons.push("duplicate value decays without a density payoff");
  }

  // Deck-dilution penalty (REW-03): once the deck is past LEAN_TARGET, a weak
  // filler card (baseScore below DILUTION_FLOOR) lowers draw consistency. This
  // is conceptually distinct from duplicatePenalty (copies of one card) — it
  // penalizes thickening a too-large deck with any low-value card. Guarded so
  // an archetype engine piece is NEVER counted as bloat (Pitfall 3) and so the
  // penalty stays additive/conservative (never a hard gate). NaN-safe: missing
  // deckSize/baseScore fall back to sane defaults (Number(... ?? default)).
  const dilutionDeckSize = Number(profile.deckSize);
  const dilutionBase = baseStrength;
  if (
    !context &&
    Number.isFinite(dilutionDeckSize) &&
    dilutionDeckSize > LEAN_TARGET &&
    Number.isFinite(dilutionBase) &&
    dilutionBase < DILUTION_FLOOR &&
    !isArchetypePiece(card, profile)
  ) {
    const over = dilutionDeckSize - LEAN_TARGET;
    // Act/floor-scaled (REW-03 deepening): apply the factor to BOTH the magnitude
    // and the clamp so a large late deck's filler penalty can exceed the act1
    // MAX_DILUTION cap (late filler hurts most).
    const factor = dilutionActFactor(profile.actPhase);
    breakdown.dilutionPenalty -= Math.min(MAX_DILUTION * factor, over * DILUTION_RATE * factor);
    // act3 → distinct late-game reason; every earlier phase → existing reason.
    reasons.push(profile.actPhase === "act3"
      ? "late-game filler especially dilutes a strong deck"
      : "weak card bloats an already large deck");
  }

  for (const key of Object.keys(breakdown)) {
    if (key !== "basePrior") score += breakdown[key];
  }

  // REW-05 (CR-01 fix): when no computed signal fired, the card's own description is
  // the only explanation it carries. A Cyrillic note already surfaces via
  // translateReason's passthrough (push as-is — zero drift); an English note would
  // silently drop to "" (the CR-01 bug), so prefix it with a Russian lead-in to pass
  // the Cyrillic gate and stay explainable (English card terms staying English is
  // consistent with the rest of the HUD).
  if (!reasons.length && card.notes) {
    const note = String(card.notes);
    reasons.push(CYRILLIC.test(note) ? dataText(note) : tr("reward.byDescription", { note }));
  }

  // Из чего сложились поправки данных (для «решающей причины»): части контекста
  // и сработавшие правила «чего не хватает колоде» со своим вкладом в баллах.
  const adjustmentParts = {};
  if (context) adjustmentParts.contextData = contextParts(context);
  if (breakdown.deckNeeds !== undefined) {
    const total = deckNeeds.reduce((sum, need) => sum + need.delta, 0);
    const capScale = total !== 0 ? Math.min(DECK_NEEDS_CAP, Math.max(-DECK_NEEDS_CAP, total)) / total : 1;
    adjustmentParts.deckNeeds = deckNeeds
      .filter((need) => need.reason)
      .map((need) => ({
        part: need.rule,
        score: Math.round(need.delta * capScale * SCORE_PER_LOGIT * 10) / 10,
        text: each((s) => s.replace(/\s*\([+\u2212-]\d+(\.\d+)?\)/, ""), need.reason),
        reason: need.reason
      }));
  }

  if (breakdown.synergy) {
    const text = synergyReason || synergyLabel(synergy, breakdown.synergy);
    if (text) adjustmentParts.synergy = [{ part: "synergy", score: breakdown.synergy, text, reason: synergyReason || undefined }];
  }

  const roundedScore = Math.round(score * 10) / 10;
  // В HUD уходят только русские причины; исходные коды остаются в reasonCodes
  // (офлайн-тренер сопоставляет их со своими формулировками).
  const reasonCodes = reasons.slice();
  const russianReasons = reasons.map(translateReason).filter(Boolean);
  const entry = {
    card,
    score: roundedScore,
    // Ручной тир curated-карты относится к прежнему приору; при базе из Codex
    // тир считается по итоговому score.
    tier: community ? tierFromScore(roundedScore) : tierForCard(card, roundedScore),
    breakdown,
    reasons: russianReasons,
    reasonCodes,
    ...(deckNeeds.length ? { deckNeeds: deckNeeds.map(({ rule, band, delta }) => ({ rule, band, delta })) } : {}),
    community: community
      ? {
          slice: community.slice,
          pickRate: community.pickRate,
          lift: community.lift,
          liftN: community.liftN,
          offered: community.offered,
          base: community.base,
          priorBase
        }
      : null,
    ...(context ? { context: {
          tier: context.tier,
          cellRate: context.cellRate,
          overallRate: context.overallRate,
          actDelta: context.actDelta,
          pairDelta: context.pairDelta,
          scoreAdjust: context.scoreAdjust,
          actScore: context.actScore,
          plus: context.strongestPlus ? context.strongestPlus.feature : null,
          minus: context.strongestMinus ? context.strongestMinus.feature : null
        } } : {})
  };
  // Скрытые поля: в payload и golden-фикстуры не попадают.
  Object.defineProperty(entry, "adjustmentParts", { value: adjustmentParts, enumerable: false });
  Object.defineProperty(entry, "synergy", {
    value: synergy ? { reason: synergyReason, detail: formatSynergyDetail(synergy), winDelta: synergy.winDelta } : null,
    enumerable: false
  });
  return entry;
}

// Подпись поправки связок, когда отдельной строки причины нет.
function synergyLabel(synergy, value) {
  if (!synergy) return null;
  if (value > 0) {
    const pkg = synergy.packages.slice().sort((a, b) => b.countBefore - a.countBefore)[0];
    return pkg && pkg.countBefore ? tr("reward.fitsThePackageYouHave", { pkg: pkg.name, have: pkg.have.slice(0, 2).join(", ") }) : null;
  }
  return synergy.foreign?.length ? tr("reward.theDeckIsAlreadyBuilding", { foreign: synergy.foreign[0] }) : null;
}

const ADJUSTMENT_LABELS = {
  roleNeed: (v) => (v > 0 ? tr("reward.theDeckNeedsItNow") : tr("reward.theDeckDoesntNeedIt")),
  deckSynergy: (v) => (v > 0 ? tr("reward.synergyWithYourDeck") : tr("reward.poorFitForTheDeck")),
  actPressure: (v) => (v > 0 ? tr("reward.valuableInThisAct") : tr("reward.wrongTimeForItIn")),
  relicSynergy: () => tr("reward.synergyWithARelic"),
  archetypeSynergy: () => tr("reward.fitsTheDecksArchetype"),
  duplicatePenalty: () => tr("reward.youAlreadyHaveThisCard"),
  dilutionPenalty: () => tr("reward.bloatsAnAlreadyLargeDeck"),
  skipOpportunityCost: () => tr("reward.weakLateReward"),
  contextData: (v) => (v > 0 ? tr("reward.pickedMoreOftenInSimilar") : tr("reward.pickedLessOftenInSimilar")),
  deckNeeds: (v) => (v > 0 ? tr("reward.coversWhatTheDeckLacks") : tr("reward.theDeckHasEnoughOf")),
  synergy: (v) => (v > 0 ? tr("reward.buildsUpTheDecksPackage") : tr("reward.mixesDeckPackages"))
};

function formatAdjustment(value) {
  const rounded = Math.round(Math.abs(value) * 10) / 10;
  return `${value < 0 ? "−" : "+"}${String(rounded)}`;
}

// adjustmentLabel — подпись поправки: { text, consumed, ownNumbers }.
// Для поправок из данных (контекст, «чего не хватает») — только составляющие
// того же знака, что итог, с их вкладом; consumed — строки причин, которые эта
// подпись заменяет (чтобы не дублировать их ниже).
function adjustmentLabel(entry, key, value, state) {
  if (key === "hpRiskAdjustment") {
    const hp = Number(state.hp);
    const maxHp = Number(state.maxHp);
    return { text: Number.isFinite(hp) && maxHp > 0 ? tr("reward.hpTheCardCostsHp", { hp, maxHp }) : tr("reward.theCardCostsHp"), consumed: [] };
  }
  // Сначала составляющие того же знака, что итог (по модулю), затем
  // встречные — чтобы числа в подписи складывались в итог.
  const all = (entry.adjustmentParts?.[key] || []).filter((part) => Math.abs(part.score) >= 0.1);
  const same = all.filter((part) => part.score * value > 0).sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  if (same.length) {
    const against = all.filter((part) => part.score * value < 0).sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    const use = [...same, ...against];
    const consumed = use.flatMap((part) => [part.text, part.reason].filter(Boolean));
    if (use.length === 1) return { text: use[0].text, consumed };
    return { text: use.map((part) => `${part.text} (${formatAdjustment(part.score)})`).join("; "), consumed, ownNumbers: true };
  }
  const label = ADJUSTMENT_LABELS[key];
  return { text: label ? label(value) : key, consumed: [] };
}

// extremeAdjustment — поправка с наибольшим модулем нужного знака (кроме базы).
function extremeAdjustment(entry, sign) {
  let best = null;
  for (const [key, value] of Object.entries(entry.breakdown || {})) {
    if (key === "basePrior" || !Number.isFinite(value) || value * sign <= 0.05) continue;
    if (!best || Math.abs(value) > Math.abs(best.value)) best = { key, value };
  }
  return best;
}

// Решающая причина: если карта с лучшей базой не первая, у неё первой причиной
// идёт поправка, которая её опустила («−4: HP 19/72, карта стоит HP»), а у
// первой карты — почему она выше.
function addDecisiveReasons(ranked, state) {
  if (ranked.length < 2) return;
  const best = ranked[0];
  const topBase = ranked.reduce((acc, e) => (e.breakdown.basePrior > acc.breakdown.basePrior ? e : acc), ranked[0]);
  if (topBase === best || topBase.breakdown.basePrior <= best.breakdown.basePrior) return;
  const drop = extremeAdjustment(topBase, -1);
  const dropLabel = drop ? adjustmentLabel(topBase, drop.key, drop.value, state) : null;
  if (drop) {
    // Конкретная причина из таблиц уже могла быть в списке — переносим её вперёд.
    topBase.reasons = topBase.reasons.filter((r) => !dropLabel.consumed.includes(r) && r !== dropLabel.text);
    topBase.reasons.unshift(`${formatAdjustment(drop.value)}: ${dropLabel.text}`);
  }
  const lift = extremeAdjustment(best, 1);
  let why;
  if (lift) {
    const liftLabel = adjustmentLabel(best, lift.key, lift.value, state);
    best.reasons = best.reasons.filter((r) => !liftLabel.consumed.includes(r));
    why = liftLabel.ownNumbers ? liftLabel.text : `${liftLabel.text} (${formatAdjustment(lift.value)})`;
  } else {
    why = drop
      ? tr("reward.theOtherGets", { formatAdjustment: formatAdjustment(drop.value), text: dropLabel.text })
      : tr("reward.finalScoreVs", { score: best.score, score2: topBase.score });
  }
  best.reasons.unshift(tr("reward.above", { card: topBase.card.name, why }));
}

function scoreRewardCards(cardNames = [], state = {}) {
  const ranked = asArray(cardNames)
    .map((name) => scoreRewardCard(name, state))
    .sort((a, b) => b.score - a.score);
  addDecisiveReasons(ranked, state);

  const best = ranked[0] || null;
  const second = ranked[1] || null;
  const profile = buildRunProfile(state);

  // Основной путь: оценка пропуска по данным сообщества с учётом контекста.
  const skipModel = communitySkipModel(ranked, profile);
  if (skipModel) {
    const shouldSkip = best.score < skipModel.threshold;
    const skipReasons = shouldSkip ? [communitySkipReason(skipModel, profile, ranked)] : [];
    return {
      recommendation: shouldSkip ? tr("reward.skipTheReward") : tr("reward.take", { card: best.card.name }),
      detail: formatRussianDetail(best),
      pick: shouldSkip ? null : best.card.name,
      alternative: second ? `${second.card.name} (${second.score}, ${second.tier})` : null,
      ranked,
      skipReasons,
      skipThreshold: skipModel.threshold,
      skipModel,
      deckProfile: deckProfileFor(state),
      confidence: ranked.length >= 3 ? 78 : ranked.length ? 55 : 20
    };
  }

  // Откат (нет снимка Codex или карты в нём): прежний порог по score.
  const skipThreshold = isEarlyRun(state)
    ? 4.2
    : profile.actPhase === "act3"
      ? 5.8
      : 5.2;

  // Deck-strength-aware skip (REW-02 deepening): a strong, mature deck is more
  // willing to skip marginal filler to avoid dilution. deckStrength is a named
  // signal from buildRunProfile fields (NaN-safe Number()): a big deck with a
  // committed archetype, OR a real scaling package.
  const deckStrength =
    (Number(profile.deckSize) > LEAN_TARGET && asArray(profile.dominantArchetypes).length > 0) ||
    Number(profile.scalingCount) >= SCALING_MATURE_FLOOR;

  // Synergy protection: the raise applies ONLY to a non-synergy best — a clear
  // archetypeSynergy pick is never skipped by the deck-strength raise. When the
  // best carries positive archetypeSynergy, fall back to the un-raised bar.
  const bestIsSynergy = !!(best && Number(best.breakdown?.archetypeSynergy) > 0);
  const effectiveSkipThreshold = deckStrength && !bestIsSynergy
    ? skipThreshold + MATURE_SKIP_RAISE
    : skipThreshold;

  const shouldSkip = !best || best.score < effectiveSkipThreshold;
  const pick = shouldSkip ? null : best.card.name;

  // Explainable Skip (REW-02/REW-05): when skipping, derive a RU skipReasons
  // array from the actual signals available so the player understands WHY no
  // reward is worth taking. Skip stays top-level — we do NOT inject a synthetic
  // Skip object into `ranked` (Open Q1: keeps the ranked card-object shape and
  // fixture surface clean). Push Russian strings directly: translateReason is
  // only for the EN take-reason pipeline; skipReasons are already RU.
  const skipReasons = [];
  if (shouldSkip) {
    if (best) {
      // The best option still falls under the act-relative skip threshold.
      skipReasons.push(tr("reward.theBestOptionIsBelow"));
    } else {
      // Nothing scored at all (e.g. no recognized cards / empty offer).
      skipReasons.push(tr("reward.theRewardsWerentRecognizedReliably"));
    }
    // The deck is already a committed, consistent plan — extra filler hurts.
    if (asArray(profile.dominantArchetypes).length) {
      skipReasons.push(tr("reward.theDeckIsAlreadyConsistent"));
    }
    // The deck-strength raise specifically caused/contributed to this skip: the
    // best cleared the base bar but fell under the raised mature-deck bar.
    if (
      best &&
      deckStrength &&
      !bestIsSynergy &&
      best.score >= skipThreshold &&
      best.score < effectiveSkipThreshold
    ) {
      skipReasons.push(tr("reward.theDeckIsAlreadyFormed2"));
    }
    // Every offered card carries a net dilution penalty → all options bloat.
    if (ranked.length && ranked.every((r) => Number(r.breakdown?.dilutionPenalty) < 0)) {
      skipReasons.push(tr("reward.everyOptionDilutesAnAlready"));
    }
    // Guarantee a non-empty, non-redundant explanation in every Skip path.
    if (!skipReasons.length) {
      skipReasons.push(tr("reward.noRewardImprovesTheCurrent"));
    }
  }

  return {
    recommendation: shouldSkip ? tr("reward.skipTheReward") : tr("reward.take", { card: best.card.name }),
    detail: formatRussianDetail(best),
    pick,
    alternative: second ? `${second.card.name} (${second.score}, ${second.tier})` : null,
    ranked,
    skipReasons,
    skipThreshold: Math.round(effectiveSkipThreshold * 10) / 10,
    skipModel: { source: "score-threshold", threshold: Math.round(effectiveSkipThreshold * 10) / 10 },
    deckProfile: deckProfileFor(state),
    confidence: ranked.length >= 3 ? 78 : ranked.length ? 55 : 20
  };
}

module.exports = {
  buildRunProfile,
  scoreRewardCard,
  scoreRewardCards,
  tierFromScore
};
