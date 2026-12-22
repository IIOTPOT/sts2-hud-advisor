const { getAllCards } = require("./card-db");
const { getAllEvents: getEvents } = require("./event-db");
const { matchRewardOcrSlots } = require("./reward-ocr");
const {
  containsNormalizedPhrase,
  normalizeText
} = require("./text-utils");
const { detectEvent } = require("./detection/event");
const { detectMap } = require("./detection/map");
const { adviseEvent } = require("./advice/event");
const { adviseCardReward, scoreCard } = require("./advice/reward");
const { adviseBattle } = require("./advice/battle");
const { adviseMap } = require("./advice/map");
const { adviseRelicChoice } = require("./advice/relic");
const {
  detectCards,
  detectRewardCards,
  detectSparseRewardCards,
  detectRewardCardsFromEffectGroups,
  detectRewardCardsFromSentenceWindow,
  extractRewardEffectSentences,
  bestTitleFragmentSimilarity
} = require("./detection/reward");
const { detectBasics, pickHpMatch, parseEnemyIntents, parseEnemyHp } = require("./detection/battle");
const {
  classifyScreen,
  looksLikeBattleHud,
  looksLikeCardRewardScreen,
  detectRelicChoice
} = require("./detection/screen-router");
const { BODY_SUPPORT_SCORE_THRESHOLD } = require("./analyzer-constants");
const { tr } = require("./i18n");

const CARDS = getAllCards();

// quick-260608-o8m: a reward card is "supported" when its effect text is genuinely on
// screen. The clause-driven detection paths (detectSparseRewardCards /
// detectRewardCardsFromEffectGroups) only surface a card when its effect clauses matched the
// OCR, so cards from those paths (which carry NO `matchSource`) are body-supported by
// construction. For cards from the weak `rankedMatches` fallback (which DO carry
// `matchSource`), support requires an exact-title match (literal name) or the description
// gate (rewardDescriptionScore >= BODY_SUPPORT_SCORE_THRESHOLD). Used by the confidence gate:
// on the full-screen fallback path, if fewer than 2 supported cards survive the narrow
// suppression we route to honest low-confidence advice instead of a thin confident pick.
function isSupportedRewardCard(card) {
  if (!card.matchSource) return true; // clause-driven sparse/grouped path => body-supported
  return card.matchSource === "exact"
    || Number(card.rewardDescriptionScore || 0) >= BODY_SUPPORT_SCORE_THRESHOLD;
}

