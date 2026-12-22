const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  communityTopId,
  reconstructDeckTimeline,
  replayDecision,
  aggregate,
  perCardLeads,
  replayedDeckMatchesFinal,
  starterSanityFlag
} = require("../scripts/calibrate-history");

// Diagnostic calibration harness — pure-logic unit tests (260608-igy).
//
// Все .run-объекты здесь синтетические и собраны inline: тест НИКОГДА не читает
// реальные сейвы из ~/Library/... — он обязан проходить в CI без сейвов игрока.
//
// Ключевая защита (Test B, REGRESSION): реконструкция колоды на момент решения
// строго floor-indexed (deck.filter(floor < decisionFloor)). Карта, полученная
// на ПЕРВОЙ точке карты (act0/point0, floor_added_to_deck === 1, напр. карта от
// Neow или проклятие), НЕ должна считаться стартером и НЕ должна попадать ни в
// одну floor-1 deck-at-decision. Старое багованное правило "starter = floor===1"
// включило бы её — этот тест обязан падать под тем правилом и проходить под
// floor-indexed.

// --- Synthetic run builders -------------------------------------------------

// makeCardChoicePoint — одна map-point с одним card_choices событием.
function makeCardChoicePoint(choices, stats = {}) {
  return {
    map_point_type: "MONSTER",
    rooms: [{ room_type: "MONSTER" }],
    player_stats: [
      {
        card_choices: choices,
        cards_gained: stats.cards_gained || [],
        cards_removed: stats.cards_removed || [],
        relic_choices: stats.relic_choices || [],
        ancient_choice: stats.ancient_choice,
        current_hp: stats.current_hp ?? 70,
        max_hp: stats.max_hp ?? 80,
        current_gold: stats.current_gold ?? 99
      }
    ]
  };
}

function choice(id, floor, picked, upgrade) {
  return {
    card: { id, floor_added_to_deck: floor, current_upgrade_level: upgrade },
    was_picked: !!picked
  };
}

// --- Test A: clean floor-indexed reconstruction -----------------------------

test("Test A — floor-indexed deck-at-decision excludes the pick and later gains", () => {
  // Starter deck = 8 cards at floor 1 (genuine starters), the floor-2 pick, and
  // a later floor-3 gain. Point 0 has NO choice (empty), point 1 offers a 3-card
  // choice where the middle card (floor 2) was picked → decisionFloor 2.
  const starterIds = [
    "CARD.STRIKE_A", "CARD.STRIKE_B", "CARD.STRIKE_C", "CARD.STRIKE_D",
    "CARD.DEFEND_A", "CARD.DEFEND_B", "CARD.DEFEND_C", "CARD.NEUTRALIZE"
  ];
  const finalDeck = [
    ...starterIds.map((id) => ({ id, floor_added_to_deck: 1 })),
    { id: "CARD.PICKED_AT_2", floor_added_to_deck: 2 },
    { id: "CARD.GAINED_AT_3", floor_added_to_deck: 3 }
  ];
  const run = {
    win: true,
    build_id: "v0.99.1",
    players: [
      {
        character: "CHARACTER.SILENT",
        deck: finalDeck,
        relics: []
      }
    ],
    map_point_history: [
      [
        // point0 — no 2+ choice
        makeCardChoicePoint([]),
        // point1 — 3-card choice, middle picked (floor 2)
        makeCardChoicePoint([
          choice("CARD.OFFERED_X", 2, false),
          choice("CARD.PICKED_AT_2", 2, true),
          choice("CARD.OFFERED_Y", 2, false)
        ])
      ]
    ]
  };

  const decisions = reconstructDeckTimeline(run);
  assert.equal(decisions.length, 1, "exactly one 2+ card decision");
  const d = decisions[0];
  assert.equal(d.decisionFloor, 2, "decisionFloor = picked card floor");
  assert.equal(d.actIndex, 0, "0-based act index");
  // Pre-decision deck = the 8 floor-1 starters, NOT the floor-2 pick, NOT floor-3.
  assert.equal(d.deck.length, starterIds.length, "deck-at-decision is starter-only");
  assert.ok(!d.deck.includes("Picked At 2"), "the pick itself is not pre-seeded");
  assert.ok(!d.deck.includes("Gained At 3"), "later gains not pre-seeded");
  // Offered ids captured as raw CARD.X
  assert.deepEqual(d.offeredIds, ["CARD.OFFERED_X", "CARD.PICKED_AT_2", "CARD.OFFERED_Y"]);
  assert.equal(d.playerPickId, "CARD.PICKED_AT_2", "picked id captured");
});

