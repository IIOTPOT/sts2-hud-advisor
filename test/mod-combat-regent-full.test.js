const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Regent: все карты пула с моделью — числа по коду игры (Models/Cards, Models/Powers).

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
const dmg = (base, value = base) => ({ Damage: { base, value, vs: [value] } });
const strike = (v = 6) => card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, dmg(6, v));
const defend = () => card("CARD.DEFEND_SILENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const shiv = (v = 4) => card("CARD.SHIV", "Shiv", "Attack", 0, dmg(4, v), { keywords: ["Exhaust"] });
const relic = (key, extra = {}) => ({ id: `RELIC.${key}`, name: key, status: "Normal", stack: 1, state: {}, vars: {}, ...extra });
const brute = (hp, attack = 10, hits = 1, powers = []) => [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: hp, block: 0, hittable: true,
  intents: [{ type: "Attack", damage: attack, hits, total: attack * hits }], powers }];

function scenario({ hand, energy = 3, hp = 50, maxHp = 80, block = 0, relics = [], played = null, enemies, potions = [], powers = [], drawPileCards = null, exhaustPileCards = null, stars = 0, discardPileCards = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "REGENT";
  snap.run.characterId = "CHARACTER.REGENT";
  snap.run.potionSlots = 3;
  Object.assign(snap.combat, {
    energy, stars, turnState: "player", hand, handLimit: 10, potions, relics,
    playedThisTurn: played || { cards: 0, attacks: 0, skills: 0, powers: 0 },
    player: { hp, maxHp, block, powers },
    drawPile: 5, drawPileCards: drawPileCards || [strike(), defend(), strike(), defend(), strike()], discardPile: discardPileCards.length, discardPileCards,
    ...(exhaustPileCards ? { exhaustPileCards } : {}), enemies
  });
  return snap;
}
const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}


const skill = (id, name, cost, vars = {}, extra = {}) => card(id, name, "Skill", cost, vars, extra);
const totalDamage = (advice) => advice.plan.damageDealt ?? null;



const rstrike = (v = 6) => card("CARD.STRIKE_REGENT", "Strike", "Attack", 1, dmg(6, v));
const rdefend = () => card("CARD.DEFEND_REGENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const blade = (v = 10) => card("CARD.SOVEREIGN_BLADE", "Sovereign Blade", "Attack", 2, { ...dmg(10, v), Repeat: { base: 1 } });
const power = (id, amount = 1) => ({ id: `POWER.${id}`, amount });
const other = (hp, attack = 0) => ({ ...brute(hp, attack)[0], id: "MONSTER.TEST_OTHER", name: "Other" });

test("Void Form ends the turn: always last in the plan", () => {
  const vf = card("CARD.VOID_FORM", "Void Form", "Power", 3, { VoidFormPower: { base: 2, value: 2 } }, { keywords: ["Ethereal"] });
  const advice = advise(scenario({ energy: 4, hand: [vf, rstrike(), rdefend()], enemies: brute(40, 6) }));
  const order = steps(advice);
  if (order.includes("Void Form")) assert.equal(order[order.length - 1], "Void Form", order.join(" → "));
  assertInvariants(advice, 4);
});

test("Void Form in play: only the first 2 cards are free (mod shows 0 for all) — 2 of 3 Strikes at 0 energy", () => {
  const free = () => ({ ...rstrike(), cost: 0 });
  const advice = advise(scenario({ energy: 0, hand: [free(), free(), free()], powers: [power("VOID_FORM", 2)], enemies: brute(40, 5) }));
  assert.equal(steps(advice).length, 2, steps(advice).join(" → "));
});

test("Sword Sage: Sovereign Blade plays again (+1 replay) — 10 + 10 kills 20", () => {
  const advice = advise(scenario({ energy: 2, hand: [blade()], powers: [power("SWORD_SAGE", 1)], enemies: brute(20, 5) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  const without = advise(scenario({ energy: 2, hand: [blade()], enemies: brute(20, 5) }));
  assert.notEqual(without.plan.status, "lethal", without.recommendation);
});

test("Seeking Edge played this turn: Forge 7 and Sovereign Blade hits every enemy — 17 kills both", () => {
  const edge = card("CARD.SEEKING_EDGE", "Seeking Edge", "Power", 1, { Forge: { base: 7, value: 7 } });
  const advice = advise(scenario({ energy: 3, hand: [blade(), edge], enemies: [...brute(17, 5), other(17, 5)] }));
  assert.deepEqual(steps(advice), ["Seeking Edge", "Sovereign Blade"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Make It So in the discard pile: the 3rd Skill this turn returns it — played free for 6", () => {
  const mis = card("CARD.MAKE_IT_SO", "Make It So", "Attack", 0, { ...dmg(6), Cards: { base: 3, value: 3 } });
  const advice = advise(scenario({ energy: 1, hand: [rdefend()], played: { cards: 2, attacks: 0, skills: 2, powers: 0 },
    discardPileCards: [mis], enemies: brute(6, 5) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("The Sealed Throne: a star before each card — Strike, then a 1-star card at 0 stars", () => {
  const starCard = card("CARD.GUIDING_STAR", "Guiding Star", "Attack", 0, { ...dmg(12) }, { starCost: 1 });
  const advice = advise(scenario({ energy: 1, stars: 0, hand: [rstrike(), starCard], powers: [power("THE_SEALED_THRONE", 1)], enemies: brute(18, 5) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Knockout Blow: a kill gives stars (valued), invariants hold", () => {
  const ko = card("CARD.KNOCKOUT_BLOW", "Knockout Blow", "Attack", 3, { ...dmg(30), Stars: { base: 5, value: 5 } });
  const advice = advise(scenario({ energy: 3, hand: [ko], enemies: [...brute(30, 5), other(40, 5)] }));
  assertInvariants(advice, 3);
  assert.deepEqual(steps(advice), ["Knockout Blow"]);
});

test("I Am Invincible in the draw pile: block × chance it is on top at turn end (in average)", () => {
  const inv = card("CARD.I_AM_INVINCIBLE", "I Am Invincible", "Skill", 1, { Block: { base: 10, value: 10 } });
  const advice = advise(scenario({ energy: 0, hand: [rstrike()], drawPileCards: [inv, rstrike()], enemies: brute(40, 5) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail); // 10 / 2 = 5 блока в среднем
});
