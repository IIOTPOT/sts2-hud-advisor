const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Закрытые ограничения боевой модели: цена под Void Form и лишние розыгрыши из мода 0.3.15, цель
// Transfigure, скидка Melancholy за убийства хода, зелье в другого врага, созданная карта без энергии.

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
const strike = (n = 6) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: n, value: n, vs: [n, n] } });
const defend = (b = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: b, value: b } });
const attack = (n, hits = 1) => ({ type: "Attack", damage: n, hits, total: n * hits });

function scenario({ hp = 80, maxHp = 80, energy = 3, hand, enemies, powers = [], potions = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions,
    player: { hp, maxHp, block: 0, powers },
    drawPileCards: [strike(), strike(), strike(), defend(), defend()], discardPileCards: [], enemies
  });
  return snap;
}

const foe = (hp, dmgIn, index = 0, name = "Foe") => ({
  index, id: `MONSTER.TEST_${name.toUpperCase()}`, name, hp, maxHp: 100, block: 0, hittable: true, powers: [],
  intents: dmgIn ? [attack(dmgIn)] : []
});
const hit = (id, name, cost, n, extra = {}) => card(id, name, "Attack", cost, { Damage: { base: n, value: n, vs: [n, n] } }, extra);
const power = (id, amount) => ({ id: `POWER.${id}_POWER`, name: id, amount });
const names = (advice) => advice.plan.steps.map((s) => s.card);

test("Void Form: past the free card the price is the mod's localCost (upgrades included), not the printed one", () => {
  const bash = (localCost) => hit("CARD.BASH", "Bash", 0, 8, { localCost });
  const run = (localCost) => advise(scenario({ energy: 1, hand: [bash(localCost), bash(localCost)], powers: [power("VOID_FORM", 1)], enemies: [foe(16, 10)] }));
  assert.equal(run(1).plan.status, "lethal", run(1).detail);
  assert.notEqual(run(undefined).plan.status, "lethal", "old mod: printed cost 2");
});

test("extra plays from the mod: a card with one replay hits twice", () => {
  const advice = advise(scenario({ energy: 1, hand: [{ ...strike(), replays: 1 }], enemies: [foe(12, 10)] }));
  assert.equal(advice.plan.status, "lethal", advice.detail);
});

test("extra plays: Sword Sage already sits in Sovereign Blade's replay count — not counted twice", () => {
  const blade = { ...hit("CARD.SOVEREIGN_BLADE", "Sovereign Blade", 1, 10), replays: 1 };
  const run = (hp) => advise(scenario({ energy: 1, hand: [blade], powers: [power("SWORD_SAGE", 1)], enemies: [foe(hp, 10)] }));
  assert.equal(run(20).plan.status, "lethal");
  assert.notEqual(run(21).plan.status, "lethal");
});

test("Transfigure doubles the best card of the plan, not the next one in order: Vulnerable first, then the big hit twice", () => {
  const transfigure = card("CARD.TRANSFIGURE", "Transfigure", "Skill", 1, { Energy: { base: 1 } }, { keywords: ["Exhaust"] });
  const vuln = hit("CARD.BASH", "Bash", 1, 4, { vars: { Damage: { base: 4, value: 4, vs: [4] }, VulnerablePower: { base: 2, value: 2 } } });
  const big = hit("CARD.TEST_BIG", "Big", 1, 16);
  const advice = advise(scenario({ energy: 4, hand: [vuln, big, transfigure], enemies: [foe(52, 10)] }));
  assert.deepEqual(names(advice), ["Bash", "Transfigure", "Test Big ×2"]);
  assert.equal(advice.plan.status, "lethal", advice.detail);
});

test("Melancholy is cheaper by the kills made before it: kill, then 13 block on the same 3 energy", () => {
  const melancholy = card("CARD.MELANCHOLY", "Melancholy", "Skill", 3, { Block: { base: 13, value: 13 }, Energy: { base: 1, value: 1 } });
  const advice = advise(scenario({ energy: 3, hand: [melancholy, strike()], enemies: [foe(6, 5, 0, "Small"), foe(90, 13, 1, "Large")] }));
  assert.deepEqual(names(advice), ["Strike", "Melancholy"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  // Без убийства скидки нет — оба не сыграть.
  const none = advise(scenario({ energy: 3, hand: [melancholy, strike()], enemies: [foe(60, 5, 0, "Small"), foe(90, 13, 1, "Large")] }));
  assert.equal(none.plan.steps.length, 1, names(none).join(", "));
});

test("a potion may aim at another enemy than the cards: Weak on the heavy hitter, strikes kill the small one", () => {
  const weak = { id: "POTION.WEAK_POTION", name: "Weak Potion", vars: { WeakPower: { base: 3, value: 3 } } };
  const advice = advise(scenario({ hp: 35, energy: 2, hand: [strike(), strike()], potions: [weak], enemies: [foe(12, 10, 0, "Small"), foe(90, 30, 1, "Large")] }));
  const targets = Object.fromEntries(advice.plan.steps.map((s) => [s.card, s.target]));
  assert.equal(targets["Weak Potion"], "Test Large", JSON.stringify(advice.plan.steps));
  assert.equal(targets.Strike, "Test Small");
});

test("a created card that costs energy is worth little with none left: Defend over Manifest Authority's 0-energy gift", () => {
  const manifest = card("CARD.MANIFEST_AUTHORITY", "Manifest Authority", "Skill", 1, { Block: { base: 7, value: 7 } });
  const plain = card("CARD.TEST_BLOCK", "Plain Block", "Skill", 1, { Block: { base: 8, value: 8 } });
  const advice = advise(scenario({ energy: 1, hand: [manifest, plain], enemies: [foe(90, 20)] }));
  assert.deepEqual(names(advice), ["Test Block"]);
});
