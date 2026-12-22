require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Силы и выборы Regent по коду игры: Vigor — ко всем ударам первой Атаки (превью мода уже включает Vigor из
// начала хода в каждую атаку руки); Child of the Stars — блок за потраченные звёзды; Black Hole — урон всем за
// трату/получение звёзд; Crush Under — −Сила всем; Reflect — заблокированный урон атакующему; Begone — карта
// руки → Minion Strike сразу в ход; Pillar of Creation — блок за созданную карту; Orbit — энергия за 4
// потраченные; Guards — свободные карты → Minion Sacrifice; Heavenly Drill — X ударов, от 4 — вдвое.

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
const strike = (dmg = 6) => card("CARD.STRIKE_REGENT", "Strike", "Attack", 1, { Damage: { base: 6, value: dmg, vs: [dmg, dmg, dmg] } });
const defend = () => card("CARD.DEFEND_REGENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const wound = () => card("CARD.WOUND", "Wound", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable"] });
const patter = () => card("CARD.PATTER", "Patter", "Skill", 1, { Block: { base: 8, value: 8 }, VigorPower: { base: 2 } });
const crushUnder = () => card("CARD.CRUSH_UNDER", "Crush Under", "Attack", 1, { Damage: { base: 8, value: 8, vs: [8, 8] }, StrengthLoss: { base: 1 } }, { target: "AllEnemies" });
const reflect = () => card("CARD.REFLECT", "Reflect", "Skill", 1, { Block: { base: 15, value: 15 } });
const begone = () => card("CARD.BEGONE", "Begone", "Skill", 1, {});
const collision = () => card("CARD.COLLISION_COURSE", "Collision Course", "Attack", 0, { Damage: { base: 10, value: 10, vs: [10] } });
const guards = () => card("CARD.GUARDS", "Guards", "Skill", 2, {}, { keywords: ["Exhaust"] });
const drill = () => card("CARD.HEAVENLY_DRILL", "Heavenly Drill", "Attack", 0, { Damage: { base: 8, value: 8, vs: [8] }, Energy: { base: 4 } }, { costsX: true });
const starStrike = () => ({ ...strike(), name: "Star Strike", starCost: 2 });
const power = (key, amount, extra = {}) => ({ id: `POWER.${key}_POWER`, name: key, amount, ...extra });
const foe = (hp, attack = 6, name = "Brute", extra = {}) => ({ id: `MONSTER.TEST_${name.toUpperCase()}`, name, hp, maxHp: 80, block: 0, hittable: true,
  intents: attack ? [{ type: "Attack", damage: attack, hits: 1, total: attack }] : [{ type: "Buff" }], powers: [], ...extra });

