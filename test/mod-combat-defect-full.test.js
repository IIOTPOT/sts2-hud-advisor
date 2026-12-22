// Defect: полный пул по коду игры — Focus в ходу, статусы (Smokestack), Echo Form, Subroutine, Synthesis,
// Buffer, Chill, Shatter, Hailstorm, условный Dismantle. Инварианты: план ≤ энергии, нет «ничего не играть» при
// полезных ходах, летал не пропущен.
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
const strike = () => card("CARD.STRIKE_DEFECT", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = () => card("CARD.DEFEND_DEFECT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const zap = () => card("CARD.ZAP", "Zap", "Skill", 1, {});
const defragment = () => card("CARD.DEFRAGMENT", "Defragment", "Power", 1, { FocusPower: { base: 1 } });
const hotfix = () => card("CARD.HOTFIX", "Hotfix", "Skill", 0, { FocusPower: { base: 2 } });
const dismantle = (vs = 8) => card("CARD.DISMANTLE", "Dismantle", "Attack", 1, { Damage: { base: 8, value: 8, vs: [vs] } });
const turbo = () => card("CARD.TURBO", "TURBO", "Skill", 0, { Energy: { base: 2 } });
const synthesis = () => card("CARD.SYNTHESIS", "Synthesis", "Attack", 2, { Damage: { base: 14, value: 14, vs: [14] } });
const chill = () => card("CARD.CHILL", "Chill", "Skill", 0, {}, { keywords: ["Exhaust"] });
const shatter = () => card("CARD.SHATTER", "Shatter", "Attack", 1, { Damage: { base: 7, value: 7, vs: [7] } }, { target: "AllEnemies" });
const hailstorm = () => card("CARD.HAILSTORM", "Hailstorm", "Power", 1, { HailstormPower: { base: 6 } });
const orb = (type, passive, evoke) => ({ id: `ORB.${type}_ORB`, passive, evoke });
const brute = (hp, dmg = 10, powers = []) => [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: hp, block: 0, hittable: true,
  intents: dmg ? [{ type: "Attack", damage: dmg, hits: 1, total: dmg }] : [], powers }];

function scenario({ hand, energy = 3, orbs = [], orbSlots = 3, enemies, hp = 60, powers = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "DEFECT";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [], orbs, orbSlots,
    player: { hp, maxHp: 75, block: 0, powers },
    drawPile: 10, drawPileCards: [], discardPile: 0, discardPileCards: [],
    enemies: enemies || brute(60)
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("defect-full/defragment: +1 Focus raises the Lightning passive 3 → 4 — exactly lethal on 4 HP", () => {
  const advice = advise(scenario({ energy: 1, hand: [defragment()], orbs: [orb("LIGHTNING", 3, 8)], enemies: brute(4) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("defect-full/hotfix: temporary +2 Focus raises Frost passive 2 → 4 this turn", () => {
  const advice = advise(scenario({ energy: 0, hand: [hotfix()], orbs: [orb("FROST", 2, 5)], enemies: brute(60, 4) }));
  assert.deepEqual(steps(advice), ["Hotfix"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assertInvariants(advice, 0);
});

test("defect-full/dismantle: one hit on a non-Vulnerable target, two on a Vulnerable one", () => {
  const plain = advise(scenario({ energy: 1, hand: [dismantle()], enemies: brute(16, 0) }));
  assert.notEqual(plain.plan.status, "lethal", plain.recommendation);
  const vuln = advise(scenario({ energy: 1, hand: [dismantle(12)],
    enemies: brute(24, 0, [{ id: "POWER.VULNERABLE_POWER", name: "Vulnerable", amount: 2 }]) }));
  assert.equal(vuln.plan.status, "lethal", vuln.recommendation);
  assertInvariants(vuln, 1);
});

test("defect-full/echo form: the first card of the turn plays twice — 2×Strike kills 12 HP", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemies: brute(12),
    powers: [{ id: "POWER.ECHO_FORM_POWER", name: "Echo Form", amount: 1 }] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("defect-full/smokestack: TURBO's Void hits every enemy for 5 — and gives the energy for Strike", () => {
  const advice = advise(scenario({ energy: 1, hand: [turbo(), strike(), strike()], enemies: brute(17),
    powers: [{ id: "POWER.SMOKESTACK_POWER", name: "Smokestack", amount: 5 }] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.ok(steps(advice).includes("TURBO"), steps(advice).join(","));
  assertInvariants(advice, 1);
});

test("defect-full/subroutine: a Power card refunds 1 energy — Defragment then Strike on 1 energy", () => {
  const advice = advise(scenario({ energy: 1, hand: [defragment(), strike()], orbs: [orb("LIGHTNING", 3, 8)], enemies: brute(10),
    powers: [{ id: "POWER.SUBROUTINE_POWER", name: "Subroutine", amount: 1 }] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Defragment", "Strike"]);
  assertInvariants(advice, 1);
});

test("defect-full/synthesis: the next Power is free — Synthesis then Hailstorm on 2 energy", () => {
  const advice = advise(scenario({ energy: 2, hand: [synthesis(), hailstorm()], orbs: [orb("FROST", 2, 5)], enemies: brute(20, 0) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Synthesis", "Hailstorm"]);
  assertInvariants(advice, 2);
});

test("defect-full/buffer: the next HP loss is prevented — no HP lost to a single hit", () => {
  const advice = advise(scenario({ energy: 0, hand: [], enemies: brute(60, 10),
    powers: [{ id: "POWER.BUFFER_POWER", name: "Buffer", amount: 1 }] }));
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
});

test("defect-full/chill: a Frost per enemy — two enemies, two Frost passives block 4", () => {
  const two = [...brute(30, 3), { ...brute(30, 1)[0], id: "MONSTER.TEST_BRUTE_B", name: "Brute B" }];
  const advice = advise(scenario({ energy: 0, hand: [chill()], enemies: two }));
  assert.deepEqual(steps(advice), ["Chill"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, JSON.stringify(advice.plan));
  assertInvariants(advice, 0);
});

test("defect-full/shatter: 7 to all + every orb evoked twice (Lightning 8×2) kills 23 HP", () => {
  const advice = advise(scenario({ energy: 1, hand: [shatter()], orbs: [orb("LIGHTNING", 3, 8)], enemies: brute(23) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});

test("defect-full/never idle: Defend + Zap under attack is still a plan", () => {
  const advice = advise(scenario({ energy: 2, hand: [defend(), zap()], enemies: brute(60, 8) }));
  assert.ok(advice.plan.steps.length > 0, advice.recommendation);
  assertInvariants(advice, 2);
});
