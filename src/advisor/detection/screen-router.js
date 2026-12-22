// Screen classification + heuristics (RFAC-02 / D-03). Moved verbatim from analyzer.js —
// looksLikeBattleHud + looksLikeCardRewardScreen + classifyScreen. This module is the
// single owner of "which screen is this": detection modules only extract entities, the
// router decides the screen type. The check order in classifyScreen IS behavior —
// preserved byte-for-byte (golden-master pins the resulting payload, RFAC-04).
//
// Cross-module import edge (the one detection->router edge): looksLikeCardRewardScreen
// calls extractRewardEffectSentences, which lives in detection/reward.js after the split.
//
// D-09 map seam (Phase 6 — now LOAD-BEARING, MAP-01): detectMap extracts a map-screen
// entity (anchors/confidence) and the router CONSUMES it to decide "map", replacing the
// old ad-hoc lone-substring proceed/map heuristic. detectMap returns an entity-or-null
// signal only — it never returns a screenType; the router stays the sole screenType owner.

const { normalizeText } = require("../text-utils");
const { extractRewardEffectSentences } = require("./reward");
const { detectMap } = require("./map");
const { matchRelicOcrNames, relicPoolNamesPresent, listAncientPools } = require("../relic-ocr");

// Ancient-dialog anchors (260605-md3 / P0): strong, relic-screen-specific phrases
// the Tanx "Khimera King" ancient shows when offering relics. Conservative — these
// do NOT appear on card_reward/battle/event/map screens, so they cannot reclassify
// an existing fixture. Matched as normalized phrases against the full OCR text.
const RELIC_DIALOG_ANCHORS = ["grow stronger", "use this weapon"];

// detectRelicChoice(ocrText) — entity-or-null relic-screen signal (mirrors the
// detectMap seam: the router stays the sole screenType owner, this only extracts).
// Anchors from TWO conservative signals: (a) an ancient-dialog phrase present, and
// (b) >=2 offered relic names from the SAME ancientPools (pool-anchor). CONSERVATIVE
// rule (mirror the map threshold): isRelicChoice only when (dialog anchor AND >=2
// pool names) OR (>=2 pool names AND >=3 total matched relic names). Never fires on
// a single relic name or on dialog text alone. Returns null when no relic signal.
function detectRelicChoice(ocrText) {
  const text = String(ocrText || "");
  const normalized = normalizeText(text);
  if (!normalized) return null;

  const offered = matchRelicOcrNames(text);
  if (!offered.length) return null;

  const dialogAnchors = RELIC_DIALOG_ANCHORS.filter((phrase) => normalized.includes(phrase));
  const hasDialog = dialogAnchors.length > 0;

  // Pool-anchor: the largest count of offered names sharing a single ancientPools.
  let bestPool = null;
  let bestPoolCount = 0;
  for (const pool of listAncientPools()) {
    const count = relicPoolNamesPresent(text, pool);
    if (count > bestPoolCount) {
      bestPoolCount = count;
      bestPool = pool;
    }
  }

  const anchors = [...dialogAnchors];
  if (bestPoolCount >= 2 && bestPool) anchors.push(`pool:${bestPool}`);

  const isRelicChoice = (hasDialog && bestPoolCount >= 2)
    || (bestPoolCount >= 2 && offered.length >= 3);

  if (!isRelicChoice) return null;

  return {
    isRelicChoice: true,
    anchors,
    offered,
    pool: bestPool,
    confidence: Math.min(95, 50 + anchors.length * 15)
  };
}

function looksLikeBattleHud(ocrText, state = {}) {
  const text = String(ocrText || "");
  const normalized = normalizeText(text);
  const hasKnownRun = Boolean(state.character || state.characterId || (Array.isArray(state.deck) && state.deck.length));
  const hasHp = /\b\d{1,3}\s*\/\s*\d{1,3}\b/.test(text);
  const hasBattleWords = /\b(end\s*turn|turn|block|attack|skill|strike|defend|bash|def)\b/i.test(normalized);
  const hasCombatShape = /\b\d{1,3}\s*\/\s*\d{1,3}\b/.test(text) && /[@©]\s*\d{1,4}|\b\d\s*\/\s*\d\b/.test(text);
  return hasKnownRun && hasHp && (hasBattleWords || hasCombatShape);
}

function looksLikeCardRewardScreen(ocrText, rewardCards = []) {
  const normalized = normalizeText(ocrText);
  if (normalized.includes("end turn")) return false;
  if (normalized.includes("choose a card") || normalized.includes("skip")) return true;

  const hasCardTypeLabels = /\b(attack|skill|skil|ill)\b/.test(normalized);
  const hasRewardText = /\b(gain|lose|apply|exhaust|damage|block|strength|vulnerable)\b/.test(normalized);
  const hasEffectOnlyRewardShape = rewardCards.length >= 3 && extractRewardEffectSentences(ocrText).length >= 4;
  if (hasEffectOnlyRewardShape) return true;
  return rewardCards.length >= 2 && hasCardTypeLabels && hasRewardText;
}

function classifyScreen(ocrText, cards, event, state = {}) {
  const normalized = normalizeText(ocrText);
  // relic_choice (260605-md3 / P0) goes FIRST: a true ancient/relic screen has no
  // "Choose a Card" anchor and we want it to win over the weaker card/battle
  // fallbacks. detectRelicChoice is conservative (dialog anchor + >=2 pool names,
  // or >=2 pool names + >=3 matched), so it never fires on existing fixtures.
  const relicChoice = detectRelicChoice(ocrText);
  if (relicChoice && relicChoice.isRelicChoice) return "relic_choice";
  if (normalized.includes("choose a card")) return "card_reward";
  if (event) return "event";
  if (normalized.includes("skip") && cards.length >= 2 && !normalized.includes("end turn")) return "card_reward";
  if (normalized.includes("merchant") || normalized.includes("shop")) return "shop";
  // D-09 seam (Phase 6 — now LOAD-BEARING, MAP-01): detectMap returns an entity
  // {isMap, anchors, confidence, ...} or null. The router stays the sole owner of
  // screenType (D-03) — it CONSUMES the signal, detectMap never returns a screenType.
  // CONSERVATIVE threshold (Pitfall 2): require >=2 corroborating anchors OR an
  // explicit "map" anchor paired with a proceed/act anchor, so a lone weak substring
  // in unrelated text can't reclassify an existing fixture (golden-master byte-identical).
  const mapEntity = detectMap(ocrText, state);
  if (mapEntity && mapEntity.isMap) {
    const anchors = mapEntity.anchors || [];
    const hasExplicitMap = anchors.includes("map");
    const corroborating = anchors.filter((a) => a !== "map").length;
    if (anchors.length >= 2 || (hasExplicitMap && corroborating >= 1)) return "map";
  }
  if (cards.length > 0 || normalized.includes("end turn") || normalized.includes("block")) return "battle";
  if (looksLikeBattleHud(ocrText, state)) return "battle";
  return "unknown";
}

module.exports = { classifyScreen, looksLikeBattleHud, looksLikeCardRewardScreen, detectRelicChoice };
