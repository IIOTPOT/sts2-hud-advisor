require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Силы и выборы Ironclad по коду игры (advice/power-model.js + simulate): сила в бою и сыгранная в этом ходу —
// одни правила. Feel No Pain — блок за сожжённую карту; Cruelty — +N% к Уязвимости; Rage — блок за Атаку;
// Setup Strike — временная Сила после удара; Unrelenting — следующая Атака даром; Fiend Fire — удар за каждую
// сожжённую карту руки; Inferno — урон всем за свою потерю HP; Plating — блок в конце хода; Stampede — случайная
// Атака руки в конце хода; Mangle — −Сила цели; Stomp — −1 к цене за Атаку; Not Yet — лечение.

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
const strike = () => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6, 6, 6] } });
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const wound = () => card("CARD.WOUND", "Wound", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable"] });
const feelNoPain = () => card("CARD.FEEL_NO_PAIN", "Feel No Pain", "Power", 1, { Power: { base: 3 } });
const trueGritPlus = () => card("CARD.TRUE_GRIT", "True Grit+", "Skill", 1, { Block: { base: 9, value: 9 } }, { upgraded: true, keywords: ["Exhaust"] });
const burningPact = () => card("CARD.BURNING_PACT", "Burning Pact", "Skill", 1, { Cards: { base: 2 } }, { keywords: ["Exhaust"] });
const cruelty = () => card("CARD.CRUELTY", "Cruelty", "Power", 1, { CrueltyPower: { base: 25 } });
const rage = () => card("CARD.RAGE", "Rage", "Skill", 0, { Power: { base: 3 } });
const setupStrike = () => card("CARD.SETUP_STRIKE", "Setup Strike", "Attack", 1, { Damage: { base: 7, value: 7, vs: [7] }, StrengthPower: { base: 3 } });
const unrelenting = () => card("CARD.UNRELENTING", "Unrelenting", "Attack", 2, { Damage: { base: 14, value: 14, vs: [14] } });
const fiendFire = () => card("CARD.FIEND_FIRE", "Fiend Fire", "Attack", 2, { Damage: { base: 7, value: 7, vs: [7] } }, { keywords: ["Exhaust"] });
const inferno = () => card("CARD.INFERNO", "Inferno", "Power", 1, { InfernoPower: { base: 6 } });
const bloodletting = () => card("CARD.BLOODLETTING", "Bloodletting", "Skill", 0, { HpLoss: { base: 3 }, Energy: { base: 2 } });
const mangle = () => card("CARD.MANGLE", "Mangle", "Attack", 3, { Damage: { base: 20, value: 20, vs: [20] }, StrengthLoss: { base: 10 } });
const stomp = () => card("CARD.STOMP", "Stomp", "Attack", 3, { Damage: { base: 12, value: 12, vs: [12, 12] } }, { target: "AllEnemies" });
const notYet = () => card("CARD.NOT_YET", "Not Yet", "Skill", 2, { Heal: { base: 10 } }, { keywords: ["Exhaust"] });
const power = (key, amount) => ({ id: `POWER.${key}_POWER`, name: key, amount });
const foe = (hp, attack = 6, name = "Brute", extra = {}) => ({ id: `MONSTER.TEST_${name.toUpperCase()}`, name, hp, maxHp: 80, block: 0, hittable: true,
  intents: attack ? [{ type: "Attack", damage: attack, hits: 1, total: attack }] : [{ type: "Buff" }], powers: [], ...extra });

function scenario({ hand, energy = 3, hp = 60, maxHp = 80, enemies = [foe(80)], powers = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "IRONCLAD";
  Object.assign(snap.combat, {
    energy, maxEnergy: 3, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp, block: 0, powers },
    drawPile: 3, drawPileCards: [strike(), defend(), strike()], discardPile: 0, discardPileCards: [], enemies
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.some((s) => !s.generated)) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("ironclad-powers/coverage: the modeled Ironclad cards are exact; Stampede/Juggernaut are «avg»", () => {
  for (const id of ["CARD.FEEL_NO_PAIN", "CARD.CRUELTY", "CARD.STONE_ARMOR", "CARD.VICIOUS", "CARD.RUPTURE", "CARD.RAGE",
    "CARD.SETUP_STRIKE", "CARD.INFERNO", "CARD.UNMOVABLE", "CARD.UNRELENTING", "CARD.CRIMSON_MANTLE", "CARD.PYRE",
    "CARD.BARRICADE", "CARD.DEMON_FORM", "CARD.DARK_EMBRACE", "CARD.MANGLE", "CARD.AGGRESSION", "CARD.ONE_TWO_PUNCH",
    "CARD.BATTLE_TRANCE", "CARD.TRUE_GRIT", "CARD.BURNING_PACT", "CARD.BRAND", "CARD.FIEND_FIRE", "CARD.HEADBUTT",
    "CARD.ANGER", "CARD.WHIRLWIND", "CARD.STOMP", "CARD.NOT_YET"]) {
    assert.ok(["game", "modeled"].includes(cardEffect(id).category), `${id}: ${cardEffect(id).category}`);
  }
  assert.equal(cardEffect("CARD.STAMPEDE").category, "avg");
});

test("ironclad-powers/true grit+: burns the Wound (named), Feel No Pain played this turn adds 3 block", () => {
  const advice = advise(scenario({ hand: [feelNoPain(), trueGritPlus(), wound()], energy: 2, enemies: [foe(80, 12)] }));
  assert.deepEqual(steps(advice), ["Feel No Pain", "True Grit+"], advice.recommendation);
  const grit = advice.plan.steps.find((s) => s.card === "True Grit+");
  assert.equal(grit.choice, "сжечь Wound");
  // 9 блока + 3 (Feel No Pain: Wound) + 3 (сам True Grit+ сгорает: Exhaust) = 15 ≥ 12.
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 2);
});

test("ironclad-powers/burning pact: the choice is the status, not a card of the plan", () => {
  const advice = advise(scenario({ hand: [burningPact(), strike(), wound()], energy: 2, enemies: [foe(80, 4)] }));
  const pact = advice.plan.steps.find((s) => s.card === "Burning Pact");
  if (pact) assert.equal(pact.choice, "сжечь Wound");
  assertInvariants(advice, 2);
});

test("ironclad-powers/cruelty: played this turn raises Vulnerable to ×1.75 — Cruelty → Strike kills 10 on a Vulnerable enemy", () => {
  const vulnFoe = foe(10, 12, "Brute", { powers: [{ id: "POWER.VULNERABLE_POWER", name: "Vulnerable", amount: 2 }] });
  const s = strike();
  s.vars.Damage.vs = [9];
  const advice = advise(scenario({ hand: [cruelty(), s], energy: 2, enemies: [vulnFoe] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Cruelty", "Strike"]);
});

test("ironclad-powers/rage: 3 block per Attack after it — Rage → Strike → Strike blocks a 6 hit", () => {
  const advice = advise(scenario({ hand: [rage(), strike(), strike()], energy: 2, enemies: [foe(80, 6)] }));
  assert.deepEqual(steps(advice), ["Rage", "Strike", "Strike"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 2);
});

test("ironclad-powers/setup strike: +3 Strength after its own hit — Setup Strike → Strike = 7 + 9 kills 16", () => {
  const kill = advise(scenario({ hand: [strike(), setupStrike()], energy: 2, enemies: [foe(16, 12)] }));
  assert.equal(kill.plan.status, "lethal", kill.recommendation);
  assert.deepEqual(steps(kill), ["Setup Strike", "Strike"]);
  const short = advise(scenario({ hand: [strike(), setupStrike()], energy: 2, enemies: [foe(17, 12)] }));
  assert.notEqual(short.plan.status, "lethal", short.recommendation);
});

test("ironclad-powers/unrelenting: the next Attack is free — Unrelenting + Strike + Strike on 3 energy", () => {
  const advice = advise(scenario({ hand: [unrelenting(), strike(), strike()], energy: 3, enemies: [foe(26, 10)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.equal(steps(advice)[0], "Unrelenting");
  assert.equal(advice.plan.steps.length, 3);
  assertInvariants(advice, 3);
});

test("ironclad-powers/fiend fire: one hit per other card in hand — 3 cards → 21 kills 21", () => {
  const advice = advise(scenario({ hand: [fiendFire(), defend(), defend(), wound()], energy: 2, enemies: [foe(21, 12)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Fiend Fire"]);
});

test("ironclad-powers/fiend fire: never planned before cards it would burn", () => {
  const advice = advise(scenario({ hand: [fiendFire(), strike()], energy: 3, enemies: [foe(80, 5)] }));
  const order = steps(advice);
  if (order.includes("Fiend Fire") && order.includes("Strike")) assert.ok(order.indexOf("Strike") < order.indexOf("Fiend Fire"), order.join(" → "));
});

test("ironclad-powers/inferno: own HP loss on your turn deals 6 to every enemy — Inferno → Bloodletting kills two 6-HP enemies", () => {
  const advice = advise(scenario({ hand: [inferno(), bloodletting()], energy: 1, enemies: [foe(6, 5, "Left"), foe(6, 5, "Right")] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("ironclad-powers/plating in play: end-of-turn block covers a 4 hit with no cards played", () => {
  const advice = advise(scenario({ hand: [strike()], energy: 1, enemies: [foe(80, 4)], powers: [power("PLATING", 4)] }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("ironclad-powers/stampede in play: the only Attack left in hand is auto-played at end of turn", () => {
  const advice = advise(scenario({ hand: [strike(), defend()], energy: 1, enemies: [foe(6, 5)], powers: [power("STAMPEDE", 1)] }));
  assert.ok(steps(advice).some((s) => /\(Stampede\)/.test(s)) || advice.plan.status === "lethal", advice.recommendation);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("ironclad-powers/mangle: −10 Strength on the target this turn — a 12 hit becomes 2", () => {
  const advice = advise(scenario({ hand: [mangle()], energy: 3, enemies: [foe(80, 12)] }));
  assert.deepEqual(steps(advice), ["Mangle"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 2, advice.detail);
});

test("ironclad-powers/stomp: 1 cheaper per Attack played before it — Strike, Strike, Stomp on 3 energy", () => {
  const advice = advise(scenario({ hand: [stomp(), strike(), strike()], energy: 3, enemies: [foe(24, 10)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Strike", "Strike", "Stomp"]);
  assertInvariants(advice, 3);
});

test("ironclad-powers/not yet: the heal is counted, capped by max HP", () => {
  const advice = advise(scenario({ hand: [notYet()], energy: 2, hp: 20, maxHp: 80, enemies: [foe(80, 0)] }));
  assert.deepEqual(steps(advice), ["Not Yet"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, -10, advice.detail);
  assert.match(advice.detail, /вылечишь 10 HP/);
});
