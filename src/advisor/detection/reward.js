// Reward card detection (RFAC-01 / D-01). Moved verbatim from analyzer.js:25-699 —
// the full detect* group, its private helpers, and the reward-only module-level
// constants those helpers close over. Pure detection — returns entities, no scoring
// (RFAC-02). The ONLY edit to moved lines is the require("./x") -> require("../x")
// path rewrite (one directory deeper). Thresholds import from ../analyzer-constants
// (single source, FND-04) — never re-inlined.

const { getAllCards } = require("../card-db");
const { hasGameText, hasSignal } = require("../text-signals");
const {
  compactUnique,
  containsNormalizedPhrase,
  normalizeText,
  similarity,
  wordsFromText
} = require("../text-utils");
const {
  BODY_SUPPORT_SCORE_THRESHOLD,
  EXACT_TITLE_CONFIDENCE,
  FUZZY_MATCH_THRESHOLD,
  MIN_CARD_CONFIDENCE,
  TITLE_SIMILARITY_THRESHOLD,
  TITLE_WORD_CONFIDENCE,
  TITLE_WORD_ONLY_THRESHOLD
} = require("../analyzer-constants");

const CARDS = getAllCards();
const GENERIC_CARD_NAMES = new Set([
  "attack",
  "block",
  "card",
  "damage",
  "draw",
  "energy",
  "power",
  "skill",
  "strength",
  "vulnerable",
  "weak"
]);
const DESCRIPTION_STOP_WORDS = new Set([
  "a",
  "all",
  "an",
  "and",
  "at",
  "card",
  "cards",
  "diff",
  "for",
  "if",
  "in",
  "into",
  "is",
  "next",
  "of",
  "on",
  "one",
  "the",
  "this",
  "to",
  "turn",
  "until",
  "when",
  "while",
  "your"
]);
const DESCRIPTION_CLAUSE_STOP_WORDS = new Set([...DESCRIPTION_STOP_WORDS].filter((word) => word !== "turn"));
const GENERIC_DESCRIPTION_WORDS = new Set([
  "apply",
  "block",
  "damage",
  "deal",
  "gain"
]);
const GENERIC_TITLE_WORDS = new Set([
  "attack",
  "block",
  "card",
  "damage",
  "draw",
  "end",
  "energy",
  "gain",
  "hand",
  "into",
  "lose",
  "potion",
  "power",
  "skill",
  "strike",
  "turn",
  "your"
]);
const NON_REWARD_CARD_NAME_WORDS = new Set([
  "potion"
]);
const GENERIC_TITLE_FRAGMENTS = new Set([
  "card",
  "copy",
  "pile",
  "turn"
]);
const EFFECT_VERBS = "(deal|apply|lose|gain|exhaust|draw|discard|add|double)";



function isGenericCardCandidate(card) {
  return GENERIC_CARD_NAMES.has(normalizeText(card.name));
}

function isNonRewardCardCandidate(card) {
  const words = wordsFromText(card.name);
  const normalizedName = normalizeText(card.name);
  return words.some((word) => NON_REWARD_CARD_NAME_WORDS.has(word))
    || normalizedName === "the spire"
    || normalizedName === "debris"
    || normalizedName.startsWith("end turn")
    || (!isKnownPlayableCard(card) && !hasGameText(card) && !String(card.summary || "").trim())
    || (card.tags || []).includes("basic");
}

function isKnownPlayableCard(card) {
  return Boolean(card.type) && Boolean(card.class) && card.class !== "Unknown";
}

function removeShadowedGeneratedRewardCards(cards) {
  return cards.filter((card) => {
    if (isKnownPlayableCard(card)) return true;

    const cardName = normalizeText(card.name);
    if (!cardName || cardName.length > 12) return true;

    return !cards.some((other) => {
      if (other === card || !isKnownPlayableCard(other)) return false;
      const otherName = normalizeText(other.name);
      return otherName.length > cardName.length
        && otherName.includes(cardName)
        && Number(other.confidence || 0) >= 70;
    });
  });
}

function descriptionTemplateWord(key) {
  const normalized = normalizeText(key);
  if (normalized.includes("damage")) return "damage";
  if (normalized.includes("block")) return "block";
  if (normalized.includes("strength")) return "strength";
  if (normalized.includes("vulnerable")) return "vulnerable";
  if (normalized.includes("weak")) return "weak";
  if (normalized.includes("hp")) return "hp";
  if (normalized.includes("energy")) return "energy";
  if (normalized.includes("draw")) return "draw";
  return normalized.replace(/power|amount|loss|diff/g, " ");
}

