require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Куда бить (живое замечание: босс-краб, в плане «… → Pommel Strike+» без цели). При двух и более врагах
// у карты с целью — цель, которую видно на экране: позиция слева направо (экранная x мода, иначе index),
// имя — если различает, HP в скобках — если имена совпадают. Один враг — цель не показывается.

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
const strike = (n = 6, enemies = 2) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1,
  { Damage: { base: n, value: n, vs: Array(enemies).fill(n) } });
const defend = (b = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: b, value: b } });
const enemy = (id, name, hp, damage, extra = {}) => ({
  id, name, hp, maxHp: hp, block: 0, hittable: true, powers: [],
  intents: damage ? [{ type: "Attack", damage, hits: 1, total: damage }] : [{ type: "Buff" }], ...extra
});

function scenario({ hp = 60, maxHp = 80, energy = 3, hand, enemies, player = {}, drawPileCards = null }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp, block: 0, powers: [], ...player },
    drawPile: drawPileCards ? drawPileCards.length : 8, drawPileCards, discardPileCards: [], enemies
  });
  return snap;
}

const targeted = (advice) => advice.plan.steps.filter((s) => s.target);

test("targets/same names: two Louses → position + HP, never the bare name", () => {
  const advice = advise(scenario({
    energy: 1, hand: [strike(6)],
    enemies: [
      enemy("MONSTER.LOUSE", "Louse", 6, 5, { index: 0 }),
      enemy("MONSTER.LOUSE", "Louse", 20, 5, { index: 1 })
    ]
  }));
  const [step] = targeted(advice);
  assert.equal(step.targetLabel, "левый (6)", JSON.stringify(step));
  assert.equal(step.targetTo, "левому (6)");
  assert.doesNotMatch(step.targetLabel, /Louse/);
  assert.match(advice.recommendation, /Strike \(левый \(6\)\)/);
});

test("targets/three enemies: the order comes from screen x, not from the array", () => {
  const advice = advise(scenario({
    energy: 1, hand: [strike(6, 3)],
    enemies: [
      enemy("MONSTER.A", "Alpha", 40, 3, { index: 0, x: 900 }),
      enemy("MONSTER.B", "Bravo", 6, 5, { index: 1, x: 300 }),
      enemy("MONSTER.C", "Charlie", 40, 3, { index: 2, x: 600 })
    ]
  }));
  const [step] = targeted(advice);
  // Добивают Bravo (6 HP): по x 300 он левый, хотя в массиве — второй.
  assert.deepEqual(advice.plan.kills, [step.target]);
  assert.equal(step.targetLabel, `левый ${step.target}`, "x 300 is the leftmost");
});

