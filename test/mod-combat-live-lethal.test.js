require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
// Все силы игрока из игры смоделированы — для проверки «неучтённая сила → проверь» добавляем вымышленную силу
// с хуком урона в прочитанную таблицу хуков (до первого чтения).
const readFileSync0 = fs.readFileSync;
fs.readFileSync = function (file, ...rest) {
  const out = readFileSync0.call(this, file, ...rest);
  if (!String(file).endsWith("generated-power-hooks.json")) return out;
  const data = JSON.parse(String(out));
  data.powers["POWER.TEST_MYSTERY_POWER"] = { hooks: ["ModifyCardPlayCount"] };
  return JSON.stringify(data);
};
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Живые пропущенные леталы (Silent). Числа — по коду игры: Shiv 4 урона, AccuracyPower прибавляет к урону Shiv,
// LethalityPower ×(1 + N/100) первой Атаке хода, PoisonPower тикает в начале хода врага до его атаки.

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
const dmg = (base, value = base) => ({ Damage: { base, value, vs: [value] } });
const power = (key, amount) => ({ id: `POWER.${key}_POWER`, name: key, amount });

function scenario({ hand, energy, hp = 50, maxHp = 80, block = 0, powers = [], enemies, potions = [], drawPileCards = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "SILENT";
  snap.run.potionSlots = 3;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions,
    player: { hp, maxHp, block, powers },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 0, discardPileCards: [], enemies
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

// Случай 3 (A6, этаж 23, ход 5): враг 22/119, Яд 5, атака 23; Lethality 50, Accuracy 4 в игре; энергия 5.
// Превью мода уже содержит Accuracy и Lethality: Shiv (4+4)×1,5 = 12, Neutralize 3×1,5 = 4.
function case3() {
  return scenario({
    energy: 5, hp: 55, block: 1,
    powers: [power("LETHALITY", 50), power("ACCURACY", 4)],
    hand: [
      card("CARD.LEG_SWEEP", "Leg Sweep", "Skill", 2, { Block: { base: 11, value: 11 }, WeakPower: { base: 2 } }, { target: "AnyEnemy" }),
      card("CARD.ACCURACY", "Accuracy", "Power", 1, { AccuracyPower: { base: 4 } }),
      card("CARD.ORBIT", "Orbit", "Power", 2, { Energy: { base: 1 } }),
      card("CARD.DEFEND_SILENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } }),
      card("CARD.NEUTRALIZE", "Neutralize", "Attack", 0, { ...dmg(3, 4), WeakPower: { base: 1 } }),
      card("CARD.SHIV", "Shiv", "Attack", 0, dmg(4, 12), { keywords: ["Exhaust"] })
    ],
    enemies: [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 22, maxHp: 119, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 23, hits: 1, total: 23 }], powers: [power("POISON", 5)] }]
  });
}

test("live/case 3: second Accuracy, Shiv first under Lethality (18) + Neutralize 3 → 1 HP, poison 5 kills before the hit", () => {
  const advice = advise(case3());
  const s = steps(advice);
  assert.equal(advice.plan.hpLoss, 0, advice.recommendation + " | " + advice.detail);
  assert.ok(s.indexOf("Accuracy") >= 0 && s.indexOf("Accuracy") < s.indexOf("Shiv"), s.join(" → "));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  if (s.includes("Neutralize")) assert.ok(s.indexOf("Shiv") < s.indexOf("Neutralize"), s.join(" → "));
  assertInvariants(advice, 5);
});

