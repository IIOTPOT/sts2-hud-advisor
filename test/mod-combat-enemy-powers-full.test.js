require("./helpers/ru");
// Силы врагов по коду игры (power-effects.js): все силы монстров и наложенные тобой — с моделью. Летал не
// объявляется, если сила его срывает; штраф за действие (Galvanic, Withering Presence, Chains of Binding) —
// в плане и с пометкой. Инварианты: план ≤ энергии, нет «ничего не играть» при полезных ходах, летал не пропущен.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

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
const strike = (n = 6, extra = {}) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: n, value: n, vs: [n] } }, extra);
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const inflame = () => card("CARD.INFLAME", "Inflame", "Power", 1, { StrengthPower: { base: 2, value: 2 } }, { affliction: "AFFLICTION.GALVANIZED", afflictionAmount: 6 });
const power = (key, amount, extra = {}) => ({ id: `POWER.${key}_POWER`, name: key, amount, displayAmount: amount, ...extra });
const foe = (name, hp, dmg = 10, powers = [], extra = {}) => ({ id: `MONSTER.TEST_${name.toUpperCase()}`, name, hp, maxHp: hp, block: 0, hittable: true,
  intents: dmg ? [{ type: "Attack", damage: dmg, hits: 1, total: dmg }] : [], powers, ...extra });

function scenario({ hand, energy = 3, enemies, hp = 60, powers = [], played = null }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "IRONCLAD";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [], orbs: [], orbSlots: 0,
    player: { hp, maxHp: 75, block: 0, powers },
    drawPile: 10, drawPileCards: [], discardPile: 0, discardPileCards: [],
    enemies
  });
  if (played) snap.combat.playedThisTurn = played;
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("enemy-powers/your own Strangle on the enemy no longer blocks the lethal call", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemies: [foe("Brute", 6, 10, [power("STRANGLE", 2)])] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("enemy-powers/your Sic 'Em, Oblivion, Hang, Poison, Doom on the enemy: lethal is still called", () => {
  for (const key of ["SIC_EM", "OBLIVION", "HANG", "POISON", "DOOM", "DEBILITATE", "KNOCKDOWN", "TAG_TEAM", "FLANKING", "CONQUEROR", "SOULBOUND"]) {
    const advice = advise(scenario({ energy: 1, hand: [strike()], enemies: [foe("Brute", 6, 10, [power(key, 1)])] }));
    assert.equal(advice.plan.status, "lethal", `${key}: ${advice.recommendation}`);
  }
});

test("enemy-powers/Burrowed: break all its block — it is stunned, its attack is gone", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike()], enemies: [foe("Tunneler", 40, 20, [power("BURROWED", 1)], { block: 10 })] }));
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assertInvariants(advice, 2);
});

test("enemy-powers/Ravenous: killing the other enemy stuns the slug this turn", () => {
  const advice = advise(scenario({ hp: 30, energy: 1, hand: [strike()],
    enemies: [foe("Slug", 40, 15, [power("RAVENOUS", 3)]), foe("Small", 6, 5)] }));
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assert.match(advice.plan.steps[0].target, /Small/);
});

test("enemy-powers/Galvanic: a Power card costs 6 HP through no block", () => {
  const advice = advise(scenario({ energy: 1, hand: [inflame()], enemies: [foe("Spark", 60, 0, [power("GALVANIC", 6)])] }));
  if (steps(advice).includes("Inflame")) assert.equal(advice.plan.hpLoss, 6, JSON.stringify(advice.plan));
  assert.match(advice.detail, /Сила — 6 урона/);
});

test("enemy-powers/Withering Presence: the next card adds Wither — 3 damage at end of turn", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemies: [foe("Aeonglass", 30, 0, [power("WITHERING_PRESENCE", 1)])] }));
  assert.deepEqual(steps(advice), ["Strike"]);
  assert.equal(advice.plan.hpLoss, 3, JSON.stringify(advice.plan));
});

test("enemy-powers/Chains of Binding: only one Bound card per turn — no false lethal", () => {
  const bound = { affliction: "AFFLICTION.BOUND", afflictionAmount: 1 };
  const advice = advise(scenario({ energy: 2, hand: [strike(6, bound), strike(6, bound)], powers: [power("CHAINS_OF_BINDING", 1)],
    enemies: [foe("Binder", 12, 5)], played: { cards: 0, attacks: 0, skills: 0, powers: 0, bound: 0 } }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Strike"]);
  assert.equal(advice.plan.fightPlan?.code, "chains");
  assert.equal(advice.plan.fightPlan.active, true);
});

test("enemy-powers/Chains of Binding: a Bound card already played — the other Bound card stays", () => {
  const bound = { affliction: "AFFLICTION.BOUND", afflictionAmount: 1 };
  const advice = advise(scenario({ energy: 2, hand: [strike(6, bound), defend()], powers: [power("CHAINS_OF_BINDING", 1)],
    enemies: [foe("Binder", 6, 5)], played: { cards: 1, attacks: 1, skills: 0, powers: 0, bound: 1 } }));
  assert.ok(!steps(advice).includes("Strike"), JSON.stringify(advice.plan.steps));
});

test("enemy-powers/Chains of Binding without card afflictions (old mod): no lethal promise, check note", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike()], powers: [power("CHAINS_OF_BINDING", 1)], enemies: [foe("Binder", 12, 5)] }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.match(advice.detail, /мод 0\.3\.13/);
});

test("enemy-powers/Imbalanced: fully blocking its attack is worth it (it will be stunned)", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike(), defend()], enemies: [foe("Bowlbug", 40, 5, [power("IMBALANCED", 1)])] }));
  assert.deepEqual(steps(advice), ["Defend"]);
  assert.equal(advice.plan.hpLoss, 0);
});

test("enemy-powers/Paper Cuts: blocking beats chip damage when a hit would cost max HP", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike(), defend()], enemies: [foe("Cutter", 40, 5, [power("PAPER_CUTS", 2)])] }));
  assert.deepEqual(steps(advice), ["Defend"]);
});