function expandDescriptionTemplates(value) {
  return String(value || "").replace(/\{([A-Za-z0-9_]+)(?::[^}]*)?\}/g, (_match, key) => {
    return ` ${descriptionTemplateWord(key)} `;
  });
}

function descriptionWords(card) {
  const description = String(card.description || card.summary || "");
  const placeholderExpanded = expandDescriptionTemplates(description);
  return wordsFromText(placeholderExpanded)
    .map((word) => word.replace(/power$/, ""))
    .filter((word) => !DESCRIPTION_STOP_WORDS.has(word));
}

function fuzzyTitleWords(cardName) {
  return wordsFromText(cardName)
    .filter((word) => word.length >= 4)
    .filter((word) => !GENERIC_TITLE_WORDS.has(word));
}

function bestTitleSimilarity(cardName, ocrLines = []) {
  const titleWords = wordsFromText(cardName);
  if (!titleWords.length) return 0;
  let best = 0;

  for (const line of ocrLines) {
    const lineWords = wordsFromText(line.text);
    for (let index = 0; index < lineWords.length; index += 1) {
      for (const width of [titleWords.length, Math.max(1, titleWords.length + 1)]) {
        const phrase = lineWords.slice(index, index + width).join(" ");
        if (!phrase) continue;
        best = Math.max(best, similarity(cardName, phrase));
      }
    }
  }

  return best;
}

function bestTitleWordSimilarity(cardName, ocrLines = []) {
  const titleWords = fuzzyTitleWords(cardName);
  if (!titleWords.length) return 0;
  let best = 0;

  for (const line of ocrLines) {
    const lineWords = wordsFromText(line.text).filter((word) => word.length >= 3);
    for (const titleWord of titleWords) {
      for (const lineWord of lineWords) {
        best = Math.max(best, similarity(titleWord, lineWord));
      }
    }
  }

  return best;
}

function bestTitleFragmentSimilarity(cardName, ocrLines = []) {
  const titleWords = fuzzyTitleWords(cardName).filter((word) => word.length >= 7);
  if (!titleWords.length) return 0;
  let best = 0;

  const allLineWords = ocrLines.flatMap((line) => wordsFromText(line.text).filter((word) => word.length >= 3));
  for (const titleWord of titleWords) {
    let hasPrefixFragment = false;
    let hasSuffixFragment = false;
    for (const lineWord of allLineWords) {
      if (GENERIC_TITLE_FRAGMENTS.has(lineWord)) continue;
      if (lineWord.length >= titleWord.length - 1) continue;
      if (titleWord.slice(0, lineWord.length + 1).includes(lineWord)) hasPrefixFragment = true;
      if (titleWord.slice(-(lineWord.length + 1)).includes(lineWord)) hasSuffixFragment = true;
      const isStrongSingleFragment = titleWord.startsWith(lineWord) || (lineWord.length >= 5 && titleWord.endsWith(lineWord));
      if (isStrongSingleFragment) {
        best = Math.max(best, Math.min(0.9, 0.76 + (lineWord.length / titleWord.length) * 0.24));
      }
    }
    if (titleWord.length >= 9 && hasPrefixFragment && hasSuffixFragment) {
      best = Math.max(best, 0.88);
    }
  }

  return best;
}

function bestTitleSuffixFragmentSimilarity(cardName, ocrLines = []) {
  const titleWords = fuzzyTitleWords(cardName).filter((word) => word.length >= 7);
  if (!titleWords.length) return 0;
  let best = 0;
  const allLineWords = ocrLines.flatMap((line) => wordsFromText(line.text).filter((word) => word.length >= 4));

  for (const titleWord of titleWords) {
    for (const lineWord of allLineWords) {
      if (GENERIC_TITLE_FRAGMENTS.has(lineWord)) continue;
      if (lineWord.length >= titleWord.length - 1) continue;
      if (titleWord.endsWith(lineWord)) {
        best = Math.max(best, Math.min(0.86, 0.76 + (lineWord.length / titleWord.length) * 0.24));
      }
    }
  }

  return best;
}

