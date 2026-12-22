const path = require("node:path");
const { getCardIndex } = require("./card-db");
const { hasGameText } = require("./text-signals");
const { ocrPngBuffer, mergeOcrResults } = require("./ocr");
const { computeRewardCardSlots } = require("./reward-layout");
const {
  compactUnique,
  containsNormalizedPhrase,
  normalizeText,
  similarity,
  wordsFromText
} = require("./text-utils");
const {
  NEAR_EXACT_SIMILARITY,
  TITLE_SIMILARITY_THRESHOLD
} = require("./analyzer-constants");

function isNonRewardCardCandidate(card) {
  const normalizedName = normalizeText(card.name);
  if (!normalizedName) return true;
  if (normalizedName === "debris" || normalizedName === "the spire") return true;
  if ((card.tags || []).includes("basic")) return true;
  if (!hasGameText(card) && !String(card.summary || "").trim() && (!card.type || card.class === "Unknown")) return true;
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
    for (let index = 0; index < lineWords.length; index += 1) {
      for (const width of [nameWords.length, nameWords.length + 1]) {
        const phrase = lineWords.slice(index, index + width).join(" ");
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

function matchRewardOcrSlot(slot = {}) {
  const titleText = String(slot.titleText || slot.title || "");
  if (!normalizeText(titleText)) return null;

  const bodyText = String(slot.bodyText || slot.body || "");
  // FND-01: сузить кандидатов n-gram-индексом вместо O(n)-скана всех карт.
  // fragments — title + его строки (тот же вход, что потребляет titleSimilarity).
  // Тело .filter/.map/.sort ниже скопировано ДОСЛОВНО — индекс только фильтрует.
  const fragments = [titleText, ...titleText.split(/\r?\n/g)];
  const best = getCardIndex().candidates(fragments)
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
    })[0];

  if (!best) return null;
  return {
    ...best.card,
    confidence: Math.max(70, best.confidence),
    matchSource: "title_crop",
    source: "title_crop",
    slotIndex: Number.isFinite(Number(slot.slotIndex)) ? Number(slot.slotIndex) : null,
    matchedText: titleText,
    cropRects: slot.cropRects || null,
    rewardPosition: Number.isFinite(Number(slot.slotIndex)) ? Number(slot.slotIndex) : 99
  };
}

function matchRewardOcrSlots(rewardOcr = {}) {
  const matches = (rewardOcr.slots || [])
    .map(matchRewardOcrSlot)
    .filter(Boolean)
    .sort((a, b) => {
      const left = Number.isFinite(Number(a.slotIndex)) ? Number(a.slotIndex) : 99;
      const right = Number.isFinite(Number(b.slotIndex)) ? Number(b.slotIndex) : 99;
      return left - right || b.confidence - a.confidence;
    });
  return compactUnique(matches, (card) => card.slotIndex ?? card.name);
}

function cropPngBuffer(pngBuffer, rect, { nativeImage } = {}) {
  if (!nativeImage) {
    throw new Error("nativeImage is required for reward crop OCR.");
  }
  const image = nativeImage.createFromBuffer(pngBuffer);
  if (!image || image.isEmpty()) throw new Error("Cannot crop an empty game capture.");
  return image.crop(rect).toPNG();
}

function imageSizeFromPng(pngBuffer, { nativeImage } = {}) {
  if (!nativeImage) {
    throw new Error("nativeImage is required for reward crop OCR.");
  }
  const image = nativeImage.createFromBuffer(pngBuffer);
  if (!image || image.isEmpty()) throw new Error("Cannot read size from an empty game capture.");
  return image.getSize();
}

function offsetOcrResult(ocr, rect, engineLabel) {
  return {
    ...ocr,
    text: ocr.text || "",
    lines: (ocr.lines || []).map((line) => ({
      ...line,
      left: Number(line.left || 0) + rect.x,
      top: Number(line.top || 0) + rect.y,
      engine: line.engine || engineLabel
    })),
    words: (ocr.words || []).map((word) => ({
      ...word,
      left: Number(word.left || 0) + rect.x,
      top: Number(word.top || 0) + rect.y
    })),
    engine: engineLabel
  };
}

async function ocrCrop(pngBuffer, rect, options, label, psm) {
  const crop = cropPngBuffer(pngBuffer, rect, options);
  const captureDir = options.captureDir
    ? path.join(options.captureDir, "reward-crops", label)
    : undefined;
  const ocr = await ocrPngBuffer(crop, {
    captureDir,
    psm,
    extraPsmModes: options.extraPsmModes || [],
    timeoutMs: options.timeoutMs || 9000,
    visionTimeoutMs: options.visionTimeoutMs || options.timeoutMs || 9000,
    vision: options.vision,
    language: options.language
  });
  return offsetOcrResult(ocr, rect, `reward-${label}`);
}

async function ocrRewardCards(pngBuffer, options = {}) {
  const size = options.imageSize || imageSizeFromPng(pngBuffer, options);
  const layoutSlots = options.slots || computeRewardCardSlots(size);
  const slots = [];
  const ocrResults = [];

  for (const slot of layoutSlots) {
    const title = await ocrCrop(pngBuffer, slot.titleCrop, options, `slot-${slot.slotIndex}-title`, 7);
    const body = await ocrCrop(pngBuffer, slot.bodyCrop, options, `slot-${slot.slotIndex}-body`, 6);
    const slotResult = {
      slotIndex: slot.slotIndex,
      titleText: title.text,
      bodyText: body.text,
      confidence: Math.round((Number(title.confidence || 0) * 1.4 + Number(body.confidence || 0)) / 2.4),
      cropRects: {
        title: slot.titleCrop,
        body: slot.bodyCrop,
        type: slot.typeCrop,
        card: slot.cardCrop
      },
      titleOcr: title,
      bodyOcr: body
    };
    slotResult.candidates = matchRewardOcrSlots({ slots: [slotResult] }).map((card) => ({
      id: card.id,
      name: card.name,
      confidence: card.confidence,
      source: card.source
    }));
    slots.push(slotResult);
    ocrResults.push(title, body);
  }

  return {
    source: "reward-crops",
    slots,
    ...mergeOcrResults(ocrResults)
  };
}

module.exports = {
  computeRewardCardSlots,
  cropPngBuffer,
  matchRewardOcrSlot,
  matchRewardOcrSlots,
  ocrRewardCards
};