// --- Test B: REGRESSION — first-point gain is NOT a starter -----------------

test("Test B (regression) — first-point gain with floor===1 is NOT a floor-1 starter", () => {
  // act0/point0 grants a Neow card + a curse, BOTH carrying floor_added_to_deck
  // === 1, alongside genuine starters at floor 1. A floor-1 card_choices decision
  // (decisionFloor 1) must see an EMPTY pre-decision deck (no card with floor < 1).
  const finalDeck = [
    { id: "CARD.STRIKE_A", floor_added_to_deck: 1 },
    { id: "CARD.DEFEND_A", floor_added_to_deck: 1 },
    { id: "CARD.ACCELERANT", floor_added_to_deck: 1 }, // Neow gain at point0
    { id: "CARD.INJURY", floor_added_to_deck: 1 }       // curse gain at point0
  ];
  const run = {
    win: false,
    was_abandoned: false,
    build_id: "v0.99.1",
    players: [
      {
        character: "CHARACTER.SILENT",
        deck: finalDeck,
        relics: []
      }
    ],
    map_point_history: [
      [
        makeCardChoicePoint(
          [
            // floor-1 decision: nothing was picked → decisionFloor falls to running floor 1
            choice("CARD.OFFER_1", 1, false),
            choice("CARD.OFFER_2", 1, false)
          ],
          {
            cards_gained: [
              { card: { id: "CARD.ACCELERANT", floor_added_to_deck: 1 } },
              { card: { id: "CARD.INJURY", floor_added_to_deck: 1 } }
            ]
          }
        )
      ]
    ]
  };

  const decisions = reconstructDeckTimeline(run);
  assert.equal(decisions.length, 1, "one floor-1 decision");
  const d = decisions[0];
  assert.equal(d.decisionFloor, 1, "decisionFloor = running floor 1 (no pick)");
  // floor < 1 → empty. Under a buggy "starter = floor===1" rule this would be 4.
  assert.equal(d.deck.length, 0, "floor-1 deck-at-decision is EMPTY (floor < 1)");
  assert.ok(!d.deck.includes("Accelerant"), "first-point Neow gain is NOT a starter");
  assert.ok(!d.deck.includes("Injury"), "first-point curse is NOT a starter");
});

// --- replayDecision: scorer state base + agreement --------------------------

test("replayDecision passes 1-based act and computes agreement/rank from real scorer", () => {
  const decision = {
    deck: ["Strike", "Strike", "Defend", "Defend"],
    character: "Silent",
    characterId: "CHARACTER.SILENT",
    actIndex: 1, // 0-based → scorer state.act must be 2
    decisionFloor: 9,
    hp: 60,
    maxHp: 75,
    relics: [],
    offeredIds: ["CARD.A", "CARD.B"],
    offeredNames: ["Strike", "Defend"],
    playerPickId: "CARD.A",
    playerPickName: "Strike"
  };
  let capturedAct = null;
  const fakeScorer = (names, state) => {
    capturedAct = state.act;
    // Deterministic: rank by name length descending so order is fixed.
    const ranked = names
      .map((n, i) => ({ card: { name: n }, score: 100 - i, tier: "A" }))
      .sort((a, b) => b.score - a.score);
    return { ranked, pick: ranked[0].card.name };
  };
  const result = replayDecision(decision, { scoreRewardCards: fakeScorer });
  assert.equal(capturedAct, 2, "state.act === actIndex + 1 (1-based)");
  assert.equal(result.advisorTopName, "Strike", "advisor top is first ranked");
  assert.equal(result.playerPickId, "CARD.A");
  assert.equal(typeof result.agree, "boolean");
  assert.equal(result.agree, true, "advisor top id matches player pick id");
  assert.equal(result.playerPickRank, 0, "player pick rank computed");
});

