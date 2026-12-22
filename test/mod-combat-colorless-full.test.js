// Бесцветные и силы зелий/событий по коду игры: Omnislice, Dark Shackles, Coordinate, Fasten, Panic Button,
// The Gambit, Prolong, Duplication, Gigantification, Gravity, Sloth. Инварианты: план ≤ энергии, нет «ничего не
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
const strike = () => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6, 6] } });
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const omnislice = () => card("CARD.OMNISLICE", "Omnislice", "Attack", 0, { Damage: { base: 8, value: 8, vs: [8, 8] } });
const shackles = () => card("CARD.DARK_SHACKLES", "Dark Shackles", "Skill", 0, { StrengthLoss: { base: 9 } },
  { target: "AnyEnemy", keywords: ["Exhaust"] });
const coordinate = () => card("CARD.COORDINATE", "Coordinate", "Skill", 1, { StrengthPower: { base: 5 } }, { target: "AnyAlly" });
const fasten = () => card("CARD.FASTEN", "Fasten", "Power", 1, { ExtraBlock: { base: 4 } });
const panic = () => card("CARD.PANIC_BUTTON", "Panic Button", "Skill", 0, { Block: { base: 30, value: 30 }, Turns: { base: 2 } },
  { keywords: ["Exhaust"] });
const gambit = () => card("CARD.THE_GAMBIT", "The Gambit", "Skill", 0, { Block: { base: 50, value: 50 } });
const brute = (hp, dmg = 10, extra = {}) => ({ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: hp, block: 0, hittable: true,
  intents: dmg ? [{ type: "Attack", damage: dmg, hits: 1, total: dmg }] : [], powers: [], ...extra });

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

test("colorless-full/omnislice: 8 to the target and the same 8 to the other enemy — both 8-HP enemies die", () => {
  const advice = advise(scenario({ energy: 0, hand: [omnislice()],
    enemies: [brute(8), { ...brute(8), id: "MONSTER.TEST_BRUTE_B", name: "Brute B" }] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 0);
});

test("colorless-full/dark shackles: −9 Strength this turn cuts a 10-damage hit to 1", () => {
  const advice = advise(scenario({ energy: 0, hand: [shackles()], enemies: [brute(60, 10)] }));
  assert.deepEqual(steps(advice), ["Dark Shackles"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 1, JSON.stringify(advice.plan));
  assertInvariants(advice, 0);
});

test("colorless-full/coordinate: +5 Strength this turn — Coordinate + Strike kills 11 HP", () => {
  const advice = advise(scenario({ energy: 2, hand: [coordinate(), strike()], enemies: [brute(11)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Coordinate", "Strike"]);
  assertInvariants(advice, 2);
});

test("colorless-full/fasten: played this turn, Defend blocks 5+4 — a 9-damage hit is fully blocked", () => {
  const advice = advise(scenario({ energy: 2, hand: [fasten(), defend()], enemies: [brute(60, 9)] }));
  assert.deepEqual(steps(advice), ["Fasten", "Defend"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assertInvariants(advice, 2);
});

test("colorless-full/panic button: card block after it is 0 — Defend first, then Panic Button", () => {
  const advice = advise(scenario({ energy: 1, hand: [panic(), defend()], enemies: [brute(60, 34)] }));
  assert.deepEqual(steps(advice), ["Defend", "Panic Button"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assertInvariants(advice, 1);
});

test("colorless-full/the gambit: never played when the attack gets past 50 block (death)", () => {
  const advice = advise(scenario({ energy: 0, hand: [gambit()], enemies: [brute(60, 55)] }));
  assert.ok(!steps(advice).includes("The Gambit"), advice.recommendation);
});

test("colorless-full/duplication: the next card plays twice — 2×Strike kills 12 HP", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemies: [brute(12)],
    powers: [{ id: "POWER.DUPLICATION_POWER", name: "Duplication", amount: 1 }] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("colorless-full/gigantification: shown ×3 on every attack, only the first one is ×3", () => {
  const big = () => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 18, vs: [18] } });
  const advice = advise(scenario({ energy: 2, hand: [big(), big()], enemies: [brute(25)],
    powers: [{ id: "POWER.GIGANTIFICATION_POWER", name: "Gigantification", amount: 1 }] }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  const ok = advise(scenario({ energy: 2, hand: [big(), big()], enemies: [brute(24)],
    powers: [{ id: "POWER.GIGANTIFICATION_POWER", name: "Gigantification", amount: 1 }] }));
  assert.equal(ok.plan.status, "lethal", ok.recommendation);
  assertInvariants(ok, 2);
});

test("colorless-full/gravity: every card played hits all enemies for N", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), defend()], enemies: [brute(14)],
    powers: [{ id: "POWER.GRAVITY_POWER", name: "Gravity", amount: 4 }] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 2);
});

test("colorless-full/sloth: at most N cards per turn — 2 played already of 3, only one more", () => {
  const advice = advise(scenario({ energy: 3, hand: [strike(), strike(), strike()], enemies: [brute(60, 0)],
    powers: [{ id: "POWER.SLOTH_POWER", name: "Sloth", amount: 3, displayAmount: 2 }] }));
  assert.equal(advice.plan.steps.length, 1, JSON.stringify(steps(advice)));
  assertInvariants(advice, 3);
});
