require("../test/helpers/ru");
require("../test/helpers/local-data");
const fs = require("node:fs");
const path = require("node:path");
const { analyzeScreen } = require("../src/advisor/analyzer");

const FIXTURES_DIR = path.join(__dirname, "..", "test", "fixtures");

// fakeOcr helper — форма OCR-входа (адаптировано из test/ocr-smoke.test.js).
// imagePath намеренно опущен: он попал бы в volatile output-поле analyzeScreen (которое мы
// снимаем stripVolatile), а в коммитимых фикстурах локальные пути не нужны (privacy invariant).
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

// stripVolatile деструктурирует volatile-поля (timestamp + локальный путь) и возвращает rest.
// Снятие imagePath — это и privacy invariant (локальный путь не вмораживается в коммитимую
// фикстуру), и детерминизм.
function stripVolatile(payload) {
  const { analyzedAt, imagePath, ...rest } = payload;
  // Тексты карт (data/local/) в фикстуры не попадают.
  const ranked = rest.advice?.ranked?.map((entry) => {
    if (!entry?.card?.description) return entry;
    const { description, ...card } = entry.card;
    return { ...entry, card };
  });
  return ranked ? { ...rest, advice: { ...rest.advice, ranked } } : rest;
}

const ironcladStarter = {
  character: "Ironclad",
  act: 1,
  floor: 2,
  hp: 68,
  maxHp: 80,
  gold: 117,
  deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
  relics: ["Burning Blood"]
};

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

// Синтетические map-состояния (NO real run data — privacy invariant). Низкий HP →
// adviseMap срабатывает HP-safety (Rest-priority) правило; сильная дека на полном HP →
// greed (Elite-pays-relics) + act-pressure правила.
const mapLowHpState = {
  character: "Ironclad",
  act: 1,
  floor: 14,
  hp: 18,
  maxHp: 75,
  gold: 80,
  deck: ["Strike", "Strike", "Strike", "Defend", "Defend", "Bash"],
  relics: ["Burning Blood"]
};

const mapStrongDeckState = {
  character: "Regent",
  act: 2,
  floor: 28,
  hp: 75,
  maxHp: 75,
  gold: 210,
  deck: [
    "Strike",
    "Strike",
    "Bash",
    "Falling Star",
    "Falling Star",
    "Venerate",
    "Manifest Authority",
    "Dark Embrace",
    "Inflame",
    "Anger",
    "Thunderclap",
    "Stomp"
  ],
  relics: ["Burning Blood", "Gorget"]
};

