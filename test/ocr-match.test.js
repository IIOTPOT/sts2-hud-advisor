const { test } = require("node:test");
const assert = require("node:assert/strict");

const ocrMatch = require("../src/advisor/ocr-match");
const {
  normalizeText,
  similarity,
  levenshtein,
  wordsFromText,
  containsNormalizedPhrase,
  compactUnique
} = ocrMatch;

test("barrel re-exports shared text-match API", () => {
  assert.equal(typeof ocrMatch.normalizeText, "function");
  assert.equal(typeof ocrMatch.similarity, "function");
  assert.equal(typeof ocrMatch.levenshtein, "function");
  assert.equal(typeof ocrMatch.wordsFromText, "function");
  assert.equal(typeof ocrMatch.containsNormalizedPhrase, "function");
  assert.equal(typeof ocrMatch.compactUnique, "function");
});

test("normalizeText strips apostrophes (both quote glyphs)", () => {
  assert.equal(normalizeText("D’ark"), "dark");
  assert.equal(normalizeText("D'ark"), "dark");
  // Trailing `+` is stripped only when it is the literal last char; a trailing
  // space after `+` defeats the /\++$/ anchor, so `+` survives as a token char.
  assert.equal(normalizeText("D'ark+"), "dark");
  assert.equal(normalizeText("D'ark + "), "dark +");
});

test("normalizeText drops trailing plus and collapses whitespace", () => {
  assert.equal(normalizeText("Strike+"), "strike");
  assert.equal(normalizeText("Strike++"), "strike");
  assert.equal(normalizeText("  Defend   Now  "), "defend now");
});

test("normalizeText replaces disallowed punctuation with space, keeps ! and +", () => {
  assert.equal(normalizeText("Body Slam!"), "body slam!");
  assert.equal(normalizeText("Fire & Ice"), "fire ice");
  assert.equal(normalizeText("Inflame: 2"), "inflame 2");
  assert.equal(normalizeText(null), "");
  assert.equal(normalizeText(undefined), "");
});

test("wordsFromText tokenizes, strips trailing !/+, drops <2-char tokens", () => {
  assert.deepEqual(wordsFromText("Body Slam!"), ["body", "slam"]);
  assert.deepEqual(wordsFromText("A big strike+"), ["big", "strike"]);
  assert.deepEqual(wordsFromText(""), []);
});

test("levenshtein normalizes inputs before distance", () => {
  assert.equal(levenshtein("Strike", "strike"), 0);
  assert.equal(levenshtein("Strike+", "Strike"), 0);
  assert.equal(levenshtein("strike", "strikes"), 1);
  assert.equal(levenshtein("", "abc"), 3);
  assert.equal(levenshtein("abc", ""), 3);
});

test("similarity returns 1 for normalized-equal, fractional otherwise", () => {
  assert.equal(similarity("Strike", "strike"), 1);
  assert.equal(similarity("strike", "strikes"), 1 - 1 / 7);
  assert.equal(similarity("", ""), 1);
});

test("containsNormalizedPhrase matches whole-word phrase with boundaries", () => {
  assert.equal(containsNormalizedPhrase("pick up Body Slam now", "body slam"), true);
  assert.equal(containsNormalizedPhrase("bodyslam", "body slam"), false);
  assert.equal(containsNormalizedPhrase("anything", ""), false);
});

test("compactUnique dedupes by key preserving first occurrence", () => {
  assert.deepEqual(compactUnique([1, 1, 2, 3, 2]), [1, 2, 3]);
  assert.deepEqual(
    compactUnique([{ id: "a" }, { id: "a" }, { id: "b" }], (x) => x.id).map((x) => x.id),
    ["a", "b"]
  );
});
