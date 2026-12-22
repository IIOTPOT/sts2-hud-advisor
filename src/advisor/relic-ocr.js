// Relic-name OCR matcher (260605-md3 / P0). Offline, no crop geometry needed:
// scans the FULL OCR text and fuzzy-matches offered relic display names against
// the relic-priors + relic-db name vocabulary. Mirrors reward-ocr's titleSimilarity
// approach (normalizeText + containsNormalizedPhrase + similarity per line), but
// matches relic names instead of the card index. NEVER throws on missing data:
// every read is fail-safe and returns [].

const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { getRelicNames } = require("./relic-db");
const {
  containsNormalizedPhrase,
  normalizeText,
  similarity
} = require("./text-utils");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
// Mirror relic-scorer.js PRIORS_PATH resolution — read the JSON locally rather
// than importing a private from relic-scorer (keeps this module DB-free of scorer).
const PRIORS_PATH = path.join(PROJECT_ROOT, "data", "relic-priors.json");

// RELIC_NAME_SIMILARITY — conservative line-level fuzzy threshold for relic-name
// matching. Set HIGHER than reward-ocr's TITLE_SIMILARITY_THRESHOLD (0.72) so OCR
// noise on a non-relic screen cannot fabricate relic names (the detector's >=2
// pool-name rule depends on this staying tight). 0.84 mirrors TITLE_WORD_ONLY level.
const RELIC_NAME_SIMILARITY = 0.84;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

let cachedPriors = null;

// loadPriors — cached, fail-safe load of data/relic-priors.json. Returns the raw
// prior array (each entry has name + ancientPools). Never throws (readJsonSafe).
function loadPriors() {
  if (cachedPriors) return cachedPriors;
  cachedPriors = asArray(readJsonSafe(PRIORS_PATH, { fallback: [], label: "relic-ocr", once: true }));
  return cachedPriors;
}

// buildVocabulary — ordered, de-duplicated set of canonical relic display names.
// Priors come first (the curated/scored vocabulary), then relic-db names broaden
// the match set. Returns an array of canonical { name } strings.
function buildVocabulary() {
  const seen = new Set();
  const names = [];
  for (const prior of loadPriors()) {
    const name = String(prior?.name || "").trim();
    if (!name) continue;
    const key = normalizeText(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  let dbNames = [];
  try {
    dbNames = asArray(getRelicNames());
  } catch {
    dbNames = [];
  }
  for (const raw of dbNames) {
    const name = String(raw || "").trim();
    if (!name) continue;
    const key = normalizeText(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

// nameMatchesText — a relic name matches when its normalized form is contained in
// a normalized OCR line (exact phrase) OR its similarity to a line is >= the
// conservative threshold. Per-line so a relic name does not bleed across lines.
function nameMatchesText(name, lines) {
  const normalizedName = normalizeText(name);
  if (!normalizedName) return false;
  for (const line of lines) {
    if (containsNormalizedPhrase(line, name)) return true;
    if (similarity(normalizedName, line) >= RELIC_NAME_SIMILARITY) return true;
  }
  return false;
}

// matchRelicOcrNames(ocrText) — ordered array of canonical relic display names
// found in the full OCR text. De-duplicated, first-seen order preserved, canonical
// (the prior/db name, not the OCR text). Returns [] on empty/garbage input.
function matchRelicOcrNames(ocrText) {
  const text = String(ocrText || "");
  if (!normalizeText(text)) return [];
  const lines = text
    .split(/\r?\n/g)
    .map((line) => normalizeText(line))
    .filter(Boolean);
  if (!lines.length) return [];

  const matched = [];
  const seen = new Set();
  for (const name of buildVocabulary()) {
    const key = normalizeText(name);
    if (seen.has(key)) continue;
    if (nameMatchesText(name, lines)) {
      seen.add(key);
      matched.push(name);
    }
  }
  return matched;
}

// relicPoolNamesPresent(ocrText, pool) — count how many matched relic names belong
// to a given ancientPools value (e.g. "tanx"). This is the pool-anchor signal the
// router keys on. Fail-safe: unknown pool / missing data → 0.
function relicPoolNamesPresent(ocrText, pool) {
  const target = String(pool || "").trim().toLowerCase();
  if (!target) return 0;
  const matched = matchRelicOcrNames(ocrText);
  if (!matched.length) return 0;
  const priorByName = new Map();
  for (const prior of loadPriors()) {
    if (prior && prior.name) priorByName.set(normalizeText(prior.name), prior);
  }
  let count = 0;
  for (const name of matched) {
    const prior = priorByName.get(normalizeText(name));
    const pools = asArray(prior?.ancientPools).map((p) => String(p || "").toLowerCase());
    if (pools.includes(target)) count += 1;
  }
  return count;
}

// listAncientPools — distinct ancientPools values across all priors (fail-safe []).
function listAncientPools() {
  const pools = new Set();
  for (const prior of loadPriors()) {
    for (const p of asArray(prior?.ancientPools)) {
      const v = String(p || "").trim().toLowerCase();
      if (v) pools.add(v);
    }
  }
  return [...pools];
}

function invalidateRelicOcrCache() {
  cachedPriors = null;
}

module.exports = {
  matchRelicOcrNames,
  relicPoolNamesPresent,
  listAncientPools,
  invalidateRelicOcrCache
};