test("targets/one enemy: no target label anywhere", () => {
  const advice = advise(scenario({
    energy: 1, hand: [strike(6, 1)],
    enemies: [enemy("MONSTER.JAW_WORM", "Jaw Worm", 40, 5)]
  }));
  assert.ok(advice.plan.steps.every((s) => !s.targetLabel), JSON.stringify(advice.plan.steps));
  assert.doesNotMatch(advice.recommendation, /\(/);
});

test("targets/aoe: a hit to all enemies says 'по всем'", () => {
  const cleave = card("CARD.CLEAVE", "Cleave", "Attack", 1, { Damage: { base: 8, value: 8, vs: [8, 8] } }, { target: "AllEnemies" });
  const advice = advise(scenario({
    energy: 1, hand: [cleave],
    enemies: [enemy("MONSTER.A", "Alpha", 30, 3, { index: 0 }), enemy("MONSTER.B", "Bravo", 30, 3, { index: 1 })]
  }));
  const step = advice.plan.steps.find((s) => s.card === "Cleave");
  assert.equal(step.targetLabel, "по всем");
});

// Краб-босс (живой снимок, этаж 33): игрок смотрит вправо, слева Crusher (удар со спины: намерение 18 =
// 12 × 1,5), справа Rocket (3). Карта с целью поворачивает к цели; итог поворота — в строке и в incomingAfter.
const surrounded = { id: "POWER.SURROUNDED_POWER", name: "Surrounded", amount: 1, facing: "Right" };
const crabs = () => [
  enemy("MONSTER.CRUSHER", "Crusher", 209, 18, { index: 0, powers: [
    { id: "POWER.BACK_ATTACK_LEFT_POWER", name: "Back Attack", amount: 1 },
    { id: "POWER.CRAB_RAGE_POWER", name: "Crab Rage", amount: 1 }
  ] }),
  enemy("MONSTER.ROCKET", "Rocket", 199, 3, { index: 1, powers: [
    { id: "POWER.BACK_ATTACK_RIGHT_POWER", name: "Back Attack", amount: 1 },
    { id: "POWER.CRAB_RAGE_POWER", name: "Crab Rage", amount: 1 }
  ] })
];

test("targets/crab: hit the left crab → turn to it, its back attack is gone: incoming 21 → 16, said in one line", () => {
  const advice = advise(scenario({
    hp: 69, maxHp: 78, energy: 1, hand: [strike(6)], enemies: crabs(), player: { powers: [surrounded] }
  }));
  const [step] = targeted(advice);
  assert.equal(step.targetLabel, "левый Crusher");
  assert.equal(advice.plan.facing, "Left");
  assert.equal(advice.plan.incoming, 21);
  assert.equal(advice.plan.incomingAfter, 16, "Crusher 12 from the front + Rocket 3 × 1.5 from behind");
  assert.match(advice.detail, /Повернёшься к левому Crusher, спиной к правому Rocket: входящий 21 → 16/);
});

test("targets/crab: Offering+ on turn 1 of a long boss fight names the benefit, not '100% — атака или блок'", () => {
  const pile = [
    card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6, 6] } }),
    card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6, 6] } }),
    card("CARD.STRIKE_IRONCLAD", "Strike+", "Attack", 1, { Damage: { base: 9, value: 9, vs: [9, 9] } }, { upgraded: true }),
    card("CARD.POMMEL_STRIKE", "Pommel Strike+", "Attack", 1, { Damage: { base: 10, value: 10, vs: [10, 10] }, Cards: { base: 2 } }, { upgraded: true }),
    card("CARD.BASH", "Bash", "Attack", 2, { Damage: { base: 8, value: 8, vs: [8, 8] }, VulnerablePower: { base: 2 } }),
    defend(), defend(),
    card("CARD.TAUNT", "Taunt+", "Skill", 1, { Block: { base: 7, value: 7 }, VulnerablePower: { base: 2 } }, { target: "AnyEnemy", upgraded: true })
  ];
  const advice = advise(scenario({
    hp: 69, maxHp: 78, energy: 3, enemies: crabs(), player: { powers: [surrounded] }, drawPileCards: pile,
    hand: [
      defend(10), defend(16),
      card("CARD.POMMEL_STRIKE", "Pommel Strike+", "Attack", 1, { Damage: { base: 10, value: 13, vs: [13, 13] }, Cards: { base: 2 } }, { upgraded: true }),
      card("CARD.DRUM_OF_BATTLE", "Drum of Battle+", "Skill", 1, { Cards: { base: 2 }, Energy: { base: 3 } }, { upgraded: true }),
      card("CARD.OFFERING", "Offering+", "Skill", 0, { HpLoss: { base: 6 }, Energy: { base: 2 }, Cards: { base: 5 } }, { upgraded: true, keywords: ["Exhaust"] })
    ]
  }));
  if (advice.plan.steps[0]?.card === "Offering+") {
    assert.match(advice.recommendation, /^Сначала Offering\+: урон ~\d+ вместо ~\d+ за 6 HP$/);
    assert.match(advice.detail, /−6 HP окупаются: урон ~\d+ против ~\d+/);
  }
  assert.doesNotMatch(advice.recommendation, /атака или блок/);
  for (const s of targeted(advice)) assert.ok(s.targetLabel, `every targeted card has a label: ${JSON.stringify(s)}`);
});