// Случай 4 (A6, этаж 39, FABRICATOR 150/150, Сила врага 1, атака 19). Убившая линия из лога игры:
// Inflame → Parse → Prepared → Monologue → Accuracy → Thunderclap → Backstab → Leading Strike → Shiv ×2 →
// Energy Potion → Leading Strike → Shiv ×2. Monologue (MonologuePower): +1 Силы после каждой следующей карты
// хода, Shiv тоже; Energy Potion — +2 энергии. Состояние после Inflame/Parse/Prepared: энергия 3, Сила 2.
const backstab = (str) => card("CARD.BACKSTAB", "Backstab", "Attack", 0, dmg(11, 11 + str), { keywords: ["Innate", "Exhaust"] });
const thunderclap = (str) => card("CARD.THUNDERCLAP", "Thunderclap", "Attack", 1, { ...dmg(4, 4 + str), VulnerablePower: { base: 1 } }, { target: "AllEnemies" });
const leadingStrike = (str) => card("CARD.LEADING_STRIKE", "Leading Strike", "Attack", 1, { ...dmg(3, 3 + str), Shivs: { base: 2 } });
const theHunt = (str) => card("CARD.THE_HUNT", "The Hunt", "Attack", 1, dmg(10, 10 + str));
const accuracy = () => card("CARD.ACCURACY", "Accuracy", "Power", 1, { AccuracyPower: { base: 4 } });
const afterimage = () => card("CARD.AFTERIMAGE", "Afterimage+", "Power", 1, { AfterimagePower: { base: 1 } }, { upgraded: true });
const monologue = () => card("CARD.MONOLOGUE", "Monologue", "Skill", 0, { Power: { base: 1 } });
const energyPotion = () => ({ id: "POTION.ENERGY_POTION", name: "Energy Potion", target: "Self", vars: { Energy: { base: 2 } } });
const fabricator = () => [{ id: "MONSTER.FABRICATOR", name: "Fabricator", hp: 150, maxHp: 150, block: 0, hittable: true,
  intents: [{ type: "Attack", damage: 19, hits: 1, total: 19 }, { type: "Debuff" }], powers: [power("STRENGTH", 1)] }];

function case4Log({ potions = [energyPotion()], withMonologue = true } = {}) {
  const str = 2;
  return scenario({
    energy: 3, hp: 60, maxHp: 70, powers: [power("STRENGTH", str)], potions,
    hand: [backstab(str), afterimage(), thunderclap(str), leadingStrike(str), accuracy(), theHunt(str), leadingStrike(str),
      ...(withMonologue ? [monologue()] : [])],
    enemies: fabricator()
  });
}

test("live/case 4 (log line): Monologue + Energy Potion kill the 150-HP Fabricator this turn", () => {
  const advice = advise(case4Log());
  const s = steps(advice);
  assert.equal(advice.plan.status, "lethal", advice.recommendation + " | " + advice.detail);
  assert.ok(s.indexOf("Monologue") === 0, s.join(" → "));
  assert.deepEqual(advice.plan.potionsUsed, ["Energy Potion"]);
  assertInvariants(advice, 3);
});

