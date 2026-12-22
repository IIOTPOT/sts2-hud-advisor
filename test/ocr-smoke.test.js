require("./helpers/ru");
require("./helpers/local-data");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { analyzeOcr } = require("../src/advisor/analyzer");
const { buildCardDb } = require("../scripts/build-card-db");
const { findCardByName } = require("../src/advisor/card-db");
const { computeRewardCardSlots } = require("../src/advisor/reward-layout");
const { matchRewardOcrSlots } = require("../src/advisor/reward-ocr");
const { analyzeScreen } = require("../src/advisor/analyzer");
const {
  mergeRunStateWithGameSave,
  parseGameSaveState
} = require("../src/advisor/game-save");
const { mergeOcrResults } = require("../src/advisor/ocr");
const { scoreRewardCards } = require("../src/advisor/reward-scorer");
const {
  appendCardRewardTelemetry,
  buildCardRewardTelemetryRecord
} = require("../src/advisor/telemetry");
const { parseVisionOutput } = require("../src/advisor/vision-ocr");
const {
  namesMatchCandidate,
  selectBestWindow
} = require("../src/advisor/window-capture");
const {
  createGameWindowLifecycle,
  isGameWindowMissingError
} = require("../src/advisor/game-window-lifecycle");

const regentState = {
  character: "Regent",
  floor: 3,
  hp: 54,
  maxHp: 75,
  gold: 122,
  deck: [
    "Strike",
    "Strike",
    "Strike",
    "Strike",
    "Defend",
    "Defend",
    "Defend",
    "Defend",
    "Falling Star",
    "Venerate",
    "Manifest Authority"
  ],
  relics: []
};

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
    words: [],
    imagePath: "/tmp/fake.png"
  };
}

function testCardReward() {
  const result = analyzeOcr(
    fakeOcr(`
      Choose a Card
      Astral Pulse
      Solar Strike
      Stardust
      Skip
    `),
    regentState
  );
  assert.equal(result.screenType, "card_reward");
  assert.equal(result.advice.pick, "Stardust");
}

