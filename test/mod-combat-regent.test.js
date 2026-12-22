require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Regent: звёзды — ресурс хода (PlayerCombatState.Stars, в бою не сбрасывается), starCost — цена карты;
// Forge — +урон Sovereign Blade (ForgeCmd); «Next turn, …» (EnergyNextTurn/DrawCardsNextTurn…) — не сейчас.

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
const venerate = () => card("CARD.VENERATE", "Venerate", "Skill", 1, { Stars: { base: 2 } });
const fallingStar = (canPlay = true) => card("CARD.FALLING_STAR", "Falling Star", "Attack", 0, { Damage: { base: 8, value: 8, vs: [8] } }, { starCost: 2, canPlay });
const gatherLight = () => card("CARD.GATHER_LIGHT", "Gather Light", "Skill", 1, { Block: { base: 8, value: 8 }, Stars: { base: 1 } });
const refineBlade = () => card("CARD.REFINE_BLADE", "Refine Blade", "Skill", 1, { Forge: { base: 8 }, Energy: { base: 1 } });
const blade = () => card("CARD.SOVEREIGN_BLADE", "Sovereign Blade", "Attack", 2, { Damage: { base: 10, value: 10, vs: [10] }, Repeat: { base: 1 } });
const guidingStar = () => card("CARD.GUIDING_STAR", "Guiding Star", "Attack", 1, { Damage: { base: 12, value: 12, vs: [12] }, Cards: { base: 2 } }, { starCost: 1 });
const strike = () => card("CARD.STRIKE_REGENT", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = () => card("CARD.DEFEND_REGENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });

function scenario({ hand, energy = 3, stars = 0, hp = 60, enemy = {}, drawPileCards = [strike(), defend()] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "REGENT";
  Object.assign(snap.combat, {
    energy, stars, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 75, block: 0, powers: [] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 0, discardPileCards: [],
    enemies: [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 70, maxHp: 70, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 6, hits: 1, total: 6 }], powers: [], ...enemy }]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("regent/coverage: stars, forge and next-turn cards are exact; Knockout Blow (stars on a kill) too", () => {
  for (const id of ["CARD.VENERATE", "CARD.GATHER_LIGHT", "CARD.REFINE_BLADE", "CARD.CHARGE_BATTERY", "CARD.GLITTERSTREAM"]) {
    assert.notEqual(cardEffect(id).category, "approx", id);
  }
  assert.equal(cardEffect("CARD.KNOCKOUT_BLOW").category, "modeled"); // звёзды за убийство — в оценку хода
});

test("regent/stars: Venerate first, then the star card it pays for (locked at 0 stars)", () => {
  const advice = advise(scenario({ hand: [venerate(), fallingStar(false), defend()], energy: 1, stars: 0 }));
  assert.deepEqual(steps(advice), ["Venerate", "Falling Star"], advice.recommendation);
  assertInvariants(advice, 1);
});

test("regent/star budget: 3 stars pay for one Falling Star, not two", () => {
  const advice = advise(scenario({ hand: [fallingStar(), fallingStar()], energy: 3, stars: 3 }));
  assert.equal(steps(advice).filter((c) => c === "Falling Star").length, 1, steps(advice).join(","));
});

test("regent/forge: Refine Blade before Sovereign Blade — the blade hits 18", () => {
  const advice = advise(scenario({ hand: [refineBlade(), blade()], energy: 3 }));
  assert.deepEqual(steps(advice), ["Refine Blade", "Sovereign Blade"], advice.recommendation);
  assert.match(advice.recommendation, /[Уу]рон 18/);
  assertInvariants(advice, 3);
});

test("regent/next turn: Guiding Star draws next turn — no draw now, no draw-first headline", () => {
  const advice = advise(scenario({ hand: [guidingStar(), strike()], energy: 2, stars: 1 }));
  assert.doesNotMatch(advice.recommendation, /добор/);
  assert.equal(advice.plan.draw, null);
  assertInvariants(advice, 2);
});

test("regent/gather light: block 8 + a star covers the 6 incoming", () => {
  const advice = advise(scenario({ hand: [gatherLight(), strike()], energy: 1 }));
  assert.deepEqual(steps(advice), ["Gather Light"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0);
});
