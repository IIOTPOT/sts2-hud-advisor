require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { classifyPower } = require("../src/advisor/power-effects");
const { fightPlanCoverage } = require("../src/advisor/fight-plans");

// Особые механики элит и боссов (из декомпиляции sts2.dll, только чтение) — в расчёте, не только
// текстом: порог оглушения (Plow, Shriek), Crab Rage, Surrounded (удар со спины), Sandpit, Personal
// Hive, Asleep; строка «план на бой» — в начале боя и когда механика меняет решение.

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
const strike = (n = 6, enemies = 1) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: n, value: n, vs: Array(enemies).fill(n) } });
const twin = (n = 5) => card("CARD.TWIN_STRIKE", "Twin Strike", "Attack", 1, { Damage: { base: n, value: n, vs: [n] }, Repeat: { base: 2 } });
const defend = (b = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: b, value: b } });
const attack = (n, hits = 1) => ({ type: "Attack", damage: n, hits, total: n * hits });
const pw = (id, amount, extra = {}) => ({ id: `POWER.${id}`, name: id, amount, displayAmount: amount, ...extra });

function scenario({ hp = 60, energy, hand, enemies, powers = [], turn = 3, room = "Boss" }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.room = room;
  Object.assign(snap.combat, {
    turn, energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 80, block: 0, powers },
    drawPileCards: null, discardPileCards: [],
    enemies: enemies.map((e, index) => ({ index, block: 0, hittable: true, powers: [], maxHp: e.hp, ...e }))
  });
  return snap;
}

test("bosses/plow: bring Ceremonial Beast to the stun threshold — its attack is cancelled", () => {
  const advice = advise(scenario({
    energy: 2, hand: [strike(), strike(), defend()],
    enemies: [{ id: "MONSTER.CEREMONIAL_BEAST", name: "x", hp: 30, maxHp: 252, intents: [attack(18), { type: "Buff" }], powers: [pw("PLOW_POWER", 20)] }]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike", "Strike"]);
  assert.deepEqual(advice.plan.stunned, ["Ceremonial Beast"]);
  assert.equal(advice.plan.hpLoss, 0);
  assert.equal(advice.plan.fightPlan.code, "stun_threshold");
  assert.match(advice.detail, /оглуш/);
});

test("bosses/crab rage: do not kill one crab alone (+6 Strength, 99 block to the other)", () => {
  const advice = advise(scenario({
    energy: 1, hand: [strike(12, 2)],
    enemies: [
      { id: "MONSTER.CRUSHER", name: "x", hp: 10, maxHp: 199, intents: [attack(10)], powers: [pw("CRAB_RAGE_POWER", 1)] },
      { id: "MONSTER.ROCKET", name: "y", hp: 40, maxHp: 189, intents: [attack(10)], powers: [pw("CRAB_RAGE_POWER", 1)] }
    ]
  }));
  assert.equal(advice.plan.steps[0].target, "Rocket");
  assert.deepEqual(advice.plan.kills, []);
  assert.equal(advice.plan.fightPlan.code, "crab_rage");
  assert.match(advice.plan.fightPlan.text, /обоих/);
});

test("bosses/surrounded: hitting the crab in front keeps the back attack on the weaker one", () => {
  const advice = advise(scenario({
    energy: 1, hand: [strike(6, 2)],
    powers: [pw("SURROUNDED_POWER", 1, { facing: "Right" })],
    enemies: [
      // Смотрим вправо: Crusher (BackAttackLeft) бьёт со спины ×1,5 — 21 = 14 × 1,5.
      { id: "MONSTER.CRUSHER", name: "x", hp: 30, maxHp: 199, intents: [attack(21)], powers: [pw("BACK_ATTACK_LEFT_POWER", 1)] },
      { id: "MONSTER.ROCKET", name: "y", hp: 60, maxHp: 189, intents: [attack(20)], powers: [pw("BACK_ATTACK_RIGHT_POWER", 1)] }
    ]
  }));
  assert.equal(advice.plan.steps[0].target, "Rocket");
  assert.equal(advice.plan.facing, "Right");
  assert.equal(advice.plan.fightPlan.code, "surrounded");
});

test("bosses/sandpit: one turn left — Frantic Escape before anything else", () => {
  const advice = advise(scenario({
    energy: 1, hand: [card("CARD.FRANTIC_ESCAPE", "Frantic Escape", "Status", 1, {}), strike()],
    enemies: [{ id: "MONSTER.THE_INSATIABLE", name: "x", hp: 250, maxHp: 321, intents: [attack(10)], powers: [pw("SANDPIT_POWER", 1)] }]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Frantic Escape"]);
  assert.equal(advice.plan.fightPlan.code, "sandpit");
  assert.match(advice.detail, /Frantic Escape/);
});

test("bosses/personal hive: every attack hit adds statuses — one big hit over two small", () => {
  const advice = advise(scenario({
    energy: 1, hand: [twin(5), strike(10)], room: "Elite",
    enemies: [{ id: "MONSTER.ENTOMANCER", name: "x", hp: 120, maxHp: 145, intents: [{ type: "Buff" }], powers: [pw("PERSONAL_HIVE_POWER", 1)] }]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike"]);
  assert.equal(advice.plan.fightPlan.code, "hive");
});

test("bosses/asleep: a small hit would wake Lagavulin Matriarch early — not worth it", () => {
  const advice = advise(scenario({
    energy: 1, hand: [strike(), defend()],
    enemies: [{ id: "MONSTER.LAGAVULIN_MATRIARCH", name: "x", hp: 222, maxHp: 222, intents: [{ type: "Sleep" }], powers: [pw("ASLEEP_POWER", 3), pw("PLATING_POWER", 12)] }]
  }));
  assert.ok(!advice.plan.steps.some((s) => s.card === "Strike"), advice.plan.steps.map((s) => s.card).join(","));
  assert.equal(advice.plan.fightPlan.code, "asleep");
  assert.match(advice.detail, /разбудит/);
});

test("bosses/fight plan: turn-cap elite — one line at the start of the fight", () => {
  const advice = advise(scenario({
    turn: 1, energy: 1, hand: [strike()], room: "Elite",
    enemies: [{ id: "MONSTER.SKULKING_COLONY", name: "x", hp: 80, maxHp: 80, intents: [attack(8)], powers: [pw("HARDENED_SHELL_POWER", 15)] }]
  }));
  assert.equal(advice.plan.fightPlan.code, "turn_cap");
  assert.equal(advice.plan.fightPlan.show, true);
  assert.match(advice.plan.fightPlan.text, /15 урона за ход/);
  assert.match(advice.detail, /^План на бой: /);
});

test("bosses/coverage: every elite/boss power is classified, every encounter has a plan line", () => {
  const cov = fightPlanCoverage();
  assert.equal(cov.encounters.length, 24);
  assert.deepEqual(cov.unknownPowers, []);
  for (const e of cov.encounters) assert.ok(e.plans.length > 0 || e.plain, `${e.encounter}: no plan`);
  for (const id of ["CRAB_RAGE_POWER", "SANDPIT_POWER", "SURROUNDED_POWER"]) {
    assert.equal(classifyPower(id).category, "modeled", id);
  }
});