function testAnalyzerUsesRewardScorerForCardReward() {
  const result = analyzeOcr(
    fakeOcr(`
      Choose a Card
      Uppercut
      Not Yet
      Rage
      Skip
    `),
    {
      character: "Ironclad",
      act: 1,
      floor: 1,
      hp: 80,
      maxHp: 80,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.equal(result.advice.pick, "Uppercut");
  assert.equal(result.advice.recommendation, "Возьми Uppercut");
  assert.match(result.advice.detail, /колоде/i);
  assert.ok(result.advice.ranked[0].breakdown);
}

function testRewardAdviceIsRussianButKeepsCardNamesEnglish() {
  const result = scoreRewardCards(["Breakthrough", "Inflame", "Anger"], {
    character: "Ironclad",
    act: 1,
    floor: 2,
    hp: 68,
    maxHp: 80,
    deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike"],
    relics: ["Burning Blood"]
  });

  assert.equal(result.recommendation, `Возьми ${result.pick}`);
  assert.ok(result.detail.startsWith(`${result.pick}: `));
}

function testNoisyRewardScreenOcrClassifiesCardReward() {
  const result = analyzeOcr(
    fakeOcr(`
      & Gx/20 Ou owe
      Skil
      Lose 2 HP.
      Gain 16 Block.
      OOO
      es Om ome LQ
      = ‘©
      6
      e Samsila © UE rremble ~ Ssleoa\\walll
      Gain 2 Strength this turn. Exhaust. Gain 16 Block.
      = YW
      & G68/80
      ow eae
      5Oe
      NS
      —
      ——
      Ar
      Attack
      ill
      Gain 2 Strength this turn.
    `, 59),
    {
      character: "Ironclad",
      act: 1,
      floor: 2,
      hp: 68,
      maxHp: 80,
      gold: 117,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  const names = result.detectedCards.map((card) => card.name).slice(0, 3);
  for (const name of ["Setup Strike", "Tremble", "Blood Wall"]) {
    assert.ok(names.includes(name), `${name} should be detected`);
  }
}

function testEffectOnlyRewardScreenOcrClassifiesCardReward() {
  const result = analyzeOcr(
    fakeOcr(`
      [7 crn om PPPR 6 oe NOR
      | | | TAY <
      a 68/30 Ou7r el a BG
      Co)
      Sy | ic ay |
      Deal 7 damage. Apply 3 Vulnerable. Lose 2 HP.
      Gain 2 Strength this turn. Exhaust. Gain 16 Block.
      = yy
    `, 41),
    {
      character: "Ironclad",
      act: 1,
      floor: 2,
      hp: 68,
      maxHp: 80,
      gold: 117,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Setup Strike", "Tremble", "Blood Wall"]
  );
}

function testSparseTitleRewardOcrKeepsActualOffers() {
  const result = analyzeOcr(
    fakeOcr(`
      Slay the
      POL
      & 638/30 ©131 292
      ~ one aN tin >
      @
      & eo Om eee A
      . “I < Anger)
      = yo | \\ \\@& \\ | ‘aa.
      a = st
      Deal 9 damage to ALL Gain 2 Strength. Add another copy of the same card to
      a a
      = ”
      Slay the
      “
      4)
      a
      “3
      rs © 68/80 @131
      6
      ‘ough!
      Anger;
      i |
      7
      Attack
      Deal 9 damage to ALL
      Gain 2 Strength.
      Add another copy of the same card to
      your discards.
    `, 61),
    {
      character: "Ironclad",
      act: 1,
      floor: 2,
      hp: 68,
      maxHp: 80,
      gold: 117,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Breakthrough", "Inflame", "Anger"]
  );
}

function testSplitTitleRewardOcrKeepsActualOffers() {
  const result = analyzeOcr(
    fakeOcr(`
      @ O63/20 O11 £ 4 oe 2% LAG
      Lose 1 HP.
      Deal 9 damage to ALL
      enemies.
      OOO
      . Ap
      & 68/30 @131 oe 2% LAG
      Choose|a\\Card
      Deal 9 damage to ALL Gain 2 Strength. ‘Add another copy of the same card to
      enemies. your discards.
      = ”
      &
      @ 131
      IO%
      . @& 68/80
      ©
      ‘Bre.
      ‘oug!
      Anger;
      Ye,
      Attack
      Gain 2 Strength.
      Add another copy of the same card to
      Deal 9 dag ALL
      yout discards.
      Se,
    `, 61),
    {
      character: "Ironclad",
      act: 1,
      floor: 2,
      hp: 68,
      maxHp: 80,
      gold: 117,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Breakthrough", "Inflame", "Anger"]
  );
}

function testSuffixOnlyTitleFragmentDoesNotInventOffer() {
  const result = analyzeOcr(
    fakeOcr(`
      r" ‘eo
      (& Ge Orn ewe OE
      2 e
      6
      ~ M@preakthrough| “I S Anger)
      V (Ao } | i |
      Lose 1 HP. Deal 6 damage.
      = ”
      ough}
      i |
      (Ze
      Attack
      .
      Attack
      De dag At
      Gain 2 Strength.
      Add another copy of the same card to
    `, 57),
    {
      character: "Ironclad",
      act: 1,
      floor: 2,
      hp: 68,
      maxHp: 80,
      gold: 117,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Breakthrough", "Inflame", "Anger"]
  );
}

function testShortGeneratedTitleDoesNotShadowLongRewardTitle() {
  const result = analyzeOcr(
    fakeOcr(`
      Choose a Card
      Break
      Breakthrough
      Inflame
      Anger
      Lose 1 HP.
      Deal 9 damage to ALL enemies.
      Gain 2 Strength.
      Deal 6 damage.
      Add another copy of the same card to your discards.
    `, 82),
    {
      character: "Ironclad",
      act: 1,
      floor: 2,
      hp: 68,
      maxHp: 80,
      gold: 117,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Breakthrough", "Inflame", "Anger"]
  );
}

function testSingleWordStarterDoesNotShadowCompoundRewardTitle() {
  const result = analyzeOcr(
    fakeOcr(`
      Choose a Card
      Thunderclap
      Setup Strike
      Rage
      Hits ALL enemies for 4 damage and adds 1 Vulnerable.
      Deal 7 damage.
      Gain 2 Strength this turn.
      This turn each Attack also gives 3 Block.
    `, 82),
    {
      character: "Ironclad",
      act: 1,
      floor: 7,
      hp: 59,
      maxHp: 80,
      gold: 180,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike", "Breakthrough", "Inflame", "Anger", "Blood Wall"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Thunderclap", "Setup Strike", "Rage"]
  );
}

function testExactRewardTitlesBeatDescriptionFallbacks() {
  const ocr = {
    text: [
      "Choose a Card",
      "Bludgeon",
      "Evil Eye",
      "Pyre",
      "Gain 8 Block.",
      "Every turn begins with extra •",
      "After an Exhausted card the",
      "Deal 32 damage.",
      "same Block comes",
      "turn.",
      "Skip"
    ].join("\n"),
    confidence: 62,
    lines: [
      { text: "Choose a Card", conf: 100, top: 318, left: 674, engine: "vision" },
      { text: "Bludgeon", conf: 100, top: 509, left: 410, engine: "vision" },
      { text: "Evil Eye", conf: 100, top: 513, left: 1070, engine: "vision" },
      { text: "Pyre", conf: 100, top: 518, left: 758, engine: "vision" },
      { text: "Gain 8 Block.", conf: 100, top: 699, left: 1065, engine: "vision" },
      { text: "Every turn begins with extra •", conf: 100, top: 717, left: 694, engine: "vision" },
      { text: "After an Exhausted card the", conf: 100, top: 720, left: 1017, engine: "vision" },
      { text: "Deal 32 damage.", conf: 100, top: 726, left: 403, engine: "vision" },
      { text: "same Block comes", conf: 100, top: 736, left: 1017, engine: "vision" },
      { text: "turn.", conf: 100, top: 756, left: 1090, engine: "vision" },
      { text: "Skip", conf: 100, top: 924, left: 747, engine: "vision" }
    ]
  };
  const result = analyzeOcr(ocr, {
    character: "Ironclad",
    act: 1,
    floor: 11,
    hp: 43,
    maxHp: 87,
    gold: 63,
    deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike", "Breakthrough", "Inflame", "Anger", "Thunderclap", "Stomp", "True Grit"],
    relics: ["Burning Blood", "Strawberry", "Gorget"]
  });

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Bludgeon", "Pyre", "Evil Eye"]
  );
}

function testUpgradedRewardTitlesDoNotBecomeCreatedCards() {
  const ocr = {
    text: [
      "Choose a Card",
      "Collision Course",
      "Resonancet",
      "Devastatet",
      "Skill",
      "Attack",
      "Attack",
      "Deal 11 damage.",
      "Gain 2 Strength. Every",
      "Puts one Debris among",
      "Deal 40 damage.",
      "enemy has 1 Strength less.",
      "the held cards.",
      "Skip"
    ].join("\n"),
    confidence: 47,
    lines: [
      { text: "Choose a Card", conf: 100, top: 300, left: 928, engine: "vision" },
      { text: "Collision Course", conf: 100, top: 524, left: 594, engine: "vision" },
      { text: "Resonancet", conf: 100, top: 524, left: 992, engine: "vision" },
      { text: "Devastatet", conf: 100, top: 524, left: 1366, engine: "vision" },
      { text: "Skill", conf: 100, top: 696, left: 1038, engine: "vision" },
      { text: "Attack", conf: 100, top: 696, left: 1409, engine: "vision" },
      { text: "Attack", conf: 100, top: 699, left: 655, engine: "vision" },
      { text: "Deal 11 damage.", conf: 100, top: 747, left: 619, engine: "vision" },
      { text: "Gain 2 Strength. Every", conf: 100, top: 760, left: 974, engine: "vision" },
      { text: "Puts one Debris among", conf: 100, top: 769, left: 594, engine: "vision" },
      { text: "Deal 40 damage.", conf: 100, top: 769, left: 1366, engine: "vision" },
      { text: "enemy has 1 Strength less.", conf: 100, top: 778, left: 965, engine: "vision" },
      { text: "the held cards.", conf: 100, top: 791, left: 655, engine: "vision" },
      { text: "Skip", conf: 100, top: 993, left: 1011, engine: "vision" }
    ]
  };
  const result = analyzeOcr(ocr, {
    character: "Regent",
    act: 3,
    floor: 2,
    hp: 64,
    maxHp: 75,
    gold: 121,
    deck: Array.from({ length: 26 }, (_value, index) => `Run Card ${index + 1}`),
    relics: ["Divine Right"]
  });

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Collision Course", "Resonance", "Devastate"]
  );
  assert.ok(!result.detectedCards.some((card) => card.name === "Debris"));
  assert.doesNotMatch(result.advice.detail, /Strong damage|hand\/deck|cleanup/i);
}

function testRewardLayoutComputesThreeCardSlots() {
  const slots = computeRewardCardSlots({ width: 2048, height: 1152 });

  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map((slot) => slot.slotIndex), [0, 1, 2]);
  assert.ok(slots[0].centerX < slots[1].centerX);
  assert.ok(slots[1].centerX < slots[2].centerX);
  assert.ok(slots[0].centerX > 2048 * 0.25 && slots[0].centerX < 2048 * 0.36);
  assert.ok(slots[2].centerX > 2048 * 0.64 && slots[2].centerX < 2048 * 0.75);
  assert.ok(slots[1].titleCrop.x < 1024 && slots[1].titleCrop.x + slots[1].titleCrop.width > 1024);
  assert.ok(slots.every((slot) => slot.titleCrop.height > 40 && slot.bodyCrop.height > slot.titleCrop.height));
}

function testRewardCropOcrBeatsFullScreenDescriptionNoise() {
  const result = analyzeScreen({
    fullOcr: fakeOcr(`
      Choose a Card
      Debris
      Star
      Skill
      Attack
      Puts one Debris among the held cards.
      Deal 40 damage.
      Skip
    `, 38),
    rewardOcr: {
      source: "reward-crops",
      slots: [
        {
          slotIndex: 0,
          titleText: "Collision Course",
          bodyText: "Deal 11 damage. Puts one Debris among the held cards.",
          confidence: 92
        },
        {
          slotIndex: 1,
          titleText: "Resonancet",
          bodyText: "Gain 2 Strength. Every enemy has 1 Strength less.",
          confidence: 89
        },
        {
          slotIndex: 2,
          titleText: "Devastatet",
          bodyText: "Deal 40 damage.",
          confidence: 89
        }
      ]
    },
    state: {
      character: "Regent",
      act: 3,
      floor: 35,
      hp: 64,
      maxHp: 75,
      deck: Array.from({ length: 26 }, (_value, index) => `Run Card ${index + 1}`),
      relics: ["Divine Right"]
    }
  });

  assert.equal(result.screenType, "card_reward");
  assert.deepEqual(
    result.detectedCards.map((card) => card.name).slice(0, 3),
    ["Collision Course", "Resonance", "Devastate"]
  );
  assert.deepEqual(result.detectedCards.map((card) => card.slotIndex), [0, 1, 2]);
  assert.ok(result.detectedCards.every((card) => card.source === "title_crop"));
  assert.ok(!result.detectedCards.some((card) => card.name === "Debris"));
}

function testRewardCropMatchingDoesNotInventCreatedCardsFromBodyText() {
  const matches = matchRewardOcrSlots({
    slots: [
      {
        slotIndex: 0,
        titleText: "",
        bodyText: "Puts one Debris among the held cards.",
        confidence: 88
      },
      {
        slotIndex: 1,
        titleText: "Cloak of Stars",
        bodyText: "Gain 8 Block.",
        confidence: 93
      }
    ]
  });

  assert.deepEqual(matches.map((card) => card.name), ["Cloak of Stars"]);
  assert.ok(!matches.some((card) => card.name === "Debris"));
}

function testGeneratedAutoPriorsCoverAllCards() {
  const generated = require("../data/generated-card-db.json");
  const autoPriors = require("../data/auto-card-priors.json");
  const generatedIds = new Set(generated.cards.map((card) => card.id));
  const priorIds = new Set(autoPriors.cards.map((card) => card.id));

  assert.equal(autoPriors.cards.length, generated.cards.length);
  assert.equal(priorIds.size, generatedIds.size);
  for (const id of generatedIds) assert.ok(priorIds.has(id), `${id} is missing an auto prior`);

  const collisionCourse = autoPriors.cards.find((card) => card.name === "Collision Course");
  assert.ok(collisionCourse);
  assert.ok(collisionCourse.tags.includes("damage"));
  assert.ok(collisionCourse.tags.includes("debris"));
  assert.ok(Number.isFinite(collisionCourse.baseScore));
  assert.ok(["S", "A", "B", "C", "D"].includes(collisionCourse.tier));
  assert.equal(collisionCourse.priorSource, "auto");
}

function testActTwoValuesScalingWhenDamageIsCovered() {
  const result = scoreRewardCards(["Thunderclap", "Pyre", "Strike"], {
    character: "Ironclad",
    act: 2,
    floor: 24,
    hp: 62,
    maxHp: 87,
    deck: [
      "Strike",
      "Strike",
      "Defend",
      "Defend",
      "Bash",
      "Uppercut",
      "Breakthrough",
      "Inflame",
      "Blood Wall",
      "True Grit",
      "Shrug It Off",
      "Anger",
      "Thunderclap",
      "Stomp",
      "Cleave"
    ],
    relics: ["Burning Blood"]
  });

  assert.equal(result.pick, "Pyre");
}

function testActThreeSkipsWeakLowImpactRewards() {
  const result = scoreRewardCards(["Strike", "Defend", "Rage"], {
    character: "Ironclad",
    act: 3,
    floor: 42,
    hp: 70,
    maxHp: 87,
    deck: Array.from({ length: 32 }, (_value, index) => `Run Card ${index + 1}`),
    relics: ["Burning Blood"]
  });

  assert.equal(result.pick, null);
  assert.equal(result.recommendation, "Пропусти награду");
}

function testCardDbIncludesStrengthOnlyCards() {
  const inflame = findCardByName("Inflame");
  assert.ok(inflame);
  assert.equal(inflame.id, "CARD.INFLAME");
  assert.ok(inflame.tags.includes("strength"));
}

function testCrystalSphereChoice() {
  const result = analyzeOcr(
    fakeOcr(`
      Crystal Sphere
      Uncover Future
      67 Gold for 3 divinations.
      Payment Plan
      Take a Debt for 6 divinations.
    `),
    {
      ...regentState,
      deck: [...regentState.deck, "True Grit", "Dark Embrace"]
    }
  );
  assert.equal(result.screenType, "event");
  assert.equal(result.detectedEvent.title, "Crystal Sphere");
  assert.match(result.advice.recommendation, /Payment Plan/);
}

function testColorfulPhilosophers() {
  const result = analyzeOcr(
    fakeOcr(`
      Colorful Philosophers
      Pink 3 Necrobinder cards.
      Red 3 Ironclad cards.
      Blue 3 Defect cards.
    `),
    regentState
  );
  assert.equal(result.screenType, "event");
  assert.equal(result.detectedEvent.title, "Colorful Philosophers");
  assert.match(result.advice.recommendation, /Red/);
}

function testBattle() {
  const result = analyzeOcr(
    fakeOcr(`
      Falling Star
      Venerate
      Manifest Authority
      End Turn
    `),
    regentState
  );
  assert.equal(result.screenType, "battle");
  assert.match(result.advice.recommendation, /Falling Star/);
  assert.match(result.advice.recommendation, /Сыграй|Используй/i);
}

function testWindowSelectionPrefersGameWindow() {
  const result = selectBestWindow([
    {
      id: 1,
      ownerName: "Yandex",
      name: "YouTube",
      width: 3440,
      height: 1440
    },
    {
      id: 2,
      ownerName: "Slay the Spire 2",
      name: "Slay the Spire 2",
      width: 1280,
      height: 748
    },
    {
      id: 3,
      ownerName: "Slay the Spire 2",
      name: "",
      width: 80,
      height: 40
    }
  ], "Slay the Spire 2");

  assert.equal(result.id, 2);
}

function testWindowSelectionAcceptsCompactedGameName() {
  const result = selectBestWindow([
    {
      id: 1,
      ownerName: "Electron",
      name: "STS2 HUD Advisor",
      width: 390,
      height: 214
    },
    {
      id: 2,
      ownerName: "SlayTheSpire2",
      name: "",
      width: 1706,
      height: 975
    }
  ], "Slay the Spire 2");

  assert.equal(result.id, 2);
  assert.equal(namesMatchCandidate("SlayTheSpire2", "Slay the Spire 2"), true);
}

function testGameWindowLifecycleQuitsAfterGracePeriod() {
  const lifecycle = createGameWindowLifecycle({
    quitAfterMs: 5000,
    now: () => now
  });
  let now = 1000;

  assert.equal(lifecycle.recordMissing(new Error("Could not find a visible Slay the Spire 2 window.")).shouldQuit, false);
  now = 5999;
  assert.equal(lifecycle.recordMissing(new Error("Could not find a visible Slay the Spire 2 window.")).shouldQuit, false);
  now = 6000;
  assert.equal(lifecycle.recordMissing(new Error("Could not find a visible Slay the Spire 2 window.")).shouldQuit, true);

  lifecycle.recordVisible();
  now = 7000;
  assert.equal(lifecycle.recordMissing(new Error("Could not find a visible Slay the Spire 2 window.")).shouldQuit, false);
  assert.equal(isGameWindowMissingError(new Error("Could not find a visible Slay the Spire 2 window.")), true);
  assert.equal(isGameWindowMissingError(new Error("Screen Recording permission denied.")), false);
}

function testMergedOcrClassifiesBattleFromSecondaryPass() {
  const ocr = mergeOcrResults([
    fakeOcr("BOO am\nSSR SSS we 9", 35),
    fakeOcr("End Turn 1", 70)
  ]);
  const result = analyzeOcr(ocr, regentState);

  assert.equal(result.screenType, "battle");
  assert.equal(result.observed.hp, null);
}

function testVisionOcrOutputUsesStandardShape() {
  const result = parseVisionOutput(JSON.stringify({
    width: 100,
    height: 50,
    observations: [
      {
        text: "Choose a Card",
        confidence: 0.91,
        x: 10,
        y: 4,
        width: 80,
        height: 9
      },
      {
        text: "Breakthrough",
        confidence: 0.83,
        x: 12,
        y: 21,
        width: 70,
        height: 8
      }
    ]
  }), "/tmp/reward.png");

  assert.equal(result.engine, "vision");
  assert.equal(result.imagePath, "/tmp/reward.png");
  assert.equal(result.text, "Choose a Card\nBreakthrough");
  assert.equal(result.confidence, 87);
  assert.deepEqual(result.lines.map((line) => line.text), ["Choose a Card", "Breakthrough"]);
  assert.equal(result.lines[0].left, 10);
  assert.equal(result.lines[0].top, 4);
}

function testNoisyWholeWindowOcrStillClassifiesBattle() {
  const result = analyzeOcr(
    fakeOcr(`
      B 20180 Ove oat HBAs
      r
      4 " ,
      ry ; »
      y
      =. x
      5 Soe ae.
      @99
      80/80 en
      FA
      Def
      IN
    `, 34),
    {
      character: "Ironclad",
      hp: 80,
      maxHp: 80,
      gold: 99,
      deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
      relics: ["Burning Blood"]
    }
  );

  assert.equal(result.screenType, "battle");
  assert.match(result.advice.recommendation, /летал|добивание|блок/i);
}

function testNoisyHpOcrUsesGameSaveSanity() {
  const result = analyzeOcr(
    fakeOcr(`
      & 280/80 @99 15 BA
      80/80 ——33/45—
      End Turn 1
      @& 20/80 @o9
    `, 72),
    {
      character: "Ironclad",
      hp: 80,
      maxHp: 80,
      deck: ["Strike", "Defend", "Bash"]
    }
  );

  assert.equal(result.screenType, "battle");
  assert.equal(result.observed.hp, 80);
  assert.equal(result.observed.maxHp, 80);
}

function testGameSaveParserExtractsAdvisorState() {
  const result = parseGameSaveState({
    current_act_index: 0,
    save_time: 1779186217,
    visited_map_coords: [
      { col: 3, row: 0 },
      { col: 1, row: 1 }
    ],
    players: [
      {
        character_id: "CHARACTER.IRONCLAD",
        current_hp: 72,
        max_hp: 80,
        gold: 99,
        max_energy: 3,
        deck: [
          { id: "CARD.STRIKE_IRONCLAD" },
          { id: "CARD.DEFEND_IRONCLAD" },
          { id: "CARD.BASH", current_upgrade_level: 1 }
        ],
        relics: [
          { id: "RELIC.BURNING_BLOOD" }
        ],
        potions: [
          { id: "POTION.BEETLE_JUICE", slot_index: 0 }
        ]
      }
    ]
  });

  assert.equal(result.character, "Ironclad");
  assert.equal(result.act, 1);
  assert.equal(result.floor, 2);
  assert.equal(result.hp, 72);
  assert.equal(result.maxHp, 80);
  assert.equal(result.gold, 99);
  assert.equal(result.maxEnergy, 3);
  assert.deepEqual(result.deck, ["Strike", "Defend", "Bash+"]);
  assert.deepEqual(result.relics, ["Burning Blood"]);
  assert.deepEqual(result.potions, ["Beetle Juice"]);
  assert.deepEqual(result.deckIds, ["CARD.STRIKE_IRONCLAD", "CARD.DEFEND_IRONCLAD", "CARD.BASH"]);
}

function testGameSaveMergeKeepsNewLocalAccepts() {
  const result = mergeRunStateWithGameSave(
    {
      deck: ["Strike", "Accepted Too Early"],
      acceptedRewards: [
        {
          card: "Accepted Too Early",
          acceptedAt: "2026-05-19T10:24:00.000Z"
        },
        {
          card: "Already Saved",
          acceptedAt: "2026-05-19T10:20:00.000Z"
        }
      ],
      notes: ["manual note"]
    },
    {
      character: "Ironclad",
      deck: ["Strike", "Already Saved"],
      gameSave: {
        saveTime: 1779186217,
        savedAt: "2026-05-19T10:23:37.000Z"
      }
    }
  );

  assert.deepEqual(result.deck, ["Strike", "Already Saved", "Accepted Too Early"]);
  assert.deepEqual(result.notes, ["manual note"]);
  assert.equal(result.character, "Ironclad");
}

function testGeneratedCardDbContainsKnownCards() {
  const generatedPath = path.join(__dirname, "..", "data", "generated-card-db.json");
  const generated = require(generatedPath);
  const byId = new Map(generated.cards.map((card) => [card.id, card]));

  assert.match(generated.source.release.version, /^v\d+\.\d+/);
  assert.ok(generated.cards.length > 500);
  assert.equal(byId.get("CARD.BASH").name, "Bash");
  assert.equal(byId.get("CARD.DEFEND_IRONCLAD").name, "Defend");
  assert.equal(byId.get("CARD.THUNDERCLAP").name, "Thunderclap");
  assert.ok(byId.get("CARD.BASH").mechanicTags.includes("damage"));
  assert.ok(byId.get("CARD.DEFEND_IRONCLAD").mechanicTags.includes("block"));
  assert.equal(byId.has("CARD.AKABEKO"), false);
}

function testBuildCardDbUsesAssemblyCardsAsAuthoritativeCatalog() {
  const generated = buildCardDb(
    {
      extractedAt: "2026-05-19T00:00:00.000Z",
      source: {
        release: { version: "v-test" }
      },
      entries: {
        AKABEKO: {
          title: "Akabeko",
          description: "Your first Attack each combat deals more damage."
        },
        THUNDERCLAP: {
          title: "Thunderclap",
          description: "Deal {Damage:diff()} damage and apply {VulnerablePower:diff()} Vulnerable to ALL enemies."
        }
      }
    },
    {
      source: { dllPath: "/tmp/sts2.dll" },
      cards: [
        {
          typeName: "Thunderclap",
          key: "THUNDERCLAP",
          id: "CARD.THUNDERCLAP"
        }
      ]
    }
  );

  assert.deepEqual(generated.cards.map((card) => card.id), ["CARD.THUNDERCLAP"]);
  assert.equal(generated.cards[0].assemblyType, "Thunderclap");
  assert.ok(generated.cards[0].mechanicTags.includes("vulnerable"));
}

function testIroncladStarterValuesDamageReward() {
  const result = scoreRewardCards(["Uppercut", "Not Yet", "Rage"], {
    character: "Ironclad",
    act: 1,
    floor: 1,
    hp: 80,
    maxHp: 80,
    deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
    relics: ["Burning Blood"]
  });

  assert.equal(result.pick, "Uppercut");
  assert.equal(result.recommendation, "Возьми Uppercut");
}

function testCardRewardTelemetryRecordShape() {
  const tempPath = path.join(os.tmpdir(), `sts2-card-reward-${Date.now()}.jsonl`);
  const analysis = {
    screenType: "card_reward",
    confidence: 82,
    advice: {
      recommendation: "Pick Uppercut",
      pick: "Uppercut",
      ranked: [
        {
          card: { name: "Uppercut", id: "CARD.UPPERCUT" },
          tier: "B",
          score: 9,
          breakdown: { basePrior: 6.5 }
        }
      ]
    },
    detectedCards: [
      { name: "Uppercut", confidence: 96 },
      { name: "Rage", confidence: 91 }
    ],
    capture: {
      capturePath: "/tmp/sts2-reward.png"
    }
  };
  const runState = {
    character: "Ironclad",
    act: 1,
    floor: 1,
    hp: 80,
    maxHp: 80,
    gold: 99,
    deck: ["Strike", "Defend", "Bash"],
    relics: ["Burning Blood"],
    gameSave: {
      savedAt: "2026-05-19T10:23:37.000Z"
    }
  };

  const record = buildCardRewardTelemetryRecord(analysis, runState, {
    eventType: "analysis",
    gameSavePath: "/tmp/current_run.save"
  });
  assert.equal(record.screenType, "card_reward");
  assert.equal(record.recommendation.pick, "Uppercut");
  assert.equal(record.recommendation.ranked[0].tier, "B");
  assert.equal(record.offers.length, 2);
  assert.equal(record.run.character, "Ironclad");
  assert.equal(record.capturePath, "/tmp/sts2-reward.png");

  appendCardRewardTelemetry(analysis, runState, {
    outputPath: tempPath,
    eventType: "accepted",
    acceptedPick: "Uppercut"
  });
  const written = JSON.parse(fs.readFileSync(tempPath, "utf8").trim());
  assert.equal(written.acceptedPick, "Uppercut");
  fs.unlinkSync(tempPath);
}

test("smoke: card reward", testCardReward);
test("smoke: analyzer uses reward scorer for card reward", testAnalyzerUsesRewardScorerForCardReward);
test("smoke: reward advice is russian but keeps card names english", testRewardAdviceIsRussianButKeepsCardNamesEnglish);
test("smoke: noisy reward screen ocr classifies card reward", testNoisyRewardScreenOcrClassifiesCardReward);
test("smoke: effect only reward screen ocr classifies card reward", testEffectOnlyRewardScreenOcrClassifiesCardReward);
test("smoke: sparse title reward ocr keeps actual offers", testSparseTitleRewardOcrKeepsActualOffers);
test("smoke: split title reward ocr keeps actual offers", testSplitTitleRewardOcrKeepsActualOffers);
test("smoke: suffix only title fragment does not invent offer", testSuffixOnlyTitleFragmentDoesNotInventOffer);
test("smoke: short generated title does not shadow long reward title", testShortGeneratedTitleDoesNotShadowLongRewardTitle);
test("smoke: single word starter does not shadow compound reward title", testSingleWordStarterDoesNotShadowCompoundRewardTitle);
test("smoke: exact reward titles beat description fallbacks", testExactRewardTitlesBeatDescriptionFallbacks);
test("smoke: upgraded reward titles do not become created cards", testUpgradedRewardTitlesDoNotBecomeCreatedCards);
test("smoke: reward layout computes three card slots", testRewardLayoutComputesThreeCardSlots);
test("smoke: reward crop ocr beats full screen description noise", testRewardCropOcrBeatsFullScreenDescriptionNoise);
test("smoke: reward crop matching does not invent created cards from body text", testRewardCropMatchingDoesNotInventCreatedCardsFromBodyText);
test("smoke: generated auto priors cover all cards", testGeneratedAutoPriorsCoverAllCards);
test("smoke: act two values scaling when damage is covered", testActTwoValuesScalingWhenDamageIsCovered);
test("smoke: act three skips weak low impact rewards", testActThreeSkipsWeakLowImpactRewards);
test("smoke: card db includes strength only cards", testCardDbIncludesStrengthOnlyCards);
test("smoke: crystal sphere choice", testCrystalSphereChoice);
test("smoke: colorful philosophers", testColorfulPhilosophers);
test("smoke: battle", testBattle);
test("smoke: window selection prefers game window", testWindowSelectionPrefersGameWindow);
test("smoke: window selection accepts compacted game name", testWindowSelectionAcceptsCompactedGameName);
test("smoke: game window lifecycle quits after grace period", testGameWindowLifecycleQuitsAfterGracePeriod);
test("smoke: merged ocr classifies battle from secondary pass", testMergedOcrClassifiesBattleFromSecondaryPass);
test("smoke: vision ocr output uses standard shape", testVisionOcrOutputUsesStandardShape);
test("smoke: noisy whole window ocr still classifies battle", testNoisyWholeWindowOcrStillClassifiesBattle);
test("smoke: noisy hp ocr uses game save sanity", testNoisyHpOcrUsesGameSaveSanity);
test("smoke: game save parser extracts advisor state", testGameSaveParserExtractsAdvisorState);
test("smoke: game save merge keeps new local accepts", testGameSaveMergeKeepsNewLocalAccepts);
test("smoke: generated card db contains known cards", testGeneratedCardDbContainsKnownCards);
test("smoke: build card db uses assembly cards as authoritative catalog", testBuildCardDbUsesAssemblyCardsAsAuthoritativeCatalog);
test("smoke: ironclad starter values damage reward", testIroncladStarterValuesDamageReward);
test("smoke: card reward telemetry record shape", testCardRewardTelemetryRecordShape);