function scenario({ hand, energy = 3, stars = 0, hp = 60, enemies = [foe(80)], powers = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "REGENT";
  Object.assign(snap.combat, {
    energy, maxEnergy: 3, stars, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 80, block: 0, powers },
    drawPile: 3, drawPileCards: [strike(), defend(), strike()], discardPile: 0, discardPileCards: [], enemies
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.some((s) => !s.generated)) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("regent-powers/coverage: modeled Regent cards are exact; random colorless cards are «avg»", () => {
  for (const id of ["CARD.PATTER", "CARD.REFLECT", "CARD.CHILD_OF_THE_STARS", "CARD.CONVERGENCE", "CARD.SPECTRUM_SHIFT",
    "CARD.CRUSH_UNDER", "CARD.PILLAR_OF_CREATION", "CARD.FURNACE", "CARD.BLACK_HOLE", "CARD.PARRY", "CARD.CONQUEROR",
    "CARD.TYRANNY", "CARD.ARSENAL", "CARD.GENESIS", "CARD.MONARCHS_GAZE", "CARD.ORBIT", "CARD.COSMIC_INDIFFERENCE",
    "CARD.BEGONE", "CARD.CHARGE", "CARD.COLLISION_COURSE", "CARD.GUARDS", "CARD.HEAVENLY_DRILL", "CARD.PARTICLE_WALL"]) {
    assert.ok(["game", "modeled"].includes(cardEffect(id).category), `${id}: ${cardEffect(id).category}`);
  }
  assert.equal(cardEffect("CARD.MANIFEST_AUTHORITY").category, "avg");
});

test("regent-powers/patter: Vigor played this turn goes to the next Attack — Patter → Strike = 8 kills 8, not 9", () => {
  const kill = advise(scenario({ hand: [patter(), strike()], energy: 2, enemies: [foe(8, 12)] }));
  assert.equal(kill.plan.status, "lethal", kill.recommendation);
  assert.deepEqual(steps(kill), ["Patter", "Strike"]);
  const short = advise(scenario({ hand: [patter(), strike()], energy: 2, enemies: [foe(9, 12)] }));
  assert.notEqual(short.plan.status, "lethal", short.recommendation);
});

test("regent-powers/vigor in play: the preview adds it to every Attack, only the first keeps it — 8 + 6 = 14", () => {
  const kill = advise(scenario({ hand: [strike(8), strike(8)], energy: 2, enemies: [foe(14, 12)], powers: [power("VIGOR", 2)] }));
  assert.equal(kill.plan.status, "lethal", kill.recommendation);
  const short = advise(scenario({ hand: [strike(8), strike(8)], energy: 2, enemies: [foe(15, 12)], powers: [power("VIGOR", 2)] }));
  assert.notEqual(short.plan.status, "lethal", short.recommendation);
});

test("regent-powers/child of the stars: 2 block per star spent — a 2-star card blocks a 4 hit", () => {
  const advice = advise(scenario({ hand: [starStrike()], energy: 1, stars: 2, enemies: [foe(80, 4)], powers: [power("CHILD_OF_THE_STARS", 2)] }));
  assert.equal(advice.plan.steps.length, 1, advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("regent-powers/black hole: spending stars deals 3 to every enemy — two 3-HP enemies die", () => {
  const s = starStrike();
  s.vars.Damage.vs = [6, 6];
  const advice = advise(scenario({ hand: [s], energy: 1, stars: 2, enemies: [foe(3, 5, "Left"), foe(3, 5, "Right")], powers: [power("BLACK_HOLE", 3)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("regent-powers/crush under: −1 Strength to every enemy for its attack", () => {
  const advice = advise(scenario({ hand: [crushUnder()], energy: 1, enemies: [foe(80, 5, "Left"), foe(80, 5, "Right")] }));
  assert.deepEqual(steps(advice), ["Crush Under"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 8, advice.detail);
});

test("regent-powers/reflect: 15 block, the blocked 10 goes back — no HP lost", () => {
  const advice = advise(scenario({ hand: [reflect()], energy: 1, enemies: [foe(80, 10)] }));
  assert.deepEqual(steps(advice), ["Reflect"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("regent-powers/begone: the Wound becomes a Minion Strike played at once (named)", () => {
  const advice = advise(scenario({ hand: [begone(), wound()], energy: 1, enemies: [foe(6, 12)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.ok(steps(advice).includes("Minion Strike"), steps(advice).join(" → "));
  assert.ok(advice.plan.steps.some((s) => s.choice === "превратить Wound"), JSON.stringify(advice.plan.steps));
});

test("regent-powers/pillar of creation: Collision Course's Debris is a generated card — 2 block", () => {
  const advice = advise(scenario({ hand: [collision()], energy: 0, enemies: [foe(80, 2)], powers: [power("PILLAR_OF_CREATION", 2)] }));
  assert.deepEqual(steps(advice), ["Collision Course"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("regent-powers/orbit: 1 energy left to the trigger — four Strikes on 3 energy", () => {
  const advice = advise(scenario({ hand: [strike(), strike(), strike(), strike()], energy: 3, enemies: [foe(24, 12)],
    powers: [power("ORBIT", 1, { displayAmount: 1 })] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.equal(advice.plan.steps.length, 4);
  assertInvariants(advice, 3);
});

test("regent-powers/guards: free cards become Minion Sacrifice — 2 × 7 block", () => {
  const advice = advise(scenario({ hand: [guards(), wound(), wound()], energy: 2, enemies: [foe(80, 14)] }));
  assert.equal(advice.plan.steps.length, 1, advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("regent-powers/heavenly drill: X = 4 doubles the hits — 8 × 8 = 64", () => {
  const advice = advise(scenario({ hand: [drill()], energy: 4, enemies: [foe(64, 12)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});