function exactTitleLinePosition(cardName, ocrLines = []) {
  const cardNameNorm = normalizeText(cardName.replace(/\+$/, ""));
  const titleWordCount = wordsFromText(cardName).length;
  let bestPosition = Number.POSITIVE_INFINITY;
  for (let index = 0; index < ocrLines.length; index += 1) {
    const line = ocrLines[index];
    if (!containsNormalizedPhrase(line.text, cardNameNorm)) continue;

    const lineWords = wordsFromText(line.text);
    if (lineWords.length > titleWordCount) continue;
    const enginePenalty = line.engine === "vision" ? 0 : 10000;
    const left = Number.isFinite(Number(line.left)) ? Number(line.left) : 0;
    const top = Number.isFinite(Number(line.top)) ? Number(line.top) : index * 32;
    const titleBand = Math.round(top / 80);
    const coordinatePosition = titleBand * 1000000 + Math.round(left) * 1000 + Math.round(top);
    bestPosition = Math.min(bestPosition, enginePenalty + coordinatePosition);
  }
  return bestPosition;
}

function titleLinePosition(cardName, ocrLines = []) {
  const exactPosition = exactTitleLinePosition(cardName, ocrLines);
  if (Number.isFinite(exactPosition)) return exactPosition;

  const titleWords = wordsFromText(cardName);
  if (!titleWords.length) return Number.POSITIVE_INFINITY;

  let best = {
    position: Number.POSITIVE_INFINITY,
    similarity: 0
  };

  for (let index = 0; index < ocrLines.length; index += 1) {
    const line = ocrLines[index];
    const lineWords = wordsFromText(line.text);
    if (lineWords.length > titleWords.length) continue;
    for (let wordIndex = 0; wordIndex < lineWords.length; wordIndex += 1) {
      for (const width of [titleWords.length, titleWords.length + 1]) {
        const phrase = lineWords.slice(wordIndex, wordIndex + width).join(" ");
        if (!phrase) continue;
        const score = similarity(cardName, phrase);
        if (score < 0.86 || score <= best.similarity) continue;

        const noisyLinePenalty = lineWords.length > titleWords.length + 2 ? 120000 : 2000;
        const enginePenalty = line.engine === "vision" ? 0 : 10000;
        const left = Number.isFinite(Number(line.left)) ? Number(line.left) : 0;
        const top = Number.isFinite(Number(line.top)) ? Number(line.top) : index * 32;
        const titleBand = Math.round(top / 80);
        const coordinatePosition = titleBand * 1000000 + Math.round(left) * 1000 + Math.round(top);
        best = {
          position: noisyLinePenalty + enginePenalty + coordinatePosition,
          similarity: score
        };
      }
    }
  }

  return best.position;
}

function sortRewardCardsForDisplay(cards) {
  const positioned = cards.filter((card) => Number.isFinite(card.rewardPosition));
  if (positioned.length < 2) return cards;

  return [...cards].sort((a, b) => {
    const aPosition = Number.isFinite(a.rewardPosition) ? a.rewardPosition : Number.POSITIVE_INFINITY;
    const bPosition = Number.isFinite(b.rewardPosition) ? b.rewardPosition : Number.POSITIVE_INFINITY;
    return aPosition - bPosition || b.confidence - a.confidence || String(a.name).localeCompare(String(b.name));
  });
}

function descriptionClauses(card) {
  const description = expandDescriptionTemplates(card.description || card.summary || "");
  return description
    .split(/[\n.;]+/g)
    .map((clause) => wordsFromText(clause)
      .map((word) => word.replace(/power$/, ""))
      .filter((word) => !DESCRIPTION_CLAUSE_STOP_WORDS.has(word)))
    .map((words) => [...new Set(words)])
    .filter((words) => words.length);
}

function lineMatchesClause(lineWords, clauseWords) {
  if (!lineWords.length || !clauseWords.length) return false;
  const firstWord = clauseWords[0];
  if (clauseWords.length >= 3 && firstWord && !GENERIC_DESCRIPTION_WORDS.has(firstWord) && !lineWords.includes(firstWord)) {
    return false;
  }

  const matches = clauseWords.filter((clauseWord) => {
    if (lineWords.includes(clauseWord)) return true;
    if (clauseWord === "enemies" && lineWords.includes("all")) return true;
    if (clauseWord.length < 5) return false;
    return lineWords.some((lineWord) => lineWord.length >= 4 && similarity(clauseWord, lineWord) >= 0.82);
  });
  const required = clauseWords.length <= 2 ? clauseWords.length : Math.ceil(clauseWords.length * 0.75);
  return matches.length >= required;
}

