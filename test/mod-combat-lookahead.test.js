require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Взгляд на ход вперёд: следующий ход врага (мод 0.3.5: enemies[].followUp), длина боя
// (HP врагов / наш урон за ход) → ценность талантов, Слабости перед известным ударом,
// сохраняемого блока (Barricade), предупреждение о перетасовке посреди хода.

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
const strike = (n = 6) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: n, value: n, vs: [n] } });
const defend = (b = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: b, value: b } });
// Талант без чисел (как Feel No Pain): польза — только в следующих ходах.
const talent = () => card("CARD.TEST_TALENT", "Test Talent", "Power", 1, {});
const weaken = () => card("CARD.TEST_WEAKEN", "Test Weaken", "Skill", 1, { WeakPower: { base: 2 } }, { target: "AnyEnemy" });
const drawer = () => card("CARD.TEST_DRAW", "Test Draw", "Skill", 0, { Cards: { base: 3 } });

const attack = (n, hits = 1) => ({ type: "Attack", damage: n, hits, total: n * hits });

function scenario({ hp = 80, maxHp = 80, energy, hand, enemy, powers = [], drawPileCards = null, drawPile = null, discardPileCards = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp, block: 0, powers },
    drawPileCards, discardPileCards, enemies: [enemy]
  });
  if (drawPile !== null) snap.combat.drawPile = drawPile;
  return snap;
}

const foe = (hp, intents, extra = {}) => ({
  id: "MONSTER.TEST_FOE", name: "x", hp, maxHp: Math.max(hp, 60), block: 0, hittable: true, intents, powers: [], ...extra
});

test("lookahead/power: long fight, enemy not attacking → talent now (a window for it)", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike(), talent()], enemy: foe(60, [{ type: "Buff" }]) }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Test Talent"]);
  assert.ok(advice.plan.lookahead.turnsLeft >= 5, JSON.stringify(advice.plan.lookahead));
  assert.equal(advice.plan.reason, "window_power");
  assert.match(advice.detail, /окно для Test Talent/);
});

test("lookahead/power: short fight → the talent will not pay off, hit instead", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike(), talent()], enemy: foe(8, [{ type: "Buff" }]) }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike"]);
  assert.ok(advice.plan.lookahead.turnsLeft <= 2);
});

test("lookahead/weak: known strong attack next turn → Weak now; unknown next move → Strike", () => {
  const enemy = (followUp) => foe(60, [{ type: "Buff" }], { followUp });
  const known = advise(scenario({
    hp: 30, energy: 1, hand: [strike(), weaken()],
    enemy: enemy([{ move: "SMASH", certain: true, intents: [attack(24)] }])
  }));
  assert.deepEqual(known.plan.steps.map((s) => s.card), ["Test Weaken"]);
  assert.equal(known.plan.reason, "weak_before_hit");
  assert.match(known.detail, /удар 24/);
  assert.equal(known.plan.lookahead.next[0].max, 24);

  const unknown = advise(scenario({ hp: 30, energy: 1, hand: [strike(), weaken()], enemy: enemy(undefined) }));
  assert.deepEqual(unknown.plan.steps.map((s) => s.card), ["Strike"]);
});

test("lookahead/block: Barricade keeps block for a known hit next turn → stack Defends", () => {
  const enemy = foe(60, [attack(5)], { followUp: [{ move: "BIG", certain: true, intents: [attack(20)] }] });
  const hand = [defend(), defend(), defend(), strike()];
  const kept = advise(scenario({
    hp: 40, energy: 3, hand, enemy,
    powers: [{ id: "POWER.BARRICADE_POWER", name: "Barricade", amount: 1 }]
  }));
  assert.deepEqual(kept.plan.steps.map((s) => s.card), ["Defend", "Defend", "Defend"]);
  assert.match(kept.detail, /блок останется/);
  const plain = advise(scenario({ hp: 40, energy: 3, hand, enemy }));
  assert.ok(plain.plan.steps.some((s) => s.card === "Strike"), plain.plan.steps.map((s) => s.card).join(","));
});

test("lookahead/reshuffle: a draw bigger than the draw pile reshuffles the discard mid-turn", () => {
  const advice = advise(scenario({
    energy: 1, hand: [drawer(), strike()], enemy: foe(60, [attack(6)]),
    drawPile: 1, drawPileCards: [strike()], discardPileCards: [defend(), defend(), strike()]
  }));
  assert.ok(advice.plan.steps.some((s) => s.card === "Test Draw"));
  assert.equal(advice.plan.draw.reshuffle, true);
  assert.match(advice.detail, /перемешает сброс/);
});
