require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Карты, меняющие ресурсы хода: энергия и добор (живой баг: план «1 Luminesce» и всё, хотя после неё
// появляется 2 энергии на Defend / Twin Strike / Flame Barrier+).
// combat-luminesce-energy.json — живой снимок мода 0.3.3 с той ситуации (HP 33, энергия 0/3).

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function advise(snap) {
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: snap.ts + 1500 }), {});
  assert.ok(analysis, "combat advice");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  assert.equal(analysis.combat, advice.plan, "structured plan in the payload");
  return advice;
}

const card = (id, name, type, cost, vars, extra = {}) => ({
  id, name, type, cost, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const strike = () => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = (block = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: block, value: block } });
const luminesce = () => card("CARD.LUMINESCE", "Luminesce", "Skill", 0, { Energy: { base: 2, preview: 2 } },
  { keywords: ["Exhaust", "Retain"] });
const pommel = () => card("CARD.POMMEL_STRIKE", "Pommel Strike", "Attack", 1,
  { Damage: { base: 9, value: 9, vs: [9] }, Cards: { base: 1 } });
const injury = () => card("CARD.INJURY", "Injury", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable"], target: "None" });

function oneEnemy({ hp = 50, energy = 3, hand, enemyHp = 40, intents, drawPileCards, discardPileCards = [] }) {
  const snap = fixture("combat-block.json");
  snap.ts = 1797700000000;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10,
    player: { hp, maxHp: 80, block: 0, powers: [] },
    drawPile: drawPileCards ? drawPileCards.length : 10,
    drawPileCards: drawPileCards || null,
    discardPileCards
  });
  snap.combat.enemies = [{
    id: "MONSTER.JAW_WORM", name: "x", hp: enemyHp, maxHp: 44, block: 0, hittable: true, intents, powers: []
  }];
  return snap;
}

test("resources/luminesce (live): energy card first, then cards bought with that energy", () => {
  const advice = advise(fixture("combat-luminesce-energy.json"));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.equal(cards[0], "Luminesce", cards.join(","));
  assert.ok(cards.length >= 2, `the plan goes on after Luminesce: ${cards.join(",")}`);
  assert.equal(advice.plan.energyGained, 2);
  assert.equal(advice.plan.energyUsed, 2, "spends the gained energy");
  // Входящий 4, HP 33: либо Flame Barrier+, либо Twin Strike + Defend — и причина названа.
  const fb = cards.includes("Flame Barrier");
  const twinDefend = cards.includes("Twin Strike") && cards.includes("Defend");
  assert.ok(fb !== twinDefend, `one of the two reasonable lines: ${cards.join(",")}`);
  assert.equal(advice.plan.hpLoss, 0, "the 4 incoming is blocked either way");
  assert.match(advice.detail, /Luminesce/);
  assert.match(advice.detail, /энерги/);
  assert.doesNotMatch(advice.recommendation, /^Хороший ход/, "the headline names the action, not a bare 'good move'");
  assert.match(advice.recommendation, /Luminesce|энерги/i);
});

test("resources/energy-saves: under a lethal threat the energy card unlocks the block", () => {
  const advice = advise(oneEnemy({
    hp: 6, energy: 0,
    hand: [luminesce(), { ...defend(), canPlay: false }, { ...defend(), canPlay: false }],
    intents: [{ type: "Attack", damage: 10, hits: 1, total: 10 }]
  }));
  assert.notEqual(advice.plan.status, "doomed");
  assert.equal(advice.plan.survives, true);
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Luminesce", "Defend", "Defend"]);
  assert.equal(advice.plan.hpLoss, 0);
});

test("resources/draw-risk: a draw card over a draw pile with curses names the risk and is provisional", () => {
  const advice = advise(oneEnemy({
    energy: 3,
    hand: [pommel(), strike()],
    intents: [{ type: "Attack", damage: 6, hits: 1, total: 6 }],
    drawPileCards: [injury(), injury(), injury(), strike(), defend()]
  }));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.equal(cards[0], "Pommel Strike", "draw first when nothing needs the energy first");
  assert.ok(advice.plan.draw, "draw block in the plan");
  assert.equal(advice.plan.draw.cards, 1);
  assert.equal(advice.plan.draw.pileSize, 5);
  assert.ok(Math.abs(advice.plan.draw.harmful - 0.6) < 1e-9, `3 of 5 are curses: ${advice.plan.draw.harmful}`);
  assert.ok(advice.plan.draw.useful > 0 && advice.plan.draw.useful <= 0.4 + 1e-9);
  assert.equal(advice.plan.provisional, true);
  assert.ok(advice.plan.steps.slice(1).every((s) => s.provisional === true), "steps after the draw are provisional");
  assert.equal(advice.plan.steps[0].provisional, false);
  assert.match(advice.recommendation, /^Сначала Pommel Strike: добор 1/);
  assert.match(advice.detail, /проклят|статус/i);
  assert.match(advice.detail, /после добора пересчитаю/);
});

test("resources/draw-vs-block: all energy needed for the saving block → block, no draw", () => {
  const advice = advise(oneEnemy({
    hp: 6, energy: 2,
    hand: [pommel(), defend(), defend()],
    intents: [{ type: "Attack", damage: 12, hits: 1, total: 12 }],
    drawPileCards: [defend(), defend(), strike()]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Defend", "Defend"]);
  assert.equal(advice.plan.survives, true);
  assert.equal(advice.plan.draw, null);
});

test("resources/draw-after-block: energy covers the block and the draw → draw first, the block still fits", () => {
  const advice = advise(oneEnemy({
    hp: 6, energy: 3,
    hand: [pommel(), defend(), defend()],
    intents: [{ type: "Attack", damage: 12, hits: 1, total: 12 }],
    drawPileCards: [defend(), defend(), strike()]
  }));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.deepEqual(cards, ["Pommel Strike", "Defend", "Defend"], cards.join(","));
  assert.equal(advice.plan.survives, true);
});

test("resources/old mod: unknown draw pile still plans, without probabilities", () => {
  const advice = advise(oneEnemy({
    energy: 1,
    hand: [pommel()],
    intents: [{ type: "Attack", damage: 3, hits: 1, total: 3 }]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Pommel Strike"]);
  assert.equal(advice.plan.draw.useful, null);
});