function isSpecificRewardClause(clauseWords) {
  if (clauseWords.includes("vulnerable") || clauseWords.includes("weak")) return true;
  if (clauseWords.includes("strength")) return true;
  if (clauseWords.includes("exhaust") && clauseWords.length >= 3) return true;
  if (clauseWords.includes("turn") && clauseWords.includes("strength")) return true;
  const distinctive = clauseWords.filter((word) => !GENERIC_DESCRIPTION_WORDS.has(word));
  return clauseWords.length >= 3 && distinctive.length >= 2;
}

function rewardDescriptionScore(card, ocrLines = [], titleSignal = 0) {
  const lineWords = ocrLines.map((line) => wordsFromText(line.text));
  const clauses = descriptionClauses(card);
  if (!clauses.length) return 0;

  let matchedClauses = 0;
  let bestScore = 0;
  let hasSpecificClause = false;
  let hasTitlelessSingleTurnStrength = false;
  let hasTitlelessUsefulClause = false;
  const hasAttackLabel = lineWords.some((words) => words.includes("attack"));

  for (const clause of clauses) {
    const matchesLine = lineWords.some((words) => lineMatchesClause(words, clause));
    if (!matchesLine) continue;

    matchedClauses += 1;
    const specific = isSpecificRewardClause(clause);
    hasSpecificClause = hasSpecificClause || specific;
    hasTitlelessSingleTurnStrength = hasTitlelessSingleTurnStrength
      || (clauses.length === 1 && titleSignal < FUZZY_MATCH_THRESHOLD && clause.includes("strength") && clause.includes("turn"));
    hasTitlelessUsefulClause = hasTitlelessUsefulClause
      || clause.includes("vulnerable")
      || clause.includes("weak")
      || clause.includes("hp")
      || (clause.includes("strength") && clause.includes("turn"));
    bestScore = Math.max(bestScore, specific ? 86 : 70);
  }

  if (hasTitlelessSingleTurnStrength && !hasAttackLabel) return 0;
  if (titleSignal < FUZZY_MATCH_THRESHOLD && hasSpecificClause && !hasTitlelessUsefulClause) return 0;
  if (titleSignal < FUZZY_MATCH_THRESHOLD && clauses.length > 2 && matchedClauses < 2) return 0;
  if (hasSpecificClause) return bestScore;
  if (matchedClauses >= 2 && titleSignal >= TITLE_SIMILARITY_THRESHOLD) return Math.max(bestScore, 82);
  if (matchedClauses >= 1 && titleSignal >= TITLE_WORD_ONLY_THRESHOLD) return Math.max(bestScore, 74);
  return 0;
}

function extractRewardEffectSentences(ocrText) {
  return String(ocrText || "")
    .replace(/[\n\r]+/g, ". ")
    .split(/[.!?]+/g)
    .flatMap((sentence) => {
      const normalized = normalizeText(sentence);
      return normalized
        .replace(new RegExp(`\\s+\\b${EFFECT_VERBS}\\b`, "g"), " ||| $1")
        .split("|||")
        .map((part) => normalizeText(part));
    })
    .filter((sentence) => {
      const words = wordsFromText(sentence);
      if (words.length < 1 || words.length > 8) return false;
      return new RegExp(`\\b${EFFECT_VERBS}\\b`).test(sentence) || /\bdiscard pile\b/.test(sentence);
    });
}

function sentenceMatchIndex(sentences, clauseWords) {
  for (let index = 0; index < sentences.length; index += 1) {
    if (lineMatchesClause(wordsFromText(sentences[index]), clauseWords)) return index;
  }
  return -1;
}

function detectsPermanentStrengthEffect(clauses, sentences) {
  if (clauses.length !== 1) return false;
  const clause = clauses[0];
  if (clause.length > 2) return false;
  if (!clause.includes("gain") || !clause.includes("strength") || clause.includes("turn")) return false;
  return sentences.some((sentence) => /\bgain\s+\d*\s*strength\b/.test(sentence) && !/\bturn\b/.test(sentence));
}

