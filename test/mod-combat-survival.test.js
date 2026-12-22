require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { autoKey, createAutoRefresh } = require("../src/advisor/auto-hud");

// Выживание прежде урона и фаза хода (отзыв игрока, бой с Kin Priest при HP 7/80).
// combat-kin-priest-lethal-threat.json — живой снимок мода 0.3 с той самой ситуации.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function advise(snap) {
  const mod = interpretSnapshot(snap, { now: NOW });
  assert.equal(mod.status, "ok", JSON.stringify(mod.errors));
  const analysis = buildModAnalysis(mod, {});
  assert.ok(analysis, "combat advice");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const strike = (dmg = 6, enemies = 1) => ({
  id: "CARD.STRIKE_IRONCLAD", name: "Strike", type: "Attack", cost: 1, canPlay: true, target: "AnyEnemy", keywords: [],
  vars: { Damage: { base: dmg, value: dmg, vs: Array(enemies).fill(dmg) } }
});
const defend = (block = 5) => ({
  id: "CARD.DEFEND_IRONCLAD", name: "Defend", type: "Skill", cost: 1, canPlay: true, target: "Self", keywords: [],
  vars: { Block: { base: block, value: block } }
});
const enemy = (id, hp, intents, extra = {}) => ({
  id, name: id, hp, maxHp: Math.max(hp, 40), block: 0, hittable: true, powers: [], intents, ...extra
});
const attack = (damage, hits = 1) => ({ type: "Attack", damage, hits, total: damage * hits });

function scenario({ hp, maxHp = 80, energy = 1, hand, enemies, potions, room }) {
  const snap = fixture("combat-block.json");
  snap.run.hp = hp;
  snap.run.maxHp = maxHp;
  if (room) snap.run.room = room;
  snap.combat.energy = energy;
  snap.combat.player = { hp, maxHp, block: 0, powers: [] };
  snap.combat.hand = hand;
  snap.combat.enemies = enemies;
  snap.combat.turnState = "player";
  if (potions) snap.combat.potions = potions;
  return snap;
}

test("survival/screenshot: 7 HP vs 27 incoming, no block cards → says it is lethal, no cheerful plan", () => {
  const advice = advise(fixture("combat-kin-priest-lethal-threat.json"));
  assert.match(advice.recommendation, /^Смертельно/);
  assert.match(advice.recommendation, /27/);
  assert.match(advice.recommendation, /HP 7/);
  assert.doesNotMatch(advice.recommendation, /Хороший ход/);
  assert.match(advice.detail, /не выжить/);
  assert.match(advice.detail, /Kin Priest/, "best chance goes into the leader");
  assert.equal(advice.plan.survives, false);
});

test("survival/leader: killing the leader makes minions flee → that is the way out", () => {
  const snap = fixture("combat-kin-priest-lethal-threat.json");
  snap.combat.enemies[2].hp = 30; // Kin Priest достаётся Bash → Twin Strike (35)
  const advice = advise(snap);
  assert.equal(advice.plan.survives, true);
  assert.match(advice.recommendation, /Kin Priest/);
  assert.match(advice.detail, /сбегут|разбегутся/);
  assert.match(advice.detail, /потеряешь 0 HP \(останется 7\)/);
});

