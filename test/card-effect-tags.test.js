const { test } = require("node:test");
const assert = require("node:assert/strict");
const { deriveEffectTags } = require("../src/advisor/card-effect-tags");

// P1c: deriveEffectTags maps EXACT {Token:...} names from the committed template
// descriptions to the scorer's closed effect-type vocabulary. Substring matching is
// FORBIDDEN (over-tags composites). Russian comments, English card/token names per CLAUDE.md.
// Order is not asserted — sets compared via sorted equality.

function sameSet(actual, expected, label) {
  assert.deepEqual([...actual].sort(), [...expected].sort(), label);
}

// (1) Базовые ресурсные токены -> ровно один tag.
test("P1c: Damage token -> [damage]", () => {
  sameSet(deriveEffectTags("Deal {Damage:diff()} damage"), ["damage"]);
});

test("P1c: Block token -> [block]; literal prose 'Draw 2' must NOT add draw", () => {
  sameSet(deriveEffectTags("Gain {Block:diff()} Block. Draw 2 cards."), ["block"]);
});

test("P1c: Cards token -> [draw] (token-driven only)", () => {
  sameSet(deriveEffectTags("Draw {Cards:diff()} cards."), ["draw"]);
});

test("P1c: Energy token -> [energy]", () => {
  sameSet(deriveEffectTags("Gain {Energy:diff()} energy."), ["energy"]);
});

// (2) Status-power токены -> их СПЕЦИФИЧНЫЙ статус (никогда generic 'power').
test("P1c: VulnerablePower -> [vulnerable]", () => {
  sameSet(deriveEffectTags("Apply {VulnerablePower:diff()} Vulnerable"), ["vulnerable"]);
});

test("P1c: WeakPower -> [weak]", () => {
  sameSet(deriveEffectTags("Apply {WeakPower:diff()} Weak"), ["weak"]);
});

test("P1c: StrengthPower -> [strength, scaling]", () => {
  sameSet(deriveEffectTags("Gain {StrengthPower:diff()} Strength"), ["strength", "scaling"]);
});

test("P1c: DexterityPower -> [dexterity, scaling]", () => {
  sameSet(deriveEffectTags("Gain {DexterityPower:diff()} Dexterity"), ["dexterity", "scaling"]);
});

test("P1c: FocusPower -> [scaling]; CalculatedFocus -> [scaling]", () => {
  sameSet(deriveEffectTags("Gain {FocusPower:diff()} Focus"), ["scaling"]);
  sameSet(deriveEffectTags("Gain {CalculatedFocus:diff()} Focus"), ["scaling"]);
});

test("P1c: PoisonPower -> [poison]", () => {
  sameSet(deriveEffectTags("Apply {PoisonPower:diff()} Poison"), ["poison"]);
});

// (3) Прочие effect-токены.
test("P1c: Summon / Stars / StarsPerTurn / Forge", () => {
  sameSet(deriveEffectTags("{Summon:diff()}"), ["summon"]);
  sameSet(deriveEffectTags("Gain {Stars:diff()} Stars"), ["stars"]);
  sameSet(deriveEffectTags("At start of turn, gain {StarsPerTurn:starIcons()}."), ["stars"]);
  sameSet(deriveEffectTags("{Forge:diff()}"), ["forge"]);
});

test("P1c: Shivs -> [shiv]; HpLoss -> [hp-cost]; Heal -> [heal]", () => {
  sameSet(deriveEffectTags("Add {Shivs:diff()} Shivs"), ["shiv"]);
  sameSet(deriveEffectTags("Lose {HpLoss:diff()} HP"), ["hp-cost"]);
  sameSet(deriveEffectTags("Heal {Heal:diff()}"), ["heal"]);
});

// (4) Calculated/Extra-варианты алиасят свою базу.
test("P1c: Calculated/Extra variants alias their base token", () => {
  sameSet(deriveEffectTags("{CalculatedDamage:diff()}"), ["damage"]);
  sameSet(deriveEffectTags("{ExtraBlock:diff()}"), ["block"]);
  sameSet(deriveEffectTags("{CalculatedCards:diff()}"), ["draw"]);
});