// --- aggregate: per-segment n + rate ---------------------------------------

test("aggregate groups by segment key with n and agreementRate", () => {
  const results = [
    { agree: true, outcome: "win" },
    { agree: false, outcome: "win" },
    { agree: true, outcome: "loss" }
  ];
  const map = aggregate(results, (r) => r.outcome);
  assert.equal(map.win.n, 2);
  assert.equal(map.win.agreements, 1);
  assert.equal(map.win.agreementRate, 0.5);
  assert.equal(map.loss.n, 1);
  assert.equal(map.loss.agreementRate, 1);
});

// --- perCardLeads: keyed by raw id, distinct same-name not merged ----------

test("perCardLeads keys on CARD.X id and does NOT merge distinct ids sharing a name", () => {
  // Two distinct Strikes (different class) that titleFromGameId collapses to
  // "Strike" must remain two separate leads keyed by their raw id.
  const results = [
    {
      offeredIds: ["CARD.STRIKE_RED", "CARD.STRIKE_GREEN", "CARD.PICK"],
      advisorRanksById: { "CARD.STRIKE_RED": 0, "CARD.STRIKE_GREEN": 1, "CARD.PICK": 2 },
      playerPickId: "CARD.PICK",
      playerPickRank: 2
    }
  ];
  const leads = perCardLeads(results);
  const byId = new Map(leads.map((l) => [l.id, l]));
  assert.ok(byId.has("CARD.STRIKE_RED"), "red strike lead present");
  assert.ok(byId.has("CARD.STRIKE_GREEN"), "green strike lead present");
  assert.notEqual(byId.size, 1, "distinct ids sharing a display name are NOT merged");
  // RED ranked above the player's actual pick (CARD.PICK) → over-rated lead, n=1.
  assert.equal(byId.get("CARD.STRIKE_RED").n, 1);
  assert.equal(byId.get("CARD.STRIKE_RED").overRated, 1);
  // Display name attached for presentation only.
  assert.equal(typeof byId.get("CARD.STRIKE_RED").name, "string");
});

test("perCardLeads sorts by n (not raw agreement)", () => {
  // CARD.A is OFFERED (not the pick) in two decisions → n=2; CARD.B offered once.
  const results = [
    { offeredIds: ["CARD.PICK", "CARD.A", "CARD.B"], advisorRanksById: { "CARD.PICK": 2, "CARD.A": 0, "CARD.B": 1 }, playerPickId: "CARD.PICK", playerPickRank: 2 },
    { offeredIds: ["CARD.PICK", "CARD.A"], advisorRanksById: { "CARD.PICK": 1, "CARD.A": 0 }, playerPickId: "CARD.PICK", playerPickRank: 1 }
  ];
  const leads = perCardLeads(results);
  // CARD.A seen twice → n=2 → must sort before CARD.B (n=1).
  assert.equal(leads[0].id, "CARD.A");
  assert.equal(leads[0].n, 2);
  assert.ok(leads[0].n >= leads[leads.length - 1].n, "sorted by n descending");
});

// --- data-quality helpers ---------------------------------------------------

test("replayedDeckMatchesFinal returns true when replay equals final deck", () => {
  const run = {
    players: [{ deck: [{ id: "CARD.A", floor_added_to_deck: 1 }, { id: "CARD.B", floor_added_to_deck: 2 }] }]
  };
  assert.equal(typeof replayedDeckMatchesFinal(run), "boolean");
  assert.equal(replayedDeckMatchesFinal(run), true);
});