test("survival/low HP: block card and attack of equal cost → block", () => {
  const advice = advise(scenario({
    hp: 12, hand: [strike(), defend()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, [attack(10)])]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Defend"]);
  assert.match(advice.detail, /потеряешь 5 HP \(останется 7\)/);
});

test("survival/kill the only attacker instead of blocking", () => {
  const advice = advise(scenario({
    hp: 20, hand: [strike(6, 2), defend()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, [{ type: "Buff" }]), enemy("MONSTER.NIBBIT", 6, [attack(8)])]
  }));
  // Два врага: цель видна на экране — позиция и имя (имена различаются).
  assert.deepEqual(advice.plan.steps, [
    { card: "Strike", target: "Nibbit", targetLabel: "правый Nibbit", targetTo: "правому Nibbit", provisional: false }
  ]);
  assert.match(advice.detail, /потеряешь 0 HP/);
});

test("survival/enemy not attacking → damage, not block", () => {
  const advice = advise(scenario({
    hp: 30, hand: [strike(), defend()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, [{ type: "Buff" }])]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike"]);
});

test("survival/full HP, weak hit → fine to attack", () => {
  const advice = advise(scenario({
    hp: 80, hand: [strike(), defend()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, [attack(3)])]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike"]);
  assert.match(advice.detail, /потеряешь 3 HP \(останется 77\)/);
});

test("survival/threat with a way out: plan survives and the headline warns", () => {
  const advice = advise(scenario({
    hp: 6, energy: 2, hand: [strike(), strike(), defend(), defend()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, [attack(14)])]
  }));
  assert.equal(advice.plan.survives, true);
  assert.match(advice.recommendation, /Опасно/);
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Defend", "Defend"]);
});

test("survival/potion: a block potion is named when it is the way to survive", () => {
  const advice = advise(scenario({
    hp: 6, energy: 1, hand: [strike()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, [attack(14)])],
    potions: [{ id: "POTION.BLOCK_POTION", name: "x", target: "Self", vars: { Block: { base: 12 } } }]
  }));
  assert.equal(advice.plan.survives, true);
  assert.ok(advice.plan.steps.some((s) => /Block Potion/.test(s.card)), JSON.stringify(advice.plan.steps));
  assert.match(advice.recommendation + advice.detail, /Block Potion/);
});

test("survival/race: a ramping enemy may justify trading HP — and the reason is written", () => {
  const advice = advise(scenario({
    hp: 70, energy: 1, hand: [strike(), defend()],
    enemies: [enemy("MONSTER.NIBBIT", 30, [attack(4)])]
  }));
  assert.deepEqual(advice.plan.steps.map((s) => s.card), ["Strike"]);
  assert.match(advice.detail, /наращивает силу/);
});

test("phase: dealing, busy and enemy turn give a neutral line, never 'no energy'", () => {
  for (const [state, re] of [["dealing", /Раздача/], ["busy", /Разыгрывается|Раздача/], ["enemy", /Ход врага/], ["ending", /Ход врага|Конец хода/]]) {
    const snap = fixture("combat-noenergy.json");
    snap.combat.turnState = state;
    const advice = advise(snap);
    assert.match(advice.recommendation, re, state);
    assert.doesNotMatch(advice.recommendation + advice.detail, /Энергии нет|нечем/i, state);
  }
  const settled = fixture("combat-noenergy.json");
  settled.combat.turnState = "player";
  assert.match(advise(settled).recommendation, /Энергии нет — заканчивай ход/);
});

test("phase: older 0.3 without turnState falls back to side/phase", () => {
  const snap = fixture("combat-noenergy.json");
  snap.combat.phase = "Start";
  assert.match(advise(snap).recommendation, /Раздача/);
});

test("phase: combat advice waits until hand/energy are stable for ~450 ms", () => {
  const refresh = createAutoRefresh({ settleReads: 2 });
  assert.equal(refresh.observe("A", { now: 0, settleMs: 450 }), false);
  assert.equal(refresh.observe("A", { now: 150, settleMs: 450 }), false);
  assert.equal(refresh.observe("B", { now: 300, settleMs: 450 }), false, "changed → timer restarts");
  assert.equal(refresh.observe("B", { now: 600, settleMs: 450 }), false);
  assert.equal(refresh.observe("B", { now: 760, settleMs: 450 }), true);
  assert.equal(refresh.observe("B", { now: 900, settleMs: 450 }), false);

  const a = fixture("combat-block.json");
  const b = fixture("combat-block.json");
  b.combat.turnState = "busy";
  const mod = (s) => interpretSnapshot(s, { now: NOW });
  assert.notEqual(autoKey(mod(a)), autoKey(mod(b)), "turn state is part of the key");
});

test("payload: structured combat fields for the renderer (no string parsing needed)", () => {
  const mod = interpretSnapshot(fixture("combat-kin-priest-lethal-threat.json"), { now: NOW });
  const analysis = buildModAnalysis(mod, {});
  const c = analysis.combat;
  assert.ok(c, "analysis.combat present on combat screens");
  assert.equal(c, analysis.advice.plan);
  for (const key of ["status", "turnState", "waiting", "threatened", "survives", "lethal", "hp", "maxHp", "hpLoss",
    "hpAfter", "incoming", "incomingBy", "playerBlock", "needBlock", "blockGained", "energy", "energyUsed", "steps",
    "kills", "leaderKilled", "potionsUsed", "mainTarget", "reason"]) {
    assert.ok(key in c, `field ${key}`);
  }
  assert.equal(c.status, "doomed");
  assert.equal(c.turnState, "player");
  assert.equal(c.threatened, true);
  assert.equal(c.survives, false);
  assert.equal(c.hp, 7);
  assert.equal(c.incoming, 27);
  assert.equal(c.playerBlock, 0);
  assert.equal(c.needBlock, 27);
  assert.equal(c.hpAfter, 0);
  assert.equal(c.mainTarget, "Kin Priest");
  assert.deepEqual(c.incomingBy.map((x) => x.total), [9, 8, 10]);

  const block = buildModAnalysis(interpretSnapshot(fixture("combat-block.json"), { now: NOW }), {}).combat;
  assert.equal(block.status, "plan");
  assert.equal(block.hpLoss, 1);
  assert.equal(block.hpAfter, 29);
  assert.equal(block.blockGained, 10);

  const waiting = fixture("combat-block.json");
  waiting.combat.turnState = "dealing";
  const w = buildModAnalysis(interpretSnapshot(waiting, { now: NOW }), {}).combat;
  assert.equal(w.status, "waiting");
  assert.equal(w.waiting, "dealing");
  assert.equal(w.turnState, "dealing");

  assert.equal(buildModAnalysis(interpretSnapshot(fixture("card-reward.json"), { now: NOW }), {}).combat, null);
});
