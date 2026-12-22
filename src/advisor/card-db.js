const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { normalizeText } = require("./ocr-match/text-match");
const { buildCardIndex } = require("./ocr-match/card-index");
const { effectTags } = require("./text-signals");
const { descriptionsMtime, localDescriptions } = require("./local-data");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const CURATED_PATH = path.join(PROJECT_ROOT, "data", "cards.json");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-card-db.json");
const AUTO_PRIORS_PATH = path.join(PROJECT_ROOT, "data", "auto-card-priors.json");
const PRIORS_PATH = path.join(PROJECT_ROOT, "data", "card-priors.json");

function readJson(filePath, fallback) {
  return readJsonSafe(filePath, { fallback, label: "card-db", once: true });
}

// normalizeCardName был байт-в-байт normalizeText — теперь единый источник в ocr-match (FND-02).
const normalizeCardName = normalizeText;

function normalizeId(id) {
  const value = String(id || "").trim();
  if (!value) return null;
  return value.startsWith("CARD.") ? value : `CARD.${value}`;
}

function tagsFromPrior(prior = {}) {
  return [
    ...(prior.roles || []),
    ...(prior.archetypes || [])
  ];
}

function mergeCard(base = {}, next = {}) {
  const tags = [
    ...(base.tags || []),
    ...(base.mechanicTags || []),
    ...(next.tags || []),
    ...(next.mechanicTags || []),
    ...tagsFromPrior(next),
    // Additive effect-type tags derived from templated {Token:...} descriptions
    // (P1c). The [...new Set(tags)] dedup below means re-deriving tags already
    // present via priors adds nothing — golden-neutral for current fixtures.
    ...effectTags(next.effectTags || next.description ? next : base)
  ];

  return {
    ...base,
    ...next,
    id: normalizeId(next.id || base.id),
    name: next.name || base.name,
    class: next.class || base.class || "Unknown",
    tags: [...new Set(tags)].filter(Boolean),
    mechanicTags: [...new Set([...(base.mechanicTags || []), ...(next.mechanicTags || [])])],
    sourceRefs: next.sourceRefs || base.sourceRefs || [],
    priorConfidence: next.confidence ?? base.priorConfidence ?? null,
    priorSource: next.priorSource
      || ((next.sourceRefs || []).some((ref) => String(ref).includes("curated")) ? "curated" : base.priorSource)
  };
}

function loadCards() {
  const generated = readJson(GENERATED_PATH, { cards: [] });
  const autoPriors = readJson(AUTO_PRIORS_PATH, { cards: [] });
  const curated = readJson(CURATED_PATH, []);
  const priors = readJson(PRIORS_PATH, []);
  const cardsByKey = new Map();

  // Texts for OCR matching, if they were built on this Mac (npm run data:local).
  const texts = localDescriptions().cards || {};
  for (const card of generated.cards || []) {
    const key = normalizeCardName(card.name);
    if (!key) continue;
    const description = texts[String(card.id || "").replace(/^CARD\./, "")];
    cardsByKey.set(key, mergeCard(cardsByKey.get(key), description ? { ...card, description } : card));
  }

  for (const card of autoPriors.cards || []) {
    const key = normalizeCardName(card.name);
    if (!key) continue;
    cardsByKey.set(key, mergeCard(cardsByKey.get(key), card));
  }

  for (const card of curated) {
    const key = normalizeCardName(card.name);
    if (!key) continue;
    cardsByKey.set(key, mergeCard(cardsByKey.get(key), card));
  }

  for (const prior of priors) {
    const key = normalizeCardName(prior.name);
    if (!key) continue;
    cardsByKey.set(key, mergeCard(cardsByKey.get(key), prior));
  }

  // Ключ Map — уже normalizeCardName(name): сортируем по нему, без нормализации в каждом сравнении.
  // Intl.Collator() — тот же порядок, что String#localeCompare без аргументов.
  const collate = new Intl.Collator().compare;
  return [...cardsByKey.entries()].sort((a, b) => collate(a[0], b[0])).map((entry) => entry[1]);
}

let cachedCards = null;
let cachedByName = null;
let cachedCardIndex = null;
let cachedMtime = 0;

function getDataFileMtime() {
  const files = [CURATED_PATH, GENERATED_PATH, AUTO_PRIORS_PATH, PRIORS_PATH];
  let latest = descriptionsMtime();
  for (const f of files) {
    try {
      const stat = fs.statSync(f);
      if (stat.mtimeMs > latest) latest = stat.mtimeMs;
    } catch {
      // file may not exist yet
    }
  }
  return latest;
}

function getAllCards() {
  const currentMtime = getDataFileMtime();
  if (!cachedCards || currentMtime > cachedMtime) {
    cachedCards = loadCards();
    cachedByName = null;
    cachedCardIndex = null; // данные обновились — индекс перестраивается лениво
    cachedMtime = currentMtime;
  }
  return cachedCards;
}

// N-gram candidate-index (FND-01), построенный рядом с card-cache и
// инвалидируемый вместе с ним (mtime-механизм — иначе индекс устареет при
// обновлении data-файлов). Возвращает { candidates(fragments) }.
function getCardIndex() {
  const cards = getAllCards(); // гарантирует свежий cache + сброс индекса при изменении данных
  if (!cachedCardIndex) {
    cachedCardIndex = buildCardIndex(cards, { normalize: normalizeCardName });
  }
  return cachedCardIndex;
}

function invalidateCardCache() {
  cachedCards = null;
  cachedByName = null;
  cachedCardIndex = null;
  cachedMtime = 0;
}

// Поиск по имени — Map по нормализованному имени (первое совпадение в порядке getAllCards, как find).
function findCardByName(name) {
  const normalized = normalizeCardName(name);
  const cards = getAllCards();
  if (!cachedByName) {
    cachedByName = new Map();
    for (const card of cards) {
      const key = normalizeCardName(card.name);
      if (!cachedByName.has(key)) cachedByName.set(key, card);
    }
  }
  return cachedByName.get(normalized) || null;
}

module.exports = {
  findCardByName,
  getAllCards,
  getCardIndex,
  invalidateCardCache,
  normalizeCardName
};
