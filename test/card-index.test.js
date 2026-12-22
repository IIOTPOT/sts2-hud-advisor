const { test } = require("node:test");
const assert = require("node:assert/strict");

const { getAllCards } = require("../src/advisor/card-db");
const { buildCardIndex } = require("../src/advisor/ocr-match/card-index");
const {
  normalizeText,
  containsNormalizedPhrase,
  similarity,
  wordsFromText
} = require("../src/advisor/ocr-match");
const {
  NEAR_EXACT_SIMILARITY,
  TITLE_SIMILARITY_THRESHOLD
} = require("../src/advisor/analyzer-constants");

const cards = getAllCards();
const index = buildCardIndex(cards, { normalize: normalizeText });

// --- Oracle scoring (DOSLOVNO copied from reward-ocr.js:17-90) ---------------
// The candidate-filter must not change results, so the same scoring runs on the
// full scan (oracle) and on the filtered candidate-set. Any divergence here is a
// recall/scoring drift and fails deepStrictEqual below.

function isNonRewardCardCandidate(card) {
  const normalizedName = normalizeText(card.name);
  if (!normalizedName) return true;
  if (normalizedName === "debris" || normalizedName === "the spire") return true;
  if ((card.tags || []).includes("basic")) return true;
  if (!String(card.description || card.summary || "").trim() && (!card.type || card.class === "Unknown")) return true;
  return false;
}

function titleSimilarity(cardName, titleText) {
  const normalizedTitle = normalizeText(titleText);
  if (!normalizedTitle) return 0;
  const normalizedName = normalizeText(cardName);
  if (containsNormalizedPhrase(normalizedTitle, normalizedName)) return 1;

  const titleLines = String(titleText || "")
    .split(/\r?\n/g)
    .map((line) => normalizeText(line))
    .filter(Boolean);
  const nameWords = wordsFromText(cardName);
  let best = 0;

  for (const line of titleLines.length ? titleLines : [normalizedTitle]) {
    best = Math.max(best, similarity(normalizedName, line));
    const lineWords = wordsFromText(line);
    for (let idx = 0; idx < lineWords.length; idx += 1) {
      for (const width of [nameWords.length, nameWords.length + 1]) {
        const phrase = lineWords.slice(idx, idx + width).join(" ");
        if (phrase) best = Math.max(best, similarity(normalizedName, phrase));
      }
    }
  }

  return best;
}

function descriptionWords(card) {
  return wordsFromText(String(card.description || card.summary || "").replace(/\{([^}:]+)(?::[^}]+)?\}/g, " $1 "));
}

function bodyDescriptionBoost(card, bodyText) {
  const bodyWords = new Set(wordsFromText(bodyText));
  if (!bodyWords.size) return 0;
  const usefulWords = descriptionWords(card)
    .filter((word) => word.length >= 4)
    .filter((word) => !["damage", "block", "gain", "deal", "card", "turn", "your"].includes(word));
  if (!usefulWords.length) return 0;
  const matches = usefulWords.filter((word) => bodyWords.has(word)).length;
  return Math.min(6, matches * 2);
}

