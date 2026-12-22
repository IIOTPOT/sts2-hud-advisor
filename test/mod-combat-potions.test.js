require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Зелья «тратить, не копить»: при полных слотах (следующее выпавшее пропадёт) и в элите/у босса,
// когда зелье кончает бой на ход раньше или заметно бережёт HP. Одно сильное зелье держим, если по
// карте впереди босс/элита (state.routeAhead); без данных о маршруте — без этого условия.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function advise(snap, runState = {}) {
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 1500 }), runState);
  assert.ok(analysis, "combat advice");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const strike = (n = 6) => ({
  id: "CARD.STRIKE_IRONCLAD", name: "Strike", type: "Attack", cost: 1, canPlay: true, target: "AnyEnemy",
  keywords: [], vars: { Damage: { base: n, value: n, vs: [n] } }
});
const fire = () => ({ id: "POTION.FIRE_POTION", target: "AnyEnemy", vars: { Damage: { base: 20 } } });
const blockPotion = () => ({ id: "POTION.BLOCK_POTION", target: "Self", vars: { Block: { base: 12 } } });

function scenario({ hp = 70, energy, hand, enemyHp, attack, potions, slots, room = "Monster" }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.room = room;
  snap.run.potionSlots = slots;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions,
    player: { hp, maxHp: 80, block: 0, powers: [] },
    drawPileCards: null, discardPileCards: [],
    enemies: [{
      id: "MONSTER.TEST_FOE", name: "x", hp: enemyHp, maxHp: 60, block: 0, hittable: true, powers: [],
      intents: [{ type: "Attack", damage: attack, hits: 1, total: attack }]
    }]
  });
  return snap;
}

test("potions/full slots: the next drop would be lost → drink one now, say so", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemyHp: 50, attack: 8, potions: [blockPotion(), fire()], slots: 2 }));
  assert.ok(advice.plan.potionsUsed.length >= 1, JSON.stringify(advice.plan.steps));
  assert.equal(advice.plan.potionReason, "slots_full");
  assert.match(advice.detail, /слоты полны/);
});

test("potions/free slot, ordinary fight, no danger → keep potions", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], enemyHp: 50, attack: 8, potions: [blockPotion(), fire()], slots: 3 }));
  assert.deepEqual(advice.plan.potionsUsed, []);
});

test("potions/elite: a potion ends the fight a turn earlier → use it, name the HP saved", () => {
  const advice = advise(scenario({
    energy: 2, hand: [strike(), strike()], enemyHp: 18, attack: 12, potions: [fire()], slots: 3, room: "Elite"
  }));
  assert.equal(advice.plan.lethal, true);
  assert.deepEqual(advice.plan.potionsUsed, ["Fire Potion"]);
  assert.equal(advice.plan.potionReason, "turn_earlier");
  assert.match(advice.detail, /на ход раньше/);
  assert.match(advice.detail, /12 HP/);
});

// Живой баг (Slumbering Beetle): убийство с зельем в рядовом бою не проверялось вовсе. Теперь — проверяется;
// зелье тратится, если без него убить нельзя и убийство бережёт ≥ 5 HP.
test("potions/ordinary fight: the potion turns 12 damage into a kill that saves 12 HP → spend it", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike()], enemyHp: 18, attack: 12, potions: [fire()], slots: 3 }));
  assert.equal(advice.plan.lethal, true, advice.recommendation);
  assert.deepEqual(advice.plan.potionsUsed, ["Fire Potion"]);
  assert.match(advice.recommendation, /^Убийство: /);
});

test("potions/ordinary fight: a potion kill that saves only 3 HP → keep the potion", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike()], enemyHp: 18, attack: 3, potions: [fire()], slots: 3 }));
  assert.deepEqual(advice.plan.potionsUsed, []);
  assert.notEqual(advice.plan.lethal, true);
});

test("potions/ordinary fight: cards alone kill → no potion", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike()], enemyHp: 12, attack: 12, potions: [fire()], slots: 3 }));
  assert.equal(advice.plan.lethal, true);
  assert.deepEqual(advice.plan.potionsUsed, []);
});

test("potions/hold: boss two floors ahead → keep the one strong potion in an elite fight", () => {
  const advice = advise(scenario({
    energy: 2, hand: [strike(), strike()], enemyHp: 18, attack: 12, potions: [fire()], slots: 3, room: "Elite"
  }), { routeAhead: { bossIn: 2, eliteIn: null } });
  assert.deepEqual(advice.plan.potionsUsed, []);
  assert.equal(advice.plan.potionHeld?.name, "Fire Potion");
  assert.match(advice.plan.potionHeld.why, /босс/);
});

test("potions/hold: the bridge remembers 'boss ahead' from the map screen for the next fight", () => {
  const map = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  map.ts = TS;
  map.screenType = "map";
  map.screen = "NMapScreen";
  map.run.act = 2;
  map.run.floor = 10;
  delete map.combat;
  map.map = {
    act: 2, rows: 3, current: [0, 0], bossPoint: [0, 3], available: [[0, 1]],
    nodes: [
      { col: 0, row: 0, type: "Monster", visited: true, children: [[0, 1]] },
      { col: 0, row: 1, type: "Elite", visited: false, children: [[0, 2]] },
      { col: 0, row: 2, type: "RestSite", visited: false, children: [[0, 3]] },
      { col: 0, row: 3, type: "Boss", visited: false, children: [] }
    ]
  };
  buildModAnalysis(interpretSnapshot(map, { now: TS + 1500 }), {});
  const fight = scenario({ energy: 2, hand: [strike(), strike()], enemyHp: 18, attack: 12, potions: [fire()], slots: 3, room: "Elite" });
  fight.run.act = 2;
  fight.run.floor = 11;
  const advice = advise(fight);
  assert.deepEqual(advice.plan.potionsUsed, []);
  assert.match(advice.plan.potionHeld?.why || "", /босс \(через 2/);
});