function detectSparseRewardCards(ocrText, ocrLines = []) {
  const normalized = normalizeText(ocrText);
  const sentences = extractRewardEffectSentences(ocrText);
  if (sentences.length < 3) return [];

  const matches = [];
  for (const card of CARDS) {
    if (isGenericCardCandidate(card) || isNonRewardCardCandidate(card)) continue;

    const cardName = normalizeText(card.name.replace(/\+$/, ""));
    const exact = containsNormalizedPhrase(normalized, cardName);
    const clauses = descriptionClauses(card);
    if (!clauses.length) continue;

    const matchedIndexes = clauses
      .map((clause) => sentenceMatchIndex(sentences, clause))
      .filter((index) => index >= 0);
    const matchedClauseCount = matchedIndexes.length;
    const matchedAoeDamage = matchedIndexes.some((index) => /\bdeal\b.*\bdamage\b.*\ball\b/.test(sentences[index]));
    const titleFragment = Math.max(
      bestTitleFragmentSimilarity(card.name, ocrLines),
      bestTitleWordSimilarity(card.name, ocrLines),
      bestTitleSimilarity(card.name, ocrLines),
      matchedAoeDamage && (card.tags || []).includes("aoe")
        ? bestTitleSuffixFragmentSimilarity(card.name, ocrLines)
        : 0
    );
    const permanentStrength = detectsPermanentStrengthEffect(clauses, sentences);
    const addCopyIndex = sentences.findIndex((sentence) => /\badd\b.*\bcopy\b.*\bcard\b/.test(sentence));

    let confidence = 0;
    let evidenceIndex = matchedIndexes.length ? Math.min(...matchedIndexes) : Number.POSITIVE_INFINITY;

    if (!isKnownPlayableCard(card) && !exact && titleFragment < FUZZY_MATCH_THRESHOLD) {
      continue;
    }

    if (exact && (matchedClauseCount >= 1 || addCopyIndex >= 0)) {
      confidence = Math.max(confidence, EXACT_TITLE_CONFIDENCE);
      if (addCopyIndex >= 0 && hasSignal(card, "copy")) evidenceIndex = addCopyIndex;
    }
    if (titleFragment >= FUZZY_MATCH_THRESHOLD && matchedClauseCount >= 1 && (!matchedAoeDamage || (card.tags || []).includes("aoe"))) {
      confidence = Math.max(confidence, Math.round(titleFragment * 100));
    }
    if (permanentStrength) {
      confidence = Math.max(confidence, TITLE_WORD_CONFIDENCE);
      const strengthIndex = sentences.findIndex((sentence) => /\bgain\s+\d*\s*strength\b/.test(sentence) && !/\bturn\b/.test(sentence));
      if (strengthIndex >= 0) evidenceIndex = Math.min(evidenceIndex, strengthIndex);
    }

    if (confidence >= MIN_CARD_CONFIDENCE) {
      matches.push({
        ...card,
        confidence,
        rewardEvidenceIndex: Number.isFinite(evidenceIndex) ? evidenceIndex : 99,
        rewardPosition: titleLinePosition(card.name, ocrLines)
      });
    }
  }

  const ranked = compactUnique(
    matches.sort((a, b) => a.rewardEvidenceIndex - b.rewardEvidenceIndex || b.confidence - a.confidence),
    (card) => card.name
  ).slice(0, 3);
  return sortRewardCardsForDisplay(ranked);
}

function scoreCardForEffectGroup(card, groupSentences) {
  if (isGenericCardCandidate(card) || isNonRewardCardCandidate(card)) return null;

  const clauses = descriptionClauses(card);
  if (!clauses.length) return null;

  const groupLineWords = groupSentences.map((sentence) => wordsFromText(sentence));
  let matchedClauses = 0;
  let specificClauses = 0;

  for (const clause of clauses) {
    const matchesGroup = groupLineWords.some((words) => lineMatchesClause(words, clause));
    if (!matchesGroup) continue;
    matchedClauses += 1;
    if (isSpecificRewardClause(clause)) specificClauses += 1;
  }

  const requiredClauses = clauses.length >= 2 ? Math.min(2, clauses.length) : 1;
  if (matchedClauses < requiredClauses) return null;
  if (clauses.length === 1 && specificClauses === 0) return null;

  const confidence = Math.min(94, 68 + matchedClauses * 8 + specificClauses * 6);
  return {
    card,
    confidence,
    matchedClauses,
    specificClauses
  };
}

