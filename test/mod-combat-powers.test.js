require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { classifyPower, monsterPowerCoverage } = require("../src/advisor/power-effects");

// Силы врагов, меняющие получаемый урон (живой баг: ложный «Летал» по Экзоскелету с «Живучестью» 9).
// combat-exoskeleton-hard-to-kill.json — живой снимок мода 0.3.0 с той ситуации.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function advise(snap) {
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: NOW }), {});
  assert.ok(analysis, "combat advice");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const strike = (dmg = 6) => ({
  id: "CARD.STRIKE_IRONCLAD", name: "Strike", type: "Attack", cost: 1, canPlay: true, target: "AnyEnemy", keywords: [],
  vars: { Damage: { base: dmg, value: dmg, vs: [dmg] } }
});
const defend = (block = 5) => ({
  id: "CARD.DEFEND_IRONCLAD", name: "Defend", type: "Skill", cost: 1, canPlay: true, target: "Self", keywords: [],
  vars: { Block: { base: block, value: block } }
});

function oneEnemy({ hp = 50, energy = 2, hand, enemyHp, intents, powers }) {
  const snap = fixture("combat-block.json");
  snap.run.hp = hp;
  snap.combat.energy = energy;
  snap.combat.turnState = "player";
  snap.combat.player = { hp, maxHp: 80, block: 0, powers: [] };
  snap.combat.hand = hand;
  snap.combat.enemies = [{
    id: "MONSTER.JAW_WORM", name: "x", hp: enemyHp, maxHp: 44, block: 0, hittable: true, intents, powers
  }];
  return snap;
}

test("powers/exoskeleton: Hard To Kill 9 → no false lethal; cheap hits beat one big hit; no block vs a buff", () => {
  const advice = advise(fixture("combat-exoskeleton-hard-to-kill.json"));
  assert.doesNotMatch(advice.recommendation, /Летал|Убийство/);
  assert.equal(advice.plan.lethal, false);
  const cards = advice.plan.steps.map((s) => s.card);
  assert.deepEqual(cards, ["Strike", "Strike"], cards.join(","));
  assert.match(advice.detail, /не больше 9 HP за удар/);
  assert.match(advice.detail, /потеряешь 0 HP \(останется 53\)/);
});

test("powers/thorns: retaliation is part of the HP loss", () => {
  const advice = advise(oneEnemy({
    hand: [strike(), strike()], enemyHp: 40,
    intents: [{ type: "Attack", damage: 5, hits: 1, total: 5 }],
    powers: [{ id: "POWER.THORNS_POWER", name: "loc:Thorns", amount: 3 }]
  }));
  assert.equal(advice.plan.hpLoss, 11, "5 from the attack + 2 hits × 3 thorns");
  assert.match(advice.detail, /потеряешь 11 HP/);
});

test("powers/thorns: a 'lethal' that kills you on thorns is not a lethal", () => {
  const advice = advise(oneEnemy({
    hp: 3, energy: 1, hand: [strike()], enemyHp: 6,
    intents: [{ type: "Buff" }],
    powers: [{ id: "POWER.THORNS_POWER", name: "loc:Thorns", amount: 5 }]
  }));
  assert.doesNotMatch(advice.recommendation, /Летал|Убийство/);
  assert.equal(advice.plan.steps.length, 0, "do not attack into lethal thorns");
});

test("powers/unknown: unknown power on the target → no 'Летал', cautious wording", () => {
  const advice = advise(oneEnemy({
    hand: [strike(), strike()], enemyHp: 10,
    intents: [{ type: "Attack", damage: 5, hits: 1, total: 5 }],
    // Сила, которой нет в разборе (Sandpit теперь смоделирован — пример заменён на выдуманную).
    powers: [{ id: "POWER.TEST_MYSTERY_POWER", name: "Зыбучий песок", amount: 1 }]
  }));
  assert.doesNotMatch(advice.recommendation + advice.detail, /Летал|Убийство/);
  assert.match(advice.recommendation, /проверь/);
  assert.match(advice.detail, /Зыбучий песок/);
  assert.equal(advice.plan.status, "caution");
  assert.deepEqual(advice.plan.caution.map((c) => c.power), ["Зыбучий песок"]);
});

test("powers/no final kill: a summon-on-death enemy is never called a lethal", () => {
  const advice = advise(oneEnemy({
    hand: [strike(), strike()], enemyHp: 10,
    intents: [{ type: "Attack", damage: 5, hits: 1, total: 5 }],
    powers: [{ id: "POWER.STOCK_POWER", name: "loc:Stock", amount: 1 }]
  }));
  assert.doesNotMatch(advice.recommendation + advice.detail, /Летал|Убийство/);
  assert.match(advice.detail, /loc:Stock/);
});

test("powers/slippery: the first hit only takes 1 HP", () => {
  const advice = advise(oneEnemy({
    hand: [strike(), strike()], enemyHp: 10,
    intents: [{ type: "Buff" }],
    powers: [{ id: "POWER.SLIPPERY_POWER", name: "loc:Slippery", amount: 1 }]
  }));
  assert.doesNotMatch(advice.recommendation, /Летал|Убийство/);
  assert.equal(advice.plan.lethal, false);
});

test("powers/one card: Ringing limits the plan to one card", () => {
  const snap = oneEnemy({
    hp: 20, hand: [strike(), defend(), defend()], energy: 3, enemyHp: 40,
    intents: [{ type: "Attack", damage: 12, hits: 1, total: 12 }],
    powers: []
  });
  snap.combat.player.powers = [{ id: "POWER.RINGING_POWER", name: "loc:Ringing", amount: 1 }];
  const advice = advise(snap);
  assert.equal(advice.plan.steps.length, 1);
  assert.equal(advice.plan.steps[0].card, "Defend");
});

test("powers/coverage: every enemy power (68 monster powers + 19 more you put on enemies) is classified, none unknown", () => {
  const { counts, byCategory } = monsterPowerCoverage();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  assert.equal(total, 87);
  assert.equal(counts.unknown, 0, JSON.stringify(byCategory.unknown));
  assert.equal(classifyPower("POWER.HARD_TO_KILL_POWER").category, "modeled");
  assert.equal(classifyPower("POWER.NOT_A_REAL_POWER").category, "unknown");
});
