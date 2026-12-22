function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\++$/g, "")
    .replace(/[^a-z0-9!+ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wordsFromText(value) {
  return normalizeText(value)
    .split(" ")
    .map((word) => word.replace(/[!+]+$/g, ""))
    .filter((word) => word.length >= 2);
}

function containsNormalizedPhrase(text, phrase) {
  const normalizedText = ` ${normalizeText(text)} `;
  const normalizedPhrase = normalizeText(phrase);
  if (!normalizedPhrase) return false;
  return normalizedText.includes(` ${normalizedPhrase} `);
}

function levenshtein(a, b) {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (left === right) return 0;
  if (!left) return right.length;
  if (!right) return left.length;

  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = Array.from({ length: right.length + 1 }, () => 0);

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + cost
      );
    }
    for (let j = 0; j <= right.length; j += 1) previous[j] = current[j];
  }

  return previous[right.length];
}

function similarity(a, b) {
  const maxLength = Math.max(normalizeText(a).length, normalizeText(b).length, 1);
  return 1 - levenshtein(a, b) / maxLength;
}

function compactUnique(items, keyFn = (item) => item) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

module.exports = {
  compactUnique,
  containsNormalizedPhrase,
  levenshtein,
  normalizeText,
  similarity,
  wordsFromText
};
