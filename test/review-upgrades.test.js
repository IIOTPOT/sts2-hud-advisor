require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { reconstructDeckTimeline, replayDecision, scorerInput } = require("../src/advisor/review/run-replay");
const M = require("../src/advisor/review/run-metrics");
const { makeCommunity, reviewRun, renderTerminal, renderReportMarkdown } = require("../src/advisor/review/run-review");
const { scoreRewardCards } = require("../src/advisor/reward-scorer");

// Улучшенные и зачарованные карты в офлайн-тренере: признак берётся из card_choices
// (current_upgrade_level, enchantment) — так его пишет игра. Синтетический забег.

const NIMBLE = { id: "ENCHANTMENT.NIMBLE", amount: 2 };

function stat(extra = {}) {
  return { current_hp: 60, max_hp: 80, damage_taken: 0, hp_healed: 0, current_gold: 100, gold_spent: 0, ...extra };
}

function point(type, extra = {}) {
  return { map_point_type: type, rooms: [{ room_type: type }], player_stats: [stat(extra)] };
}

const STARTERS = [
  ...Array.from({ length: 5 }, () => ({ id: "CARD.STRIKE_IRONCLAD", floor_added_to_deck: 1 })),
  ...Array.from({ length: 4 }, () => ({ id: "CARD.DEFEND_IRONCLAD", floor_added_to_deck: 1 })),
  { id: "CARD.BASH", floor_added_to_deck: 1 }
];

// эт. 1 — ancient; эт. 2 — награда: взята Expect a Fight+ (Nimble) против Fiend Fire;
// эт. 3 — костёр: улучшена Bash. Expect a Fight уже улучшена, советовать её нельзя.
// эт. 4 — награда без улучшений (Pommel Strike против Twin Strike, взята Twin Strike).
function makeRun() {
  return {
    seed: "UPG",
    build_id: "v0.111.1",
    ascension: 6,
    start_time: 1780000000,
    win: false,
    was_abandoned: false,
    game_mode: "standard",
    modifiers: [],
    players: [{
      character: "CHARACTER.IRONCLAD",
      max_potion_slot_count: 3,
      potions: [],
      deck: [
        ...STARTERS.map((c) => (c.id === "CARD.BASH" ? { ...c, current_upgrade_level: 1 } : c)),
        { id: "CARD.EXPECT_A_FIGHT", floor_added_to_deck: 2, current_upgrade_level: 1, enchantment: NIMBLE },
        { id: "CARD.TWIN_STRIKE", floor_added_to_deck: 4 }
      ]
    }],
    map_point_history: [[
      point("ancient"),
      point("monster", {
        card_choices: [
          { card: { id: "CARD.EXPECT_A_FIGHT", floor_added_to_deck: 2, current_upgrade_level: 1, enchantment: NIMBLE }, was_picked: true },
          { card: { id: "CARD.FIEND_FIRE" }, was_picked: false },
          { card: { id: "CARD.TAUNT", enchantment: NIMBLE }, was_picked: false }
        ]
      }),
      point("rest_site", { rest_site_choices: ["SMITH"], upgraded_cards: ["CARD.BASH"] }),
      point("monster", {
        card_choices: [
          { card: { id: "CARD.TWIN_STRIKE", floor_added_to_deck: 4 }, was_picked: true },
          { card: { id: "CARD.POMMEL_STRIKE" }, was_picked: false }
        ]
      })
    ]]
  };
}

test("timeline: offered cards carry upgrade level and enchantment; deck names carry «+»", () => {
  const [first, second] = reconstructDeckTimeline(makeRun());
  assert.deepEqual(first.offeredCards, [
    { id: "CARD.EXPECT_A_FIGHT", upgrades: 1, enchantment: NIMBLE },
    { id: "CARD.FIEND_FIRE", upgrades: 0, enchantment: null },
    { id: "CARD.TAUNT", upgrades: 0, enchantment: NIMBLE }
  ]);
  // К эт. 4 Expect a Fight (взята улучшенной) и Bash (улучшена на эт. 3) — с «+».
  assert.ok(second.deck.includes("Expect a Fight+"));
  assert.ok(second.deck.includes("Bash+"));
  assert.ok(!first.deck.includes("Bash+"), "до костра Bash ещё обычная");
});

test("replay passes upgraded/enchantment to the scorer, as the live HUD does", () => {
  const [decision] = reconstructDeckTimeline(makeRun());
  let inputs = null;
  const replay = replayDecision(decision, {
    scoreRewardCards: (cards, state) => {
      inputs = cards;
      return scoreRewardCards(cards, state);
    }
  });
  const eaf = inputs[0];
  assert.equal(typeof eaf, "object");
  assert.equal(eaf.name, "Expect a Fight");
  assert.equal(eaf.upgraded, true);
  assert.equal(eaf.upgrades, 1);
  assert.deepEqual(eaf.enchantment, NIMBLE);
  assert.equal(inputs[1], "Fiend Fire", "обычная карта уходит именем");
  assert.deepEqual(inputs[2].enchantment, NIMBLE);
  assert.equal(inputs[2].upgraded, undefined);
  assert.deepEqual(replay.offeredUpgrades["CARD.EXPECT_A_FIGHT"], { upgrades: 1, enchantment: NIMBLE });
  assert.equal(replay.offeredUpgrades["CARD.FIEND_FIRE"], undefined);
  // Все предложенные карты сопоставлены с рангами оценщика.
  assert.equal(Object.keys(replay.advisorRanksById).length, 3);

  // Улучшение поднимает балл той же карты в том же состоянии (причина «карта уже улучшена»).
  const state = { character: "CHARACTER.IRONCLAD", characterId: "CHARACTER.IRONCLAD", act: 2, floor: 21, hp: 60, maxHp: 80, deck: decision.deck, relics: [] };
  const plain = scoreRewardCards(["Expect a Fight"], state).ranked[0];
  const upgraded = scoreRewardCards([scorerInput("Expect a Fight", { upgrades: 1 })], state).ranked[0];
  assert.ok(upgraded.score > plain.score);
  assert.ok(upgraded.reasons.some((r) => /уже улучшена/.test(r)));
  assert.equal(scorerInput("Fiend Fire", { upgrades: 0, enchantment: null }), "Fiend Fire");
  assert.equal(scorerInput("Not A Real Card", { upgrades: 1 }), "Not A Real Card+");
});

