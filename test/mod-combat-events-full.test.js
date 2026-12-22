// События, статусы и силы от врагов по коду игры: Mad Science (тип + бонус Tinker Time, мод 0.3.12),
// Enlightenment, Whistle, Clash, Feeding Frenzy, Disintegration. Инварианты: план ≤ энергии, нет «ничего не
// играть» при полезных ходах, летал не пропущен.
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
const strike = () => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const MAD_VARS = {
  Damage: { base: 12, value: 12, vs: [12] }, Block: { base: 8, value: 8 }, SappingWeak: { base: 2 }, SappingVulnerable: { base: 2 },
  ViolenceHits: { base: 3 }, ChokingDamage: { base: 6 }, EnergizedEnergy: { base: 2 }, WisdomCards: { base: 3 },
  ExpertiseStrength: { base: 2 }, ExpertiseDexterity: { base: 2 }, CuriousReduction: { base: 1 }
};
const mad = (type, rider) => card("CARD.MAD_SCIENCE", "Mad Science", type, 1, MAD_VARS,
  { rider, target: type === "Attack" ? "AnyEnemy" : "Self" });
const brute = (hp, dmg = 10) => ({ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: hp, block: 0, hittable: true,
  intents: dmg ? [{ type: "Attack", damage: dmg, hits: 1, total: dmg }] : [], powers: [] });

function scenario({ hand, energy = 3, enemies, hp = 60, powers = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "IRONCLAD";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [], orbs: [], orbSlots: 0,
    player: { hp, maxHp: 75, block: 0, powers },
    drawPile: 10, drawPileCards: [], discardPile: 0, discardPileCards: [],
    enemies: enemies || [brute(60)]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("events-full/mad science attack + Violence: 12 × 3 hits kills 36 HP", () => {
  const advice = advise(scenario({ energy: 1, hand: [mad("Attack", "Violence")], enemies: [brute(36)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("events-full/mad science attack without a rider: one hit, no Strength/Dexterity, no extra energy", () => {
  const advice = advise(scenario({ energy: 1, hand: [mad("Attack", "None")], enemies: [brute(13)] }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
});

test("events-full/mad science skill + Energized: 8 block and +2 energy pay for two Defends", () => {
  const advice = advise(scenario({ energy: 1, hand: [mad("Skill", "Energized"), defend(), defend()], enemies: [brute(60, 18)] }));
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assert.equal(steps(advice)[0], "Mad Science");
  assertInvariants(advice, 1);
});

test("events-full/mad science power + Expertise: +2 Strength before the Strike kills 8 HP", () => {
  const advice = advise(scenario({ energy: 2, hand: [mad("Power", "Expertise"), strike()], enemies: [brute(8)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Mad Science", "Strike"]);
  assertInvariants(advice, 2);
});

test("events-full/enlightenment: hand costs drop to 1 — a 3-cost attack fits in 1 energy", () => {
  const big = card("CARD.BLUDGEON", "Bludgeon", "Attack", 3, { Damage: { base: 32, value: 32, vs: [32] } });
  const enl = card("CARD.ENLIGHTENMENT", "Enlightenment", "Skill", 0, {}, { keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 1, hand: [enl, big], enemies: [brute(30)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Enlightenment", "Bludgeon"]);
  assertInvariants(advice, 1);
});

test("events-full/whistle: the stunned enemy skips its attack — no HP lost", () => {
  const whistle = card("CARD.WHISTLE", "Whistle", "Attack", 2, { Damage: { base: 33, value: 33, vs: [33] } }, { keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 2, hand: [whistle], enemies: [brute(80, 20)] }));
  assert.deepEqual(steps(advice), ["Whistle"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
});

test("events-full/clash: playable once the Defend has left the hand — Defend, then Clash", () => {
  const clash = card("CARD.CLASH", "Clash", "Attack", 0, { Damage: { base: 14, value: 14, vs: [14] } }, { canPlay: false });
  const advice = advise(scenario({ energy: 1, hand: [clash, defend()], enemies: [brute(14, 0)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Defend", "Clash"]);
  assertInvariants(advice, 1);
});

test("events-full/feeding frenzy: +5 Strength this turn — Strike kills 11 HP", () => {
  const ff = card("CARD.FEEDING_FRENZY", "Feeding Frenzy", "Skill", 0, { StrengthPower: { base: 5 } });
  const advice = advise(scenario({ energy: 1, hand: [ff, strike()], enemies: [brute(11)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("events-full/disintegration: 6 damage to you at the end of your turn, before the enemy attack", () => {
  const advice = advise(scenario({ energy: 0, hand: [], enemies: [brute(60, 0)],
    powers: [{ id: "POWER.DISINTEGRATION_POWER", name: "Disintegration", amount: 6 }] }));
  assert.equal(advice.plan.hpLoss, 6, JSON.stringify(advice.plan));
});