function detectRewardCardsFromSentenceWindow(sentences) {
  const groups = [[], [], []];
  sentences.forEach((sentence, index) => {
    groups[index % 3].push(sentence);
  });

  const matches = [];
  for (const group of groups) {
    if (!group.length) continue;

    const best = CARDS
      .map((card) => scoreCardForEffectGroup(card, group))
      .filter(Boolean)
      .sort((a, b) => {
        return b.confidence - a.confidence
          || b.matchedClauses - a.matchedClauses
          || b.specificClauses - a.specificClauses
          || String(a.card.name).localeCompare(String(b.card.name));
      })[0];

    if (best && best.confidence >= MIN_CARD_CONFIDENCE) {
      matches.push({
        ...best.card,
        confidence: best.confidence
      });
    }
  }

  return compactUnique(matches, (card) => card.name);
}

function detectRewardCardsFromEffectGroups(ocrText) {
  const sentences = extractRewardEffectSentences(ocrText);
  if (sentences.length < 4) return [];

  const windows = [];
  if (sentences.length >= 6) {
    for (let index = 0; index <= sentences.length - 6; index += 1) {
      windows.push(sentences.slice(index, index + 6));
    }
  } else {
    windows.push(sentences);
  }

  let best = [];
  let bestScore = 0;
  for (const windowSentences of windows) {
    const matches = detectRewardCardsFromSentenceWindow(windowSentences);
    const score = matches.length * 100 + matches.reduce((sum, card) => sum + Number(card.confidence || 0), 0);
    if (score > bestScore || (score === bestScore && matches.length >= best.length)) {
      best = matches;
      bestScore = score;
    }
  }

  return best;
}

function detectCards(ocrText, ocrLines = []) {
  const normalized = normalizeText(ocrText);
  const matches = [];

  for (const card of CARDS) {
    if (isGenericCardCandidate(card)) continue;
    const cardName = normalizeText(card.name.replace(/\+$/, ""));
    const exact = containsNormalizedPhrase(normalized, cardName);
    let bestSimilarity = exact ? 1 : 0;

    if (!exact) {
      for (const line of ocrLines) {
        const lineText = normalizeText(line.text.replace(/\+$/, ""));
        if (!lineText) continue;
        bestSimilarity = Math.max(bestSimilarity, similarity(cardName, lineText));
      }
    }

    if (exact || bestSimilarity >= FUZZY_MATCH_THRESHOLD) {
      matches.push({
        ...card,
        confidence: exact ? 96 : Math.round(bestSimilarity * 100)
      });
    }
  }

  return compactUnique(matches.sort((a, b) => b.confidence - a.confidence), (card) => card.name);
}

// quick-260608-o8m — narrow 3-condition suppression helpers.
//
// Condition (1): body support. A match is body-supported when its effect text is GENUINELY
// on screen — at least one DISTINCTIVE (specific) clause of the card matched an OCR line via
// the existing lineMatchesClause / isSpecificRewardClause machinery (placeholder-expanded,
// {Damage}->"damage"). This deliberately does NOT count a lone generic "deal damage" clause
// as body support: a deck card (Dagger Throw: "Deal X damage. Draw 1. Discard 1.") whose
// only on-screen overlap is the generic "deal damage" shared with unrelated AoE/attack offers
// is NOT genuinely present. Body-supported reward cards (Setup Strike "Gain 2 Strength this
// turn.", Blood Wall "Gain 16 Block."/"Exhaust.") match a specific clause and pass.
// (We still also accept the snapshotted rewardDescriptionScore reaching the specific-clause
//  floor as a fast path, but the clause check is the binding one.)
function cardHasSpecificBodySupport(card, ocrLines = []) {
  const lineWords = ocrLines.map((line) => wordsFromText(line.text));
  const clauses = descriptionClauses(card);
  for (const clause of clauses) {
    if (!isSpecificRewardClause(clause)) continue;
    if (lineWords.some((words) => lineMatchesClause(words, clause))) return true;
  }
  return false;
}

