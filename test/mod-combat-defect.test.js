require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Defect: сферы по коду игры (Models/Orbs, OrbCmd): канал в полные ячейки вызывает переднюю сферу;
// в конце хода, до атак врагов, Lightning бьёт (3+Focus), Frost даёт блок (2+Focus), Dark копит.
// Мод ≥ 0.3.7 отдаёт combat.orbs (передняя — первой, значения с Focus) и combat.orbSlots.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function advise(snap) {
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 1500 }), {});
  assert.ok(analysis, "combat advice");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const card = (id, name, type, cost, vars, extra = {}) => ({
  id, name, type, cost, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const zap = () => card("CARD.ZAP", "Zap", "Skill", 1, {});
const dualcast = () => card("CARD.DUALCAST", "Dualcast", "Skill", 1, {});
const coolheaded = () => card("CARD.COOLHEADED", "Coolheaded", "Skill", 1, { Cards: { base: 1 } });
const glacier = () => card("CARD.GLACIER", "Glacier", "Skill", 2, { Block: { base: 6, value: 6 } });
const strike = () => card("CARD.STRIKE_DEFECT", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = () => card("CARD.DEFEND_DEFECT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const tempest = () => card("CARD.TEMPEST", "Tempest", "Skill", 0, {}, { costsX: true });
const orb = (type, passive, evoke) => ({ id: `ORB.${type}_ORB`, passive, evoke });

function scenario({ hand, energy = 3, orbs = [], orbSlots = 3, enemies, hp = 60, block = 0, drawPileCards = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "DEFECT";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [], orbs, orbSlots,
    player: { hp, maxHp: 75, block, powers: [] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 0, discardPileCards: [],
    enemies: enemies || [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 60, maxHp: 60, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 10, hits: 1, total: 10 }], powers: [] }]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("defect/coverage: orb cards are exact, random orbs (Chaos) are in average", () => {
  for (const id of ["CARD.ZAP", "CARD.DUALCAST", "CARD.COOLHEADED", "CARD.GLACIER", "CARD.BALL_LIGHTNING", "CARD.TEMPEST"]) {
    assert.notEqual(cardEffect(id).category, "approx", id);
  }
  assert.equal(cardEffect("CARD.CHAOS").category, "avg");
});

test("defect/zap: an empty slot — Lightning channels and hits 3 at the end of the turn", () => {
  const advice = advise(scenario({ hand: [zap(), strike()], energy: 2 }));
  assert.deepEqual(steps(advice).sort(), ["Strike", "Zap"]);
  // Strike 6 + Lightning passive 3 = 9.
  assert.match(advice.recommendation, /[Уу]рон 9/);
  assertInvariants(advice, 2);
});

test("defect/full slots: Zap evokes the front Frost (+5 block) — the passives then block 2+2", () => {
  const advice = advise(scenario({
    hand: [zap()], energy: 1, orbs: [orb("FROST", 2, 5), orb("FROST", 2, 5), orb("FROST", 2, 5)]
  }));
  assert.deepEqual(steps(advice), ["Zap"]);
  // Evoke Frost 5, then passives: Frost 2 + Frost 2 (block) and the new Lightning 3 (damage).
  assert.equal(advice.plan.blockGained, 9, JSON.stringify(advice.plan));
  assert.equal(advice.plan.hpLoss, 1);
  assert.match(advice.detail, /Сферы: вызов Frost \+5 блока; в конце хода блок 4, урон 3/);
});

test("defect/dualcast: the front Lightning (evoke 8) twice kills a 15-HP enemy", () => {
  const advice = advise(scenario({
    hand: [dualcast(), defend()], energy: 1, orbs: [orb("LIGHTNING", 3, 8)],
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 15, maxHp: 30, block: 0, hittable: true, intents: [{ type: "Attack", damage: 12, hits: 1, total: 12 }], powers: [] }]
  }));
  assert.deepEqual(steps(advice), ["Dualcast"], advice.recommendation);
  assert.equal(advice.plan.kills.length, 1);
  assert.equal(advice.plan.hpLoss, 0);
});

test("defect/frost under attack: Glacier (6 block + 2 Frost) outblocks Defend + Zap", () => {
  const advice = advise(scenario({
    hand: [glacier(), defend(), zap()], energy: 2,
    enemies: [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 80, maxHp: 80, block: 0, hittable: true, intents: [{ type: "Attack", damage: 11, hits: 1, total: 11 }], powers: [] }]
  }));
  // Glacier: 6 + Frost passive 2 + 2 = 10 block.
  assert.deepEqual(steps(advice), ["Glacier"], advice.recommendation);
  assert.equal(advice.plan.blockGained, 10);
  assertInvariants(advice, 2);
});

test("defect/tempest X: 3 energy → 3 Lightning, one slot full of Frost is evoked", () => {
  const advice = advise(scenario({ hand: [tempest()], energy: 3, orbs: [orb("FROST", 2, 5)], orbSlots: 3 }));
  assert.deepEqual(steps(advice), ["Tempest"]);
  // Channel 3: slots 3 with 1 Frost → third channel evokes Frost (+5 block); passives: 3 Lightning × 3.
  assert.equal(advice.plan.blockGained, 5, JSON.stringify(advice.plan));
  assert.match(advice.recommendation, /[Уу]рон 9/);
});

test("defect/two enemies: Lightning passive splits as an expectation, never claims a kill", () => {
  const two = [
    { id: "MONSTER.TEST_A", name: "A", hp: 2, maxHp: 20, block: 0, hittable: true, intents: [{ type: "Attack", damage: 4, hits: 1, total: 4 }], powers: [] },
    { id: "MONSTER.TEST_B", name: "B", hp: 2, maxHp: 20, block: 0, hittable: true, intents: [{ type: "Attack", damage: 4, hits: 1, total: 4 }], powers: [] }
  ];
  const advice = advise(scenario({ hand: [zap()], energy: 1, enemies: two }));
  assert.equal(advice.plan.kills.length, 0, JSON.stringify(advice.plan.kills));
  assertInvariants(advice, 1);
});