function analyzeScreen({ fullOcr, rewardOcr = null, state = {} }) {
  const ocrResult = fullOcr || {
    text: "",
    lines: [],
    words: [],
    confidence: 0
  };
  const detectedCards = detectCards(ocrResult.text, ocrResult.lines);
  const cropRewardCards = rewardOcr ? matchRewardOcrSlots(rewardOcr).slice(0, 3) : [];
  const fullScreenRewardCards = detectRewardCards(ocrResult.text, ocrResult.lines, state.deck);
  const rewardCards = cropRewardCards.length >= 2 ? cropRewardCards : fullScreenRewardCards;
  const isRewardScreen = cropRewardCards.length >= 2 || looksLikeCardRewardScreen(ocrResult.text, rewardCards);
  const cards = isRewardScreen ? rewardCards : detectedCards;
  const event = detectEvent(ocrResult.text);
  // relic_choice (260605-md3 / P0) takes precedence over the card_reward fast-path:
  // a real ancient/relic screen does not produce >=2 reward-card matches + "Choose a
  // Card", so classifyScreen would already return relic_choice — but guard explicitly
  // so isRewardScreen can never cannibalize a true relic screen.
  const relicSignal = detectRelicChoice(ocrResult.text);
  const screenType = relicSignal && relicSignal.isRelicChoice
    ? "relic_choice"
    : (isRewardScreen ? "card_reward" : classifyScreen(ocrResult.text, cards, event, state));
  const observed = Number(ocrResult.confidence || 0) >= 45
    ? detectBasics(ocrResult.text, state)
    : {
        hp: null,
        maxHp: null,
        gold: null,
        floor: null
      };

  let advice;
  if (screenType === "card_reward") {
    // quick-260608-o8m confidence gate: only on the full-screen fallback path
    // (cropRewardCards.length < 2). If, AFTER the narrow deck-card suppression in
    // detectRewardCards, fewer than 2 SUPPORTED reward cards survive, surface honest
    // low-confidence advice instead of a thin/wrong confident pick. Crop-driven detection
    // (>=2 slots) and >=2 surviving supported cards stay confident => smoke fixtures
    // (which keep 3 cards) never hit this branch.
    const supportedRewardCount = cropRewardCards.length >= 2
      ? cropRewardCards.length
      : rewardCards.filter(isSupportedRewardCard).length;
    if (cropRewardCards.length < 2 && supportedRewardCount < 2) {
      advice = {
        recommendation: tr("screen.lowConfidence"),
        detail: tr("screen.couldntReadTheRewardCards"),
        pick: null
      };
    } else {
      advice = adviseCardReward(cards, { ...state, ...observed });
    }
  } else if (screenType === "relic_choice") {
    // relic_choice (260605-md3 / P0): route the matched offered relic names through
    // scoreRelicChoice. relicSignal is non-null here (it set the screenType above).
    advice = adviseRelicChoice(relicSignal.offered, { ...state, ...observed });
  } else if (screenType === "event") {
    advice = adviseEvent(event, { ...state, ...observed }, ocrResult.text);
  } else if (screenType === "battle") {
    // Two-factor intent gate (BAT-04): factor one is the SAME conf>=45 gate used for
    // `observed` above; factor two is parseEnemyIntents finding an anchored damage value
    // (intentConfidence "ok"/"low"). Below conf>=45 we never parse intents — degrade to
    // "none" so adviseBattle's intent rules stay inert and battle.json stays byte-identical.
    const intents = Number(ocrResult.confidence || 0) >= 45
      ? parseEnemyIntents(ocrResult.text, observed)
      : { intents: [], totalIncoming: 0, intentConfidence: "none" };
    // enemyHp (260604-vqb) — DB-free HP врага за тем же двухфакторным conf>=45 gate.
    // Передаётся в adviseBattle для __FINISH_TARGET__; ниже порога — [] (правило инертно).
    const enemyHp = Number(ocrResult.confidence || 0) >= 45
      ? parseEnemyHp(ocrResult.text, observed, state)
      : [];
    advice = adviseBattle(cards, { ...state, ...observed, intents, enemyHp });
  } else if (screenType === "map") {
    // Map branch (MAP-03), parallel to the battle branch. detectMap is imported
    // directly from ./detection/map — screen-router does NOT re-export it (mirror
    // of how analyzer imports detection/event). hasNodeData is false this milestone
    // (save carries no forward graph), so adviseMap degrades to strategic-only.
    const mapEntity = detectMap(ocrResult.text, state);
    // На карте OCR не показывает HP/floor (в отличие от battle HUD), поэтому `observed`
    // здесь всё-null. Не затираем известный HP из сейва null'ами — иначе buildRunProfile
    // даёт hpRatio=null и HP-safety (Rest-priority) правило MAP-03 никогда не срабатывает.
    // Берём из observed только реально распознанные (не-null) поля; остальное — из state.
    const mapState = { ...state };
    for (const [key, value] of Object.entries(observed)) {
      if (value !== null && value !== undefined) mapState[key] = value;
    }
    advice = adviseMap(mapState, mapEntity);
  } else {
    advice = {
      recommendation: tr("screen.lowConfidence"),
      detail: tr("screen.couldntRecognizeTheScreenReliably"),
      pick: null
    };
  }

  const confidenceParts = [
    Number(ocrResult.confidence || 0),
    cards.length ? Math.min(96, 55 + cards.length * 12) : 25,
    cropRewardCards.length ? Math.min(98, 60 + cropRewardCards.length * 12) : (event ? event.confidence : 35)
  ];
  const confidence = Math.round(confidenceParts.reduce((sum, value) => sum + value, 0) / confidenceParts.length);

  return {
    screenType,
    confidence,
    advice,
    detectedCards: cards.map((card) => ({
      id: card.id,
      name: card.name,
      type: card.type,
      class: card.class,
      confidence: card.confidence,
      source: card.source || card.matchSource || null,
      slotIndex: Number.isFinite(Number(card.slotIndex)) ? Number(card.slotIndex) : null,
      matchedText: card.matchedText || null
    })),
    detectedEvent: event ? { title: event.title, confidence: event.confidence } : null,
    observed,
    ocrText: ocrResult.text,
    ocrLines: ocrResult.lines,
    rewardOcr: rewardOcr ? {
      source: rewardOcr.source || "reward-crops",
      slots: (rewardOcr.slots || []).map((slot) => ({
        slotIndex: slot.slotIndex,
        titleText: slot.titleText,
        bodyText: slot.bodyText,
        confidence: slot.confidence,
        candidates: slot.candidates,
        cropRects: slot.cropRects
      }))
    } : null,
    imagePath: ocrResult.imagePath,
    analyzedAt: new Date().toISOString()
  };
}

function analyzeOcr(ocrResult, state = {}) {
  return analyzeScreen({ fullOcr: ocrResult, state });
}

module.exports = {
  CARDS,
  get EVENTS() { return getEvents(); },
  normalizeText,
  containsNormalizedPhrase,
  detectCards,
  detectRewardCards,
  detectSparseRewardCards,
  detectRewardCardsFromEffectGroups,
  detectRewardCardsFromSentenceWindow,
  extractRewardEffectSentences,
  bestTitleFragmentSimilarity,
  detectEvent,
  detectBasics,
  pickHpMatch,
  classifyScreen,
  looksLikeCardRewardScreen,
  looksLikeBattleHud,
  analyzeScreen,
  analyzeOcr,
  scoreCard
};