test("live/case 4 without Monologue: no lethal claim (cards and Energy Potion fall short of 150)", () => {
  const advice = advise(case4Log({ withMonologue: false }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 3);
});

// Снимок А того же боя (начало хода 1): энергия 5, Силы нет; Parse+ и Prepared добирают неизвестное.
const prepared = () => card("CARD.PREPARED", "Prepared", "Skill", 0, { Cards: { base: 1 } });
const parse = () => card("CARD.PARSE", "Parse+", "Skill", 1, { Cards: { base: 4 } }, { keywords: ["Ethereal"], upgraded: true });
const inflame = () => card("CARD.INFLAME", "Inflame", "Power", 1, { StrengthPower: { base: 2 } });
const clumsy = () => card("CARD.CLUMSY", "Clumsy", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable", "Ethereal"] });
const defend = () => card("CARD.DEFEND_SILENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
function case4A() {
  return scenario({
    energy: 5, hp: 60, maxHp: 70, potions: [energyPotion()],
    hand: [backstab(0), afterimage(), thunderclap(0), inflame(), prepared(), parse(), leadingStrike(0), clumsy()],
    drawPileCards: [accuracy(), theHunt(0), leadingStrike(0), monologue(), defend(), defend(), card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, dmg(6))],
    enemies: fabricator()
  });
}

test("live/case 4 snapshot A: no lethal promised on unknown draws; Afterimage block counted", () => {
  const advice = advise(case4A());
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  if (steps(advice).includes("Afterimage+")) assert.ok(advice.plan.hpLoss < 19, advice.detail);
  assertInvariants(advice, 5);
});

// Снимок Б (другая попытка, тот же ход позже): энергия 3, Сила 2, блок 7; Monologue в руке нет.
function case4B({ potions = [] } = {}) {
  return scenario({
    energy: 3, hp: 60, maxHp: 70, block: 7, powers: [power("STRENGTH", 2), power("AFTERIMAGE", 1)], potions,
    hand: [backstab(2), afterimage(), thunderclap(2), leadingStrike(2), accuracy(), theHunt(2), leadingStrike(2)],
    drawPileCards: [defend(), defend(), card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, dmg(6)), leadingStrike(0), card("CARD.BLADE_DANCE", "Blade Dance", "Skill", 1, { Cards: { base: 3 } })],
    enemies: fabricator()
  });
}

test("live/case 4 snapshot B + Energy Potion: no kill (max well short of 150) — potion kept", () => {
  const advice = advise(case4B({ potions: [energyPotion()] }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(advice.plan.potionsUsed, []);
  assertInvariants(advice, 3);
});

// Механики по отдельности (числа — по коду игры).
const brute = (hp, attack = 10) => [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: hp, block: 0, hittable: true,
  intents: [{ type: "Attack", damage: attack, hits: 1, total: attack }], powers: [] }];
const strike = (v = 6) => card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, dmg(6, v));
const shiv = (v = 4) => card("CARD.SHIV", "Shiv", "Attack", 0, dmg(4, v), { keywords: ["Exhaust"] });

test("monologue: +1 Strength after each later card, not after Monologue itself — 3 Shivs deal 4+5+6", () => {
  const advice = advise(scenario({ energy: 0, hand: [monologue(), shiv(), shiv(), shiv()], enemies: brute(15) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.equal(steps(advice)[0], "Monologue");
  const without = advise(scenario({ energy: 0, hand: [shiv(), shiv(), shiv()], enemies: brute(15) }));
  assert.notEqual(without.plan.status, "lethal", without.recommendation);
});

test("monologue already in play (snapshot power): Strength grows per card this turn", () => {
  const advice = advise(scenario({ energy: 0, powers: [{ id: "POWER.MONOLOGUE_POWER", name: "Monologue", amount: 0, displayAmount: 0 }],
    hand: [shiv(), shiv(), shiv()], enemies: brute(15) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("shiv computed damage includes Strength from the start of the turn (Shiv 4 + Strength 3 = 7)", () => {
  const advice = advise(scenario({ energy: 0, powers: [power("STRENGTH", 3)], hand: [shiv(7), shiv(7)], enemies: brute(14) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  const weak = advise(scenario({ energy: 0, powers: [power("STRENGTH", 3), power("WEAK", 1)], hand: [shiv(5), shiv(5)], enemies: brute(11) }));
  assert.notEqual(weak.plan.status, "lethal", "Weak: floor(7 × 0.75) = 5 per Shiv"); // 10 < 11
});

test("panache in play: the 5th card this turn deals its damage to all enemies (Unpowered)", () => {
  const advice = advise(scenario({ energy: 0, powers: [{ id: "POWER.PANACHE_POWER", name: "Panache", amount: 10, displayAmount: 5 }],
    hand: [shiv(), shiv(), shiv(), shiv(), shiv()], enemies: brute(30) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation); // 5×4 + 10 = 30
});

test("energy potion enables a lethal line: Energy Potion → Strike ×2 (12) kills a 12-HP enemy at 0 energy", () => {
  const advice = advise(scenario({ energy: 0, hand: [strike(), strike()], potions: [energyPotion()], enemies: brute(12, 15) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(advice.plan.potionsUsed, ["Energy Potion"]);
  assert.equal(steps(advice)[0], "Energy Potion");
  assertInvariants(advice, 0);
});

test("unknown player power that changes this turn's numbers is named with «проверь», not skipped", () => {
  const advice = advise(scenario({ energy: 1, powers: [{ id: "POWER.TEST_MYSTERY_POWER", name: "Mystery", amount: 1 }],
    hand: [strike()], enemies: brute(40) }));
  assert.match(advice.detail, /Не учтена твоя сила «Mystery» — проверь/, advice.detail);
});
