require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Польза на следующий ход (живой баг: «Лучше ничего не играть», хотя Taunt продлевает Уязвимость,
// а энергия всё равно сгорит). HP 60/67, энергия 2, рука Defend, Taunt, Defend, Taunt; враг 4/44 —
// бафф + блок, на нём Уязвимость 1.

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
  id, name, type, cost, canPlay: true, target: "Self", keywords: [], vars, ...extra
});
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const taunt = () => card("CARD.TAUNT", "Taunt", "Skill", 1, { Block: { base: 6, value: 6 }, VulnerablePower: { base: 1 } },
  { target: "AnyEnemy" });

function scenario({ hp, maxHp = 67, energy, hand, enemy }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp, block: 0, powers: [] },
    drawPileCards: null, discardPileCards: [], enemies: [enemy]
  });
  return snap;
}

test("future/taunt (live): spare energy + Vulnerable extension → play Taunt, say why", () => {
  const advice = advise(scenario({
    hp: 60, energy: 2,
    hand: [defend(), taunt(), defend(), taunt()],
    enemy: {
      id: "MONSTER.JAW_WORM", name: "x", hp: 4, maxHp: 44, block: 0, hittable: true,
      intents: [{ type: "Buff" }, { type: "Defend" }],
      powers: [{ id: "POWER.VULNERABLE_POWER", name: "loc:Vulnerable", amount: 1 }]
    }
  }));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.ok(cards.includes("Taunt"), cards.join(","));
  assert.equal(advice.plan.energyUsed, 2, "unused energy burns — both points are spent");
  assert.doesNotMatch(advice.recommendation, /ничего не играть/);
  assert.match(advice.detail, /Taunt( ×2)? — продлит Уязвимость (на следующий ход|ещё на \d хода)/);
  assert.match(advice.detail, /энергия всё равно сгорит/);
  assert.ok(advice.plan.future && advice.plan.future.length, "future value in the payload");
});

test("future/nothing: only self-damage cards at low HP → nothing, with the concrete reason", () => {
  const advice = advise(scenario({
    hp: 5, maxHp: 80, energy: 1,
    hand: [card("CARD.BLOODLETTING", "Bloodletting", "Skill", 0, { HpLoss: { base: 3 }, Energy: { base: 2 } })],
    enemy: {
      id: "MONSTER.JAW_WORM", name: "x", hp: 30, maxHp: 44, block: 0, hittable: true,
      intents: [{ type: "Buff" }], powers: []
    }
  }));
  assert.equal(advice.plan.steps.length, 0);
  assert.match(advice.recommendation, /ничего не играть/);
  assert.match(advice.detail, /Bloodletting/);
  assert.match(advice.detail, /самоурон −3/);
  assert.doesNotMatch(advice.detail, /Любая карта здесь хуже/);
});
