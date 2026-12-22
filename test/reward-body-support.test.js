// quick-260608-o8m — narrow 3-condition reward suppression + confidence gate.
//
// These tests lock the EXACT suppression predicate so it cannot regress into the
// prior over-suppressing "blanket require body support" gate:
//
//   DROP a reward match in the fallback ONLY when ALL THREE hold:
//     (1) NOT body-supported (card effect/description text not genuinely on screen), AND
//     (2) WEAK full-title match (bestTitleSimilarity < TITLE_SIMILARITY_THRESHOLD —
//         i.e. NOT a strong full-title match), AND
//     (3) the card is present in state.deck.
//   Any one of (1)/(2)/(3) FALSE => KEEP.
//
// DROP-case:    Dagger Throw (Silent deck card) surfaces via a weak "throw" title-word,
//               full title NOT on screen, NO Dagger-Throw body (no draw/discard) on screen,
//               and it IS in state.deck -> all three hold -> suppressed.
// KEEP-control: Tremble matched by a STRONG full title ("rremble"), body "Apply Vulnerable"
//               ABSENT, and NOT in deck -> condition (2) and (3) false -> the 3-way AND
//               does not hold -> Tremble STILL surfaced. This is the Tremble-safe boundary.

require("./helpers/local-data");
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { analyzeScreen, detectRewardCards } = require("../src/advisor/analyzer");
const { getAllCards } = require("../src/advisor/card-db");

// fakeOcr — same OCR-input shape as scripts/generate-golden-fixtures.js fakeOcr.
function fakeOcr(text, confidence = 90) {
  return {
    text,
    confidence,
    lines: text.split(/\r?\n/).map((line, index) => ({
      text: line,
      conf: confidence,
      top: index * 24,
      left: 0
    })),
    words: []
  };
}

// --- Sanity: the offered-card bodies used in the DROP fixture share NO draw/discard
//     clause with Dagger Throw. This proves the suppression is genuine (not an accident
//     of clause overlap that would have body-supported Dagger Throw). ---
test("DROP fixture: offered-card bodies contain NO draw/discard clauses (clause-distinct from Dagger Throw)", () => {
  const cards = getAllCards();
  const dagger = cards.find((c) => c.name === "Dagger Throw");
  assert.ok(dagger, "Dagger Throw must exist in card-db");
  // Dagger Throw's description is the source of the draw/discard clauses we must avoid.
  assert.match(dagger.description, /draw/i, "Dagger Throw has a draw clause");
  assert.match(dagger.description, /discard/i, "Dagger Throw has a discard clause");

  // Deviation from plan: the plan suggested Ricochet/Astral Pulse, but their "Deal X damage"
  // clause overlaps Dagger Throw's first clause and would partially body-support it. We use
  // Burst / Inflame / Footwork — whose bodies share NO clause (no deal/damage/draw/discard)
  // with Dagger Throw at all — so the suppression is provably genuine.
  const offeredBodies = [
    "The following Skill happens twice.", // Burst
    "Gain 2 Strength.", // Inflame
    "Gain 1 Dexterity." // Footwork
  ].join(" ");
  assert.doesNotMatch(offeredBodies, /\bdraw\b/i, "offered bodies must NOT contain a draw clause");
  assert.doesNotMatch(offeredBodies, /\bdiscard\b/i, "offered bodies must NOT contain a discard clause");
  assert.doesNotMatch(offeredBodies, /\bdamage\b/i, "offered bodies must NOT contain a damage clause (Dagger Throw's generic clause)");
});

// Shared DROP-case OCR: garbled/absent offered titles, offered bodies on screen, a weak
// "throw" title-word that drags Dagger Throw in via the fallback, NO Dagger-Throw body
// (no deal/damage/draw/discard clause on screen).
const DROP_TEXT = [
  "Choose a Card",
  "xx throw xx",
  "The following Skill happens twice.",
  "Gain 2 Strength.",
  "Gain 1 Dexterity.",
  "Skip"
].join("\n");

const SILENT_DECK_WITH_DAGGER = {
  character: "Silent",
  act: 1,
  floor: 12,
  hp: 47,
  maxHp: 70,
  deck: ["Strike", "Strike", "Strike", "Dagger Throw", "Survivor", "Neutralize", "Deflect"],
  relics: []
};

