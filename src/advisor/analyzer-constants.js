// Именованные similarity-пороги и confidence-floors для card-match-логики (FND-04).
// Извлечены из magic-литералов в analyzer.js и reward-ocr.js под защитой golden-master.
// Reward-пороги (TITLE_SIMILARITY_THRESHOLD / NEAR_EXACT_SIMILARITY) — единый источник
// для analyzer.js и reward-ocr.js, чтобы менять порог в одном месте.

// Минимальная title-similarity, при которой матч засчитывается (reward + analyzer).
const TITLE_SIMILARITY_THRESHOLD = 0.72;
// Порог fuzzy/fragment-similarity и description-gate (titleSignal / titleFragment).
const FUZZY_MATCH_THRESHOLD = 0.78;
// Порог title-word-only для одиночных имён (одно слово в названии карты).
const TITLE_WORD_ONLY_THRESHOLD = 0.84;
// Почти точное совпадение title-crop → exact-флаг в reward-ocr.
const NEAR_EXACT_SIMILARITY = 0.995;
// Минимальный confidence-floor для засчёта карты (confidence >= ...).
const MIN_CARD_CONFIDENCE = 76;
// Floor для title-word-ветки (Math.max(confidence, ...)).
const TITLE_WORD_CONFIDENCE = 84;
// Floor для exact-title + matched-clause ветки (Math.max(confidence, ...)).
const EXACT_TITLE_CONFIDENCE = 92;
// quick-260608-o8m: минимальный rewardDescriptionScore, при котором reward-карта
// считается body-supported (её effect-текст реально на экране). Совпадает с порогом
// description-gate в detectRewardCards (descriptionScore >= 70). Используется условием (1)
// узкой 3-факторной supression (drop deck-card-on-garbage только когда NOT body-supported
// AND weak full-title AND in deck). Не инлайнить литерал (FND-04).
const BODY_SUPPORT_SCORE_THRESHOLD = 70;

module.exports = {
  BODY_SUPPORT_SCORE_THRESHOLD,
  EXACT_TITLE_CONFIDENCE,
  FUZZY_MATCH_THRESHOLD,
  MIN_CARD_CONFIDENCE,
  NEAR_EXACT_SIMILARITY,
  TITLE_SIMILARITY_THRESHOLD,
  TITLE_WORD_CONFIDENCE,
  TITLE_WORD_ONLY_THRESHOLD
};