// Identity-preserving scoring over an arbitrary card iterable. Mirrors the
// reward-ocr.js:73-90 filter/map/sort body byte-for-byte (only the source of
// iteration differs between oracle and index).
function scoreOver(cardIterable, titleText, bodyText) {
  return cardIterable
    .filter((card) => !isNonRewardCardCandidate(card))
    .map((card) => {
      const score = titleSimilarity(card.name, titleText);
      if (score < TITLE_SIMILARITY_THRESHOLD) return null;
      const exact = score >= NEAR_EXACT_SIMILARITY || containsNormalizedPhrase(titleText, card.name);
      return {
        card,
        score,
        confidence: Math.min(99, Math.round(score * 100) + bodyDescriptionBoost(card, bodyText) + (exact ? 4 : 0))
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      return b.confidence - a.confidence
        || b.score - a.score
        || String(a.card.name).localeCompare(String(b.card.name));
    });
}

function projectMatch(entry) {
  return entry ? { name: entry.card.name, score: entry.score, confidence: entry.confidence } : null;
}

// Representative OCR inputs: exact names, OCR-distorted titles, short names,
// multi-word names, and noise. Fragments feed the candidate index.
const OCR_INPUTS = [
  { title: "Strike", body: "Deal 6 damage." },
  { title: "Defend", body: "Gain 5 block." },
  { title: "Body Slam", body: "Deal damage equal to your block." },
  { title: "Bocly Slam", body: "Deal damage equal to your block." },
  { title: "Inflame", body: "Gain 2 strength." },
  { title: "Iron Wave", body: "Deal damage and gain block." },
  { title: "Bash", body: "Deal damage. Apply vulnerable." },
  { title: cards[10] ? cards[10].name : "Strike", body: cards[10] ? String(cards[10].description || "") : "" },
  { title: cards[200] ? cards[200].name : "Defend", body: cards[200] ? String(cards[200].description || "") : "" },
  { title: cards[Math.floor(cards.length / 2)].name, body: "" },
  { title: "Zzqxv noise", body: "no card here" }
];

test("per-card recall: candidates([card.name]) contains the card itself", () => {
  for (const card of cards) {
    const candidateSet = index.candidates([card.name]);
    const found = candidateSet.some((c) => c === card || c.name === card.name);
    assert.ok(found, `recall miss for card "${card.name}"`);
  }
});

test("empty-set fallback returns the full card list", () => {
  // A fragment that shares no trigram and no exact phrase still yields a
  // non-empty candidate set (full scan) — guarding recall=100%.
  const candidateSet = index.candidates([""]);
  assert.equal(candidateSet.length, cards.length);
});

test("oracle-equivalence (D-07): index candidate-set yields identical scoring to full scan", () => {
  for (const input of OCR_INPUTS) {
    const fragments = [input.title, ...String(input.title).split(/\r?\n/g)];

    const scanResult = scoreOver(cards, input.title, input.body).map(projectMatch);
    const candidateSet = index.candidates(fragments);
    const indexResult = scoreOver(candidateSet, input.title, input.body).map(projectMatch);

    assert.deepStrictEqual(
      indexResult,
      scanResult,
      `index/scan divergence for title="${input.title}"`
    );
  }
});

test("oracle-equivalence (D-07): top match identical for every OCR input", () => {
  for (const input of OCR_INPUTS) {
    const fragments = [input.title, ...String(input.title).split(/\r?\n/g)];

    const scanTop = projectMatch(scoreOver(cards, input.title, input.body)[0]);
    const candidateSet = index.candidates(fragments);
    const indexTop = projectMatch(scoreOver(candidateSet, input.title, input.body)[0]);

    assert.deepStrictEqual(indexTop, scanTop, `top-match divergence for title="${input.title}"`);
  }
});

test("perf ratio (D-08): indexed median < scan median (warmed, hrtime)", () => {
  const WARMUP = 20;
  const ITERATIONS = 60;

  const median = (samples) => {
    const sorted = samples.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return sorted[Math.floor(sorted.length / 2)];
  };

  const runScan = (input) => scoreOver(cards, input.title, input.body);
  const runIndexed = (input) => {
    const fragments = [input.title, ...String(input.title).split(/\r?\n/g)];
    return scoreOver(index.candidates(fragments), input.title, input.body);
  };

  // Warmup both paths (JIT) — Pitfall 3.
  for (let i = 0; i < WARMUP; i += 1) {
    for (const input of OCR_INPUTS) {
      runScan(input);
      runIndexed(input);
    }
  }

  const scanSamples = [];
  const indexedSamples = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    for (const input of OCR_INPUTS) {
      const t0 = process.hrtime.bigint();
      runScan(input);
      const t1 = process.hrtime.bigint();
      runIndexed(input);
      const t2 = process.hrtime.bigint();
      scanSamples.push(t1 - t0);
      indexedSamples.push(t2 - t1);
    }
  }

  const scanMedian = median(scanSamples);
  const indexedMedian = median(indexedSamples);

  // Ratio assertion only — no absolute-ms literal (Pitfall 3).
  assert.ok(
    indexedMedian < scanMedian,
    `expected indexed median (${indexedMedian}ns) < scan median (${scanMedian}ns)`
  );
});