test("DROP: deck card (Dagger Throw) matched by weak title-fragment with no body support is suppressed", () => {
  const ocr = fakeOcr(DROP_TEXT, 55);

  // detectRewardCards WITH the deck passed must not surface Dagger Throw.
  const detectedWithDeck = detectRewardCards(ocr.text, ocr.lines, SILENT_DECK_WITH_DAGGER.deck)
    .map((card) => card.name);
  assert.ok(
    !detectedWithDeck.includes("Dagger Throw"),
    `detectRewardCards(deck) must suppress Dagger Throw; got ${JSON.stringify(detectedWithDeck)}`
  );

  // analyzeScreen on the same input must NOT confidently recommend Dagger Throw.
  const result = analyzeScreen({ fullOcr: ocr, state: SILENT_DECK_WITH_DAGGER });
  const names = result.detectedCards.map((card) => card.name);
  assert.ok(
    !names.includes("Dagger Throw"),
    `analyzeScreen must not surface Dagger Throw; got ${JSON.stringify(names)}`
  );

  // A confident Dagger Throw pick is NOT acceptable. Either the body-supported offers are
  // surfaced, or the advisor returns an honest low-confidence result (pick === null).
  assert.notEqual(result.advice.pick, "Dagger Throw", "must never confidently pick Dagger Throw");
  const offered = ["Burst", "Inflame", "Footwork"];
  const supportedSurfaced = offered.filter((name) => names.includes(name)).length >= 2;
  if (!supportedSurfaced) {
    assert.equal(result.advice.pick, null, "with <2 supported offers, advice must be low-confidence (pick null)");
    assert.match(
      `${result.advice.recommendation} ${result.advice.detail}`,
      /уверенност|повтори|hotkey|Ctrl/i,
      "low-confidence advice should mention низкая уверенность / повтори hotkey"
    );
  }
});

test("DROP: the chosen offered-card body lines carry no draw/discard/damage clause (suppression is genuine)", () => {
  // Strip the weak title-word line so the assertion targets the offered BODY lines only.
  const bodyLines = DROP_TEXT
    .split("\n")
    .filter((line) => !/throw/i.test(line))
    .join("\n");
  assert.doesNotMatch(bodyLines, /\bdraw\b/i, "DROP body lines must not contain a draw clause");
  assert.doesNotMatch(bodyLines, /\bdiscard\b/i, "DROP body lines must not contain a discard clause");
  assert.doesNotMatch(bodyLines, /\bdamage\b/i, "DROP body lines must not contain a damage clause (Dagger Throw's generic clause)");
});

test("KEEP: strong full-title offered card (Tremble) with body absent and NOT in deck is still surfaced", () => {
  // Tremble's body is "Apply Vulnerable." — deliberately ABSENT from this OCR. The title
  // is a strong full-title garble "rremble" (similarity ~0.86 >= TITLE_SIMILARITY_THRESHOLD).
  const text = [
    "Choose a Card",
    "rremble",
    "Skip"
  ].join("\n");
  const ocr = fakeOcr(text, 59);

  // Deck does NOT contain Tremble.
  const deckWithoutTremble = ["Strike", "Strike", "Defend", "Bash", "Anger"];

  const detected = detectRewardCards(ocr.text, ocr.lines, deckWithoutTremble).map((card) => card.name);
  assert.ok(
    detected.includes("Tremble"),
    `Tremble (strong full-title, body absent, not in deck) must NOT be suppressed; got ${JSON.stringify(detected)}`
  );

  const result = analyzeScreen({
    fullOcr: ocr,
    state: { character: "Ironclad", act: 1, deck: deckWithoutTremble, relics: [] }
  });
  const names = result.detectedCards.map((card) => card.name);
  assert.ok(names.includes("Tremble"), `analyzeScreen must still surface Tremble; got ${JSON.stringify(names)}`);
});

test("KEEP: a strong full-title match is never dropped regardless of deck membership", () => {
  // Same strong full-title Tremble token, but now Tremble IS in the deck. Condition (2)
  // (weak title) is FALSE because the full title is strong => the 3-way AND cannot hold
  // => Tremble is STILL kept. This locks "strong full-title is never dropped".
  const text = [
    "Choose a Card",
    "rremble",
    "Skip"
  ].join("\n");
  const ocr = fakeOcr(text, 59);
  const deckWithTremble = ["Strike", "Strike", "Defend", "Tremble", "Anger"];

  const detected = detectRewardCards(ocr.text, ocr.lines, deckWithTremble).map((card) => card.name);
  assert.ok(
    detected.includes("Tremble"),
    `strong full-title Tremble must be kept even when in deck; got ${JSON.stringify(detected)}`
  );
});

// Снимок сделан на v0.103. В v0.111.1 карту Follow Through удалили из игры,
// поэтому её больше нет в базе и она не может быть распознана; остальные две карты
// и уверенный пик должны сохраниться.
test("clean-repro contract: real clean-capture OCR still yields Predator / Prepared confident pick (Follow Through removed in v0.111.1)", () => {
  const fixture = require("./fixtures/card-reward-clean-repro.json");
  const result = analyzeScreen(fixture.ocrInput);
  assert.equal(result.screenType, "card_reward");
  const names = result.detectedCards.map((card) => card.name);
  assert.ok(!names.includes("Follow Through"), "Follow Through is not in the v0.111.1 card pool");
  for (const expected of ["Predator", "Prepared"]) {
    assert.ok(names.includes(expected), `${expected} must be detected on the clean repro; got ${JSON.stringify(names)}`);
  }
  assert.notEqual(result.advice.pick, null, "clean repro must produce a confident (non-null) pick");
});