// (5) Control/formatting токены -> [].
test("P1c: control/formatting tokens produce no tags", () => {
  sameSet(deriveEffectTags("{IfUpgraded:show:foo}"), []);
  sameSet(deriveEffectTags("{Repeat:...}"), []);
  sameSet(deriveEffectTags("{InCombat:...}"), []);
  sameSet(deriveEffectTags("{energyPrefix:...}"), []);
});

// (6) GUARDRAIL: generic "power" НИКОГДА не появляется ни для какого *Power входа.
test("P1c: generic {Power} -> [] and 'power' is NEVER returned for any *Power input", () => {
  sameSet(deriveEffectTags("{Power:diff()}"), []);
  sameSet(deriveEffectTags("{IntangiblePower:diff()}"), []);
  sameSet(deriveEffectTags("{PlatingPower:diff()}"), []);
  sameSet(deriveEffectTags("{VoidFormPower:diff()}"), []);
  sameSet(deriveEffectTags("{DoomPower:diff()}"), []);

  const powerInputs = [
    "{Power:diff()}",
    "{IntangiblePower:diff()}",
    "{PlatingPower:diff()}",
    "{VoidFormPower:diff()}",
    "{DoomPower:diff()}",
    "{StrengthPower:diff()} {FocusPower:diff()} {Power:diff()}"
  ];
  for (const input of powerInputs) {
    assert.ok(
      !deriveEffectTags(input).includes("power"),
      `'power' must never be emitted for input: ${input}`
    );
  }
});

// (7) GUARDRAIL: composite Star*-токены НЕ дают stars.
test("P1c: composite Star* tokens do NOT fire stars", () => {
  for (const input of ["{BlockForStars:diff()}", "{StarNextTurnPower:diff()}", "{singleStarIcon:...}"]) {
    assert.ok(!deriveEffectTags(input).includes("stars"), `composite must not emit stars: ${input}`);
  }
  // BlockForStars: только настоящий {Block} даёт block, только настоящий {Stars} — stars.
  sameSet(deriveEffectTags("{BlockForStars:diff()}"), []);
  sameSet(deriveEffectTags("{StarNextTurnPower:diff()}"), []);
  sameSet(deriveEffectTags("{singleStarIcon:...}"), []);
});

// (8) Multi-token dedupe.
test("P1c: repeated base+variant dedupes to a single entry", () => {
  sameSet(deriveEffectTags("Deal {Damage:diff()} damage to all. {ExtraDamage:diff()}"), ["damage"]);
});

// (9) Throw-free на null/undefined/non-string.
test("P1c: deriveEffectTags is throw-free on null/undefined/non-string", () => {
  assert.deepEqual(deriveEffectTags(null), []);
  assert.deepEqual(deriveEffectTags(undefined), []);
  assert.deepEqual(deriveEffectTags(123), []);
  assert.deepEqual(deriveEffectTags({}), []);
  assert.deepEqual(deriveEffectTags(""), []);
});

// (10) Emitted vocabulary является подмножеством closed-set (никаких чужих tag).
test("P1c: all emitted tags are within the scorer's closed vocabulary", () => {
  const VOCAB = new Set([
    "damage", "block", "draw", "energy", "vulnerable", "weak", "strength",
    "scaling", "dexterity", "poison", "summon", "stars", "forge", "shiv", "hp-cost", "heal"
  ]);
  const sample = "Deal {Damage:diff()} {Block:diff()} {Cards:diff()} {Energy:diff()} "
    + "{VulnerablePower:diff()} {WeakPower:diff()} {StrengthPower:diff()} {DexterityPower:diff()} "
    + "{FocusPower:diff()} {PoisonPower:diff()} {Summon:diff()} {Stars:diff()} {Forge:diff()} "
    + "{Shivs:diff()} {HpLoss:diff()} {Heal:diff()}";
  for (const tag of deriveEffectTags(sample)) {
    assert.ok(VOCAB.has(tag), `emitted tag '${tag}' is outside the closed vocabulary`);
  }
});