test("starterSanityFlag does not throw and returns a boolean", () => {
  const run = {
    players: [{ deck: [{ id: "CARD.A", floor_added_to_deck: 1 }] }],
    map_point_history: [[]]
  };
  assert.equal(typeof starterSanityFlag(run), "boolean");
});

// communityTopId — эталон «выбора сообщества» по Codex Elo (срез a10 персонажа,
// затем all персонажа); null, если хоть у одной карты нет надёжного Elo.
test("communityTopId picks the highest-Elo offered card from the character a10 slice", () => {
  const snapshot = {
    rowFields: ["pickRate", "offered", "elo"],
    cards: {
      slices: {
        "a10:IRONCLAD": { rows: { BASH: [30, 5000, 1700], ANGER: [20, 5000, 1650] } },
        "all:IRONCLAD": { rows: { BASH: [30, 9000, 1500], ANGER: [20, 9000, 1800], RARE_ONE: [10, 400, 1900] } }
      }
    }
  };
  assert.equal(communityTopId(["CARD.ANGER", "CARD.BASH"], "CHARACTER.IRONCLAD", snapshot), "CARD.BASH");
  // a10 без карты → берётся all-срез персонажа.
  assert.equal(communityTopId(["CARD.BASH", "CARD.RARE_ONE"], "IRONCLAD", snapshot), "CARD.RARE_ONE");
  assert.equal(communityTopId(["CARD.BASH", "CARD.UNKNOWN"], "IRONCLAD", snapshot), null);
  assert.equal(communityTopId(["CARD.BASH"], "IRONCLAD", null), null);
});

// Пропуск с учётом выбора: совет/игрок/сообщество (синтетический снимок).
test("skipComparison/skipAggregate: skip-aware choice agreement by act", () => {
  const { skipComparison, skipAggregate } = require("../scripts/calibrate-history");
  const { makeCommunity } = require("../src/advisor/review/run-review");
  const rowFields = ["pickRate", "offered", "elo"];
  const rows = { A: [10, 1000, 1500], B: [8, 1000, 1450], C: [60, 1000, 1700] };
  const community = makeCommunity({ rowFields, cards: { slices: { "a10:IRONCLAD": { rows } } } });
  const base = { character: "CHARACTER.IRONCLAD", mapPointType: "monster" };

  // Акт 2, слабый набор (пропуск ~82%): сообщество пропускает, совет тоже, игрок взял A.
  const weak = skipComparison({
    decision: { ...base, actIndex: 1, offeredIds: ["CARD.A", "CARD.B"], playerPickId: "CARD.A" },
    replay: { advisorTopId: "CARD.A" },
    full: { pick: null },
    community
  });
  assert.equal(weak.communityChoice, "SKIP");
  assert.equal(weak.choiceAgreeCommunity, true);
  assert.equal(weak.choiceAgreePlayer, false);

  // Тот же набор в акте 1: пропуск выбором сообщества не считается.
  const act1 = skipComparison({
    decision: { ...base, actIndex: 0, offeredIds: ["CARD.A", "CARD.B"], playerPickId: "CARD.A" },
    replay: { advisorTopId: "CARD.A" },
    full: { pick: "A" },
    community
  });
  assert.equal(act1.communityChoice, "CARD.A");
  assert.equal(act1.choiceAgreeCommunity, true);

  // Магазин в агрегат не попадает.
  const shop = { ...act1, rewardScreen: false, act: 1 };
  const agg = skipAggregate([{ ...weak, act: 2 }, { ...act1, act: 1 }, shop], (r) => `act${r.act}`);
  assert.equal(agg.act1.n, 1);
  assert.equal(agg.act2.advisorSkipRate, 1);
  assert.equal(agg.act2.communityChoiceSkipRate, 1);
  assert.ok(Math.abs(agg.act2.communitySkipShare - 0.82) < 1e-9);
});