function matchHasBodySupport(match, ocrLines = []) {
  // Genuine body presence = at least one DISTINCTIVE clause on screen. A bare generic
  // "deal damage" overlap (which a deck attack card shares with unrelated offers) does NOT
  // count — see cardHasSpecificBodySupport. The candidate already cleared the
  // description/title gate to enter `matches` (its confidence reached the
  // BODY_SUPPORT_SCORE_THRESHOLD-floored paths); the specific-clause check is the binding
  // discriminator that separates Setup Strike/Blood Wall (kept) from a Dagger-Throw
  // generic-damage drag-in (dropped). A non-positive rewardDescriptionScore can never be
  // body support.
  if (Number(match.rewardDescriptionScore || 0) < BODY_SUPPORT_SCORE_THRESHOLD
    && !cardHasSpecificBodySupport(match, ocrLines)) {
    return false;
  }
  return cardHasSpecificBodySupport(match, ocrLines);
}

// Condition (2): strong full-title. A match is a STRONG full-title match (NOT weak) when its
// full-title similarity reached TITLE_SIMILARITY_THRESHOLD, OR it matched the literal card
// name exactly. Tremble "rremble" (~0.86) and Blood Wall are strong; a card dragged in only
// via a title-WORD / fragment path (e.g. Dagger Throw via a bare "throw" token) is weak.
function matchIsStrongFullTitle(match) {
  return match.matchSource === "exact"
    || Number(match.fullTitleSimilarity || 0) >= TITLE_SIMILARITY_THRESHOLD;
}

// The EXACT 3-way conjunction: DROP only when (1)∧(2)∧(3). Any one false => KEEP.
function shouldSuppressDeckCardMatch(match, deckNameSet, ocrLines = []) {
  if (!deckNameSet || deckNameSet.size === 0) return false; // condition (3) can never hold
  const inDeck = deckNameSet.has(normalizeText(String(match.name || "").replace(/\+$/, "")));
  if (!inDeck) return false; // condition (3) false => keep
  if (matchHasBodySupport(match, ocrLines)) return false; // condition (1) false => keep
  if (matchIsStrongFullTitle(match)) return false; // condition (2) false => keep
  return true; // (1) NOT body-supported ∧ (2) weak full-title ∧ (3) in deck => DROP
}