test("smith advice skips cards taken already upgraded and upgraded removed cards", () => {
  const run = makeRun();
  const instances = M.assignUpgradeFloors(M.deckInstances(run), run);
  const eaf = instances.find((c) => c.id === "CARD.EXPECT_A_FIGHT");
  assert.equal(eaf.upgradedFrom, 2);
  assert.equal(eaf.takenUpgraded, true);
  assert.equal(instances.find((c) => c.id === "CARD.BASH").upgradedFrom, 3);

  // Elo улучшения: у Expect a Fight выше всех, но она уже улучшена (взята с «+»),
  // поэтому лучший доступный вариант на эт. 3 — Strike.
  const elo = { "CARD.EXPECT_A_FIGHT": 1900, "CARD.BASH": 1500, "CARD.STRIKE_IRONCLAD": 1600, "CARD.DEFEND_IRONCLAD": 1200 };
  const upgradeStats = (id) => (elo[id] ? { elo: elo[id] } : null);
  const m = M.computeRunMetrics(run, { upgradeStats });
  assert.equal(m.smiths.length, 1);
  assert.equal(m.smiths[0].chosenId, "CARD.BASH");
  assert.equal(m.smiths[0].bestId, "CARD.STRIKE_IRONCLAD");

  // Удалённая карта несёт свой уровень улучшения.
  const removed = makeRun();
  removed.map_point_history[0][3].player_stats[0].cards_removed = [{ id: "CARD.INFLAME", floor_added_to_deck: 1, current_upgrade_level: 1 }];
  const inst = M.assignUpgradeFloors(M.deckInstances(removed), removed);
  const inflame = inst.find((c) => c.id === "CARD.INFLAME");
  assert.equal(inflame.upgradedAtEnd, true);
  assert.equal(inflame.upgradedFrom, 1);
});

test("taken-upgraded copy does not steal the smith event of another copy", () => {
  const run = makeRun();
  run.players[0].deck.push({ id: "CARD.EXPECT_A_FIGHT", floor_added_to_deck: 1, current_upgrade_level: 1 });
  run.map_point_history[0][2].player_stats[0].upgraded_cards = ["CARD.EXPECT_A_FIGHT"];
  const inst = M.assignUpgradeFloors(M.deckInstances(run), run);
  const copies = inst.filter((c) => c.id === "CARD.EXPECT_A_FIGHT").sort((a, b) => a.added - b.added);
  assert.deepEqual(copies.map((c) => c.upgradedFrom), [3, 2]);
});

// Синтетический снимок Codex: Fiend Fire сообщество ценит выше Expect a Fight.
function snapshot() {
  const fields = ["pickRate", "winRate", "ciLo", "ciHi", "lift", "liftN", "picks", "offered", "picked", "elo"];
  const r = (pick, elo) => [pick, 50, 40, 60, null, 500, 0, 1000, pick * 10, elo];
  const rows = {
    EXPECT_A_FIGHT: r(19, 1400), FIEND_FIRE: r(24, 1700), TAUNT: r(35, 1500),
    TWIN_STRIKE: r(30, 1500), POMMEL_STRIKE: r(40, 1550)
  };
  return {
    rowFields: fields,
    dataThrough: "2026-12-01",
    skip: { pickRate: 10, elo: 1300 },
    cards: { index: {}, slices: { "a10:IRONCLAD": { rows }, "all:IRONCLAD": { rows } } }
  };
}

test("review: upgraded pick is labelled «+», marked uncertain and kept out of the top", () => {
  const review = reviewRun(makeRun(), { community: makeCommunity(snapshot()) });
  const d = review.decisions.find((x) => x.floor === 2);
  const eaf = d.options.find((o) => o.id === "CARD.EXPECT_A_FIGHT");
  assert.equal(eaf.name, "Expect a Fight+ (Nimble)");
  assert.equal(eaf.upgrades, 1);
  assert.equal(d.options.find((o) => o.id === "CARD.TAUNT").name, "Taunt (Nimble)");
  assert.equal(d.communityChoice, "CARD.FIEND_FIRE");
  assert.equal(d.upgradeCaveat, true);
  assert.ok(!review.costly.includes(d), "неуверенное расхождение не в «самых заметных»");

  // Обычное расхождение без улучшений неуверенным не считается.
  const plain = review.decisions.find((x) => x.floor === 4);
  assert.equal(plain.upgradeCaveat, false);

  const terminal = renderTerminal({ review });
  assert.match(terminal, /неуверенные: взята улучшенная или зачарованная карта/);
  const md = renderReportMarkdown({ review });
  assert.match(md, /эт\. 2 — Expect a Fight\+ \(Nimble\) против Fiend Fire/);
  assert.match(md, /Expect a Fight\+ \(Nimble\) ≠\?/);
});