// Представительные кейсы — входы взяты дословно из существующих тестов test/ocr-smoke.test.js.
// Каждый ocrInput имеет форму { fullOcr, rewardOcr?, state }.
const cases = [
  {
    name: "card-reward-exact",
    notes: "card_reward exact title match (vision-shaped lines) — test/ocr-smoke.test.js",
    ocrInput: {
      fullOcr: {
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
      },
      state: {
        character: "Ironclad",
        act: 1,
        floor: 11,
        hp: 43,
        maxHp: 87,
        gold: 63,
        deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Setup Strike", "Breakthrough", "Inflame", "Anger", "Thunderclap", "Stomp", "True Grit"],
        relics: ["Burning Blood", "Strawberry", "Gorget"]
      }
    }
  },
  {
    name: "card-reward-noisy",
    notes: "card_reward из шумного full-window OCR (low confidence) — test/ocr-smoke.test.js",
    ocrInput: {
      fullOcr: fakeOcr(`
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
      state: ironcladStarter
    }
  },
  {
    name: "card-reward-crop",
    notes: "card_reward через reward-crop OCR slots побеждает full-screen noise — test/ocr-smoke.test.js",
    ocrInput: {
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
    }
  },
  {
    name: "event",
    notes: "event-экран Crystal Sphere — test/ocr-smoke.test.js",
    ocrInput: {
      fullOcr: fakeOcr(`
      Crystal Sphere
      Uncover Future
      67 Gold for 3 divinations.
      Payment Plan
      Take a Debt for 6 divinations.
    `),
      state: {
        ...regentState,
        deck: [...regentState.deck, "True Grit", "Dark Embrace"]
      }
    }
  },
  {
    name: "battle",
    notes: "battle-экран с картами руки — test/ocr-smoke.test.js",
    ocrInput: {
      fullOcr: fakeOcr(`
      Falling Star
      Venerate
      Manifest Authority
      End Turn
    `),
      state: regentState
    }
  },
  {
    name: "battle-intents-multihit",
    notes: "battle-экран с мульти-хит интентом 6x3 + HP 70/80 при conf>=45 — intent-driven advice (BAT-01/02/04)",
    ocrInput: {
      fullOcr: fakeOcr(`
      Falling Star
      Venerate
      Manifest Authority
      Enemy intent 6x3
      70/80
      End Turn
    `, 90),
      state: { ...regentState, hp: 70, maxHp: 80 }
    }
  },
  {
    name: "battle-intents-lowconf",
    notes: "battle распознан, но conf<45 → observed all-null, интенты не читаются → FALLBACK_STEP degrade (BAT-04)",
    ocrInput: {
      fullOcr: fakeOcr(`
      blurry unreadable combat
      6x3
      End Turn
    `, 30),
      state: { ...regentState, hp: 70, maxHp: 80 }
    }
  },
  {
    name: "battle-ramping-enemy",
    notes: "P1b: kill-priority now fires on a real ramping roster (Axebot: Buff+attack structured intents). 6x3 intent + HP 70/80 at conf 90 passes the two-factor intent gate; state.enemies=['Axebot'] is fed straight into adviseBattle (analyzer does NOT derive enemies from OCR).",
    ocrInput: {
      fullOcr: fakeOcr(`
      Falling Star
      Venerate
      Manifest Authority
      Enemy intent 6x3
      70/80
      End Turn
    `, 90),
      // state.enemies несёт ростер; OCR несёт интенты. monsterDangerSignal('Axebot')
      // → priority:true (Buff + attack intents), поэтому pickPriorityEnemyName называет
      // Axebot в качественном kill-priority шаге.
      state: { ...regentState, hp: 70, maxHp: 80, enemies: ["Axebot"] }
    }
  },
  {
    name: "battle-large-encounter",
    notes: "P1b-2: known LARGE roster surfaces a qualitative size note. 6x3 intent + HP 70/80 at conf 90 passes the two-factor intent gate; state.enemies = the 4 Bowlbug monsters resolves 'Bowlbugs Normal' ([141,151], large) → assessEncounterSize.large → __SIZE_NOTE__ fires (qualitative big/drawn-out-fight note, BAT-04-clean). WR-01: enemies are fed from state, NOT derived from OCR in this slice.",
    ocrInput: {
      fullOcr: fakeOcr(`
      Falling Star
      Venerate
      Manifest Authority
      Enemy intent 6x3
      70/80
      End Turn
    `, 90),
      state: {
        ...regentState,
        hp: 70,
        maxHp: 80,
        enemies: ["BowlbugEgg", "BowlbugSilk", "BowlbugNectar", "BowlbugRock"]
      }
    }
  },
  {
    name: "unknown-no-match",
    notes: "no-match / низкая уверенность — нераспознанный экран (D-05 покрывает negative полным снимком)",
    ocrInput: {
      fullOcr: fakeOcr(`
      qwz xplf
      ?!?
      zzzz
    `, 12),
      state: regentState
    }
  },
  {
    name: "map-strategic-lowhp",
    notes: "MAP-01/MAP-03: экран карты (>=2 якоря Map/Act/Proceed) при низком HP → adviseMap отдаёт HP-safety (Rest-priority) стратегический совет, pick:null",
    ocrInput: {
      fullOcr: fakeOcr(`
      Map
      Act 1
      Proceed
    `, 90),
      state: mapLowHpState
    }
  },
  {
    name: "relic-choice-tanx-sai",
    notes: "P0 relic_choice: Tanx ancient screen → scoreRelicChoice → «Возьми Sai (block:low)»",
    ocrInput: {
      fullOcr: fakeOcr(`
      Khimera King
      GROW STRONGER
      USE THIS WEAPON
      Sai
      Claws
      Throwing Axe
    `, 90),
      // Low-block Ironclad deck (no Defend → block:low) with few attacks so Sai
      // (baseScore 8 + block:low good tag) outranks Claws/Throwing Axe.
      state: {
        character: "Ironclad",
        act: 1,
        deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Bash", "Anger", "Thunderclap"],
        relics: ["Burning Blood"]
      }
    }
  },
  {
    name: "relic-choice-neow",
    notes: "P1a relic_choice: Act-1 Neow offer of 3 neow-pool relics → scoreRelicChoice → «Возьми Precise Scissors» (bloated starter deck → deck:large favours thinning). No Neow-specific dialog anchor exists in the assembly; the >=2-pool-name + >=3-matched branch carries detection.",
    ocrInput: {
      fullOcr: fakeOcr(`
      Neow
      Precise Scissors
      Nutritious Oyster
      Large Capsule
    `, 90),
      // Bloated Act-1 starter deck (18 cards > 14 → deck:large). No HP fields so
      // the advisor leans on deck:large: Precise Scissors (baseScore 8 + deck:large
      // good tag) outranks Nutritious Oyster (6.5, no hp signal) and Large Capsule
      // (6, badWhen deck:lean won't fire on a large deck).
      state: {
        character: "Ironclad",
        act: 1,
        deck: [
          "Strike", "Strike", "Strike", "Strike", "Strike", "Strike",
          "Defend", "Defend", "Defend", "Defend", "Defend", "Defend",
          "Bash", "Anger", "Thunderclap", "Clothesline", "Body Slam", "Headbutt"
        ],
        relics: ["Burning Blood"]
      }
    }
  },
  {
    name: "map-strategic-strongdeck",
    notes: "MAP-01/MAP-03: экран карты (>=2 якоря Map/Act/Proceed) с сильной декой на полном HP → adviseMap отдаёт greed (Elite-pays-relics) + act-pressure стратегический совет, pick:null",
    ocrInput: {
      fullOcr: fakeOcr(`
      Map
      Act 2
      Proceed
    `, 90),
      state: mapStrongDeckState
    }
  }
];

fs.mkdirSync(FIXTURES_DIR, { recursive: true });

for (const testCase of cases) {
  // expected получаем через JSON round-trip того же snapshot — снимает volatile-поля И
  // прогоняет ту же JSON-сериализацию, что рантайм (симметрия сериализации, Pitfall 4:
  // иначе undefined-дрейф проскользнёт).
  const expected = JSON.parse(JSON.stringify(stripVolatile(analyzeScreen(testCase.ocrInput))));
  const fixture = {
    notes: testCase.notes,
    ocrInput: testCase.ocrInput,
    expected
  };
  const filePath = path.join(FIXTURES_DIR, `${testCase.name}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(fixture, null, 2)}\n`);
}

console.log(`Generated ${cases.length} golden fixtures in ${FIXTURES_DIR}`);