function detectRewardCards(ocrText, ocrLines = [], deck = []) {
  const normalized = normalizeText(ocrText);
  const groupedMatches = detectRewardCardsFromEffectGroups(ocrText);
  const sparseMatches = detectSparseRewardCards(ocrText, ocrLines);
  // quick-260608-o8m: нормализованное множество имён деки для условия (3) узкой
  // suppression. deck по умолчанию [] => множество пустое => условие (3) всегда FALSE
  // => suppression никогда не срабатывает для callers, не передающих деку (byte-identical).
  const deckNameSet = new Set(
    (Array.isArray(deck) ? deck : [])
      .map((entry) => normalizeText(typeof entry === "string" ? entry : (entry && entry.name) || ""))
      .filter(Boolean)
  );
  const matches = [];

  for (const card of CARDS) {
    if (isGenericCardCandidate(card) || isNonRewardCardCandidate(card)) continue;
    const cardName = normalizeText(card.name.replace(/\+$/, ""));
    const exact = containsNormalizedPhrase(normalized, cardName);
    const titleSimilarity = exact ? 1 : bestTitleSimilarity(card.name, ocrLines);
    const titleWordSimilarity = exact ? 1 : bestTitleWordSimilarity(card.name, ocrLines);
    const titleFragmentSimilarity = exact ? 1 : bestTitleFragmentSimilarity(card.name, ocrLines);
    const fuzzyTitleWordCount = fuzzyTitleWords(card.name).length;
    const allowsTitleWordOnly = wordsFromText(card.name).length === 1 && fuzzyTitleWordCount === 1;
    const titleSignal = Math.max(titleSimilarity, titleWordSimilarity, titleFragmentSimilarity);
    const descriptionScore = rewardDescriptionScore(card, ocrLines, titleSignal);
    const confidence = Math.max(
      exact ? 98 : 0,
      titleSimilarity >= TITLE_SIMILARITY_THRESHOLD ? Math.round(titleSimilarity * 100) : 0,
      allowsTitleWordOnly && titleWordSimilarity >= TITLE_WORD_ONLY_THRESHOLD ? Math.round(titleWordSimilarity * 100) : 0,
      titleWordSimilarity >= FUZZY_MATCH_THRESHOLD && descriptionScore >= 70 ? Math.min(96, Math.round(titleWordSimilarity * 100) + 8) : 0,
      titleFragmentSimilarity >= FUZZY_MATCH_THRESHOLD && descriptionScore >= 70 ? Math.min(96, Math.round(titleFragmentSimilarity * 100) + 8) : 0,
      descriptionScore
    );

    if (confidence >= 70) {
      const matchSource = exact
        ? "exact"
        : titleSimilarity >= TITLE_SIMILARITY_THRESHOLD
          || (allowsTitleWordOnly && titleWordSimilarity >= TITLE_WORD_ONLY_THRESHOLD)
          || (titleWordSimilarity >= FUZZY_MATCH_THRESHOLD && descriptionScore >= 70)
          || (titleFragmentSimilarity >= FUZZY_MATCH_THRESHOLD && descriptionScore >= 70)
          ? "title"
          : "description";
      matches.push({
        ...card,
        confidence,
        matchSource,
        rewardPosition: titleLinePosition(card.name, ocrLines),
        // quick-260608-o8m: snapshot the two discriminators the narrow suppression needs,
        // computed here from the same signals (no recomputation downstream):
        //  - rewardDescriptionScore (condition 1: body support)
        //  - full-title similarity (condition 2: strong-vs-weak full title)
        rewardDescriptionScore: descriptionScore,
        fullTitleSimilarity: titleSimilarity
      });
    }
  }

  const reliableTitleMatches = matches.filter((card) => card.matchSource === "exact" || card.matchSource === "title");
  const cleanedSparseMatches = removeShadowedGeneratedRewardCards(sparseMatches);
  const cleanedGroupedMatches = removeShadowedGeneratedRewardCards(groupedMatches);
  const cleanedReliableTitleMatches = removeShadowedGeneratedRewardCards(reliableTitleMatches);
  const sortedReliableTitleMatches = sortRewardCardsForDisplay(cleanedReliableTitleMatches);
  const exactTitleMatches = sortedReliableTitleMatches.filter((card) => card.matchSource === "exact");
  if (exactTitleMatches.length >= 3) {
    return sortRewardCardsForDisplay(exactTitleMatches).slice(0, 3);
  }
  if (cleanedSparseMatches.length >= 3 && cleanedSparseMatches.filter(isKnownPlayableCard).length >= 3) {
    return cleanedSparseMatches.slice(0, 3);
  }
  const strongReliableTitleMatches = sortedReliableTitleMatches.filter((card) => {
    return card.matchSource === "exact" || Number(card.confidence || 0) >= 90;
  });
  const reliableTitleMatchCount = strongReliableTitleMatches.length;

  if (cleanedSparseMatches.length >= 3 && reliableTitleMatchCount < 3) {
    return cleanedSparseMatches.slice(0, 3);
  }
  if (cleanedGroupedMatches.length >= 3 && reliableTitleMatchCount < 3) {
    return cleanedGroupedMatches.slice(0, 3);
  }

  // quick-260608-o8m: narrow 3-condition suppression applied ONLY to the weak fallback.
  // Drop a candidate iff (NOT body-supported) ∧ (weak full-title) ∧ (in state.deck) — the
  // deck-card-on-garbage case (Dagger Throw via a bare "throw" token, no body on screen,
  // in the Silent deck). Strong full-title (Tremble/Blood Wall), body-supported, and
  // not-in-deck matches are all KEPT. Empty deck => no-op (byte-identical for callers that
  // do not thread a deck). The exact/sparse/grouped branches above are NOT touched.
  const fallbackMatches = matches.filter((match) => !shouldSuppressDeckCardMatch(match, deckNameSet, ocrLines));

  const rankedMatches = compactUnique(
    fallbackMatches.sort((a, b) => {
      const sourceRank = { exact: 3, title: 2, description: 1 };
      const knownRank = (card) => (card.type ? 1 : 0) + (card.class && card.class !== "Unknown" ? 1 : 0);
      return b.confidence - a.confidence
        || (sourceRank[b.matchSource] || 0) - (sourceRank[a.matchSource] || 0)
        || knownRank(b) - knownRank(a)
        || String(a.name).localeCompare(String(b.name));
    }),
    (card) => card.name
  );
  return sortRewardCardsForDisplay(removeShadowedGeneratedRewardCards(rankedMatches).slice(0, 3));
}

module.exports = {
  detectCards,
  detectRewardCards,
  detectSparseRewardCards,
  detectRewardCardsFromEffectGroups,
  detectRewardCardsFromSentenceWindow,
  extractRewardEffectSentences,
  bestTitleFragmentSimilarity,
  sortRewardCardsForDisplay
};
