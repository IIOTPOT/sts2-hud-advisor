// Reward advice (RFAC-02 / D-02). Moved verbatim from analyzer.js.
//
// adviseCardReward is a thin wrapper over reward-scorer.scoreRewardCards — D-07:
// reward-scorer.js is NOT touched and NOT migrated to evaluateRules this phase.
// scoreRewardCards already returns the ranked + breakdown contract (RFAC-02), so no
// change is needed here. scoreCard + its private countDeck/hasDeckCard helpers are
// co-located here (scoreCard scores a single reward card); their score arithmetic and
// reasons strings are behavior and are moved byte-for-byte. The façade re-exports
// scoreCard verbatim (D-10).

const { scoreRewardCards } = require("../reward-scorer");
const { getAllCards } = require("../card-db");
const { normalizeText } = require("../text-utils");

const CARDS = getAllCards();

function countDeck(state, predicate) {
  return (state.deck || [])
    .map((name) => CARDS.find((card) => normalizeText(card.name) === normalizeText(name)))
    .filter(Boolean)
    .filter(predicate).length;
}

function hasDeckCard(state, cardName) {
  return (state.deck || []).some((name) => normalizeText(name) === normalizeText(cardName));
}

function scoreCard(card, state = {}) {
  let score = Number(card.baseScore || 0);
  const deckSize = Array.isArray(state.deck) ? state.deck.length : 0;
  const earlyRun = !state.floor || state.floor <= 15 || deckSize <= 14;
  const attackCount = countDeck(state, (deckCard) => deckCard.type === "Attack" && !deckCard.tags?.includes("basic"));
  const damageNeed = earlyRun && attackCount < 3;
  const hasVoidForm = hasDeckCard(state, "Void Form");
  const hasDarkEmbrace = hasDeckCard(state, "Dark Embrace");
  const hasTrueGrit = hasDeckCard(state, "True Grit");
  const hasStarSupport = hasDeckCard(state, "Venerate") || countDeck(state, (deckCard) => deckCard.tags?.includes("stars")) >= 2;

  const reasons = [];

  if (damageNeed && card.type === "Attack") {
    score += 2.5;
    reasons.push("early deck still wants reliable damage");
  }
  if (damageNeed && card.tags?.includes("single-target")) {
    score += 1;
    reasons.push("single-target damage helps elites and bulky enemies");
  }
  if (hasVoidForm && (card.cost >= 2 || card.tags?.includes("power") || card.tags?.includes("x-cost"))) {
    score += 1.4;
    reasons.push("works well with Void Form free-card turns");
  }
  if ((hasDarkEmbrace || hasTrueGrit) && card.tags?.includes("exhaust")) {
    score += 1.2;
    reasons.push("fits existing exhaust support");
  }
  if (card.tags?.includes("stars") && hasStarSupport) {
    score += 0.8;
    reasons.push("fits the star engine");
  }
  if (card.tags?.includes("risky")) {
    score -= 2.5;
    reasons.push("risk can burn important setup cards");
  }
  if (card.tags?.includes("heal") && state.hp && state.maxHp && state.hp / state.maxHp > 0.55) {
    score -= 1.5;
    reasons.push("healing is less urgent at current HP");
  }
  if (card.tags?.includes("basic")) {
    score -= 3;
    reasons.push("starter filler is low priority");
  }

  if (!reasons.length && card.notes) reasons.push(card.notes);
  return {
    card,
    score: Math.round(score * 10) / 10,
    reasons
  };
}

function adviseCardReward(cards, state) {
  return scoreRewardCards(cards.map((card) => card.name), state);
}

module.exports = { adviseCardReward, scoreCard };
