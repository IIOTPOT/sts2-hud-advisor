require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Silent по коду игры: яд (PoisonPower) тикает в начале хода врага до его атаки — урон = яд мимо блока,
// затем −1; Shiv.CreateInHand — Shiv (0 энергии, 4 урона, сжигается); сброс из руки (FromHandForDiscard):
// Sly-карта при сбросе играется даром (AutoPlay SlyDiscard); Ловкость — +блок карт; Piercing Wail — −Сила
// всем врагам на этот ход.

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
const strike = () => card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = () => card("CARD.DEFEND_SILENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const deadlyPoison = () => card("CARD.DEADLY_POISON", "Deadly Poison", "Skill", 1, { PoisonPower: { base: 5 } }, { target: "AnyEnemy" });
const bladeDance = () => card("CARD.BLADE_DANCE", "Blade Dance", "Skill", 1, { Cards: { base: 3 } });
const survivor = () => card("CARD.SURVIVOR", "Survivor", "Skill", 1, { Block: { base: 8, value: 8 } });
const footwork = () => card("CARD.FOOTWORK", "Footwork", "Power", 1, { DexterityPower: { base: 2 } });
const wail = () => card("CARD.PIERCING_WAIL", "Piercing Wail", "Skill", 1, { StrengthLoss: { base: 6 } }, { target: "AllEnemies" });
const slyCard = () => card("CARD.REFLEX", "Reflex", "Skill", 99, { Cards: { base: 2 } }, { canPlay: false, keywords: ["Sly"] });

function scenario({ hand, energy = 1, hp = 50, enemies, drawPileCards = [strike(), defend(), strike()] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "SILENT";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 70, block: 0, powers: [] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 0, discardPileCards: [],
    enemies: enemies || [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 60, maxHp: 60, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 10, hits: 1, total: 10 }], powers: [] }]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("silent/coverage: poison, shiv, discard, Dexterity and Piercing Wail cards are exact", () => {
  for (const id of ["CARD.DEADLY_POISON", "CARD.BLADE_DANCE", "CARD.CLOAK_AND_DAGGER", "CARD.SURVIVOR", "CARD.FOOTWORK",
    "CARD.PIERCING_WAIL", "CARD.ACROBATICS", "CARD.SHIV"]) {
    assert.notEqual(cardEffect(id).category, "approx", id);
  }
  assert.equal(cardEffect("CARD.BOUNCING_FLASK").category, "avg"); // яд в случайные цели — в среднем
});

test("silent/poison kill: 5 poison on a 5-HP enemy ticks before its 10 hit — the enemy dies, no damage", () => {
  const advice = advise(scenario({
    hand: [deadlyPoison(), defend()],
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 5, maxHp: 30, block: 8, hittable: true, intents: [{ type: "Attack", damage: 10, hits: 1, total: 10 }], powers: [] }]
  }));
  assert.deepEqual(steps(advice), ["Deadly Poison"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 1);
});

test("silent/shivs: Blade Dance — three Shivs (4 each) kill a 12-HP enemy for one energy", () => {
  const advice = advise(scenario({
    hand: [bladeDance(), strike()],
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 12, maxHp: 30, block: 0, hittable: true, intents: [{ type: "Attack", damage: 9, hits: 1, total: 9 }], powers: [] }]
  }));
  assert.deepEqual(steps(advice), ["Blade Dance", "Shiv ×3"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 1);
});

test("silent/sly: Survivor discards the Sly card — it plays for free", () => {
  const advice = advise(scenario({ hand: [survivor(), slyCard(), strike()] }));
  assert.equal(steps(advice)[0], "Survivor", advice.recommendation);
  assert.ok(advice.plan.steps.some((s) => s.card === "Reflex" && s.sly), JSON.stringify(advice.plan.steps));
  assertInvariants(advice, 1);
});

test("silent/dexterity: Footwork before Defend — Defend blocks 7", () => {
  const advice = advise(scenario({ hand: [footwork(), defend()], energy: 2,
    enemies: [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 60, maxHp: 60, block: 0, hittable: true, intents: [{ type: "Attack", damage: 7, hits: 1, total: 7 }], powers: [] }] }));
  assert.deepEqual(steps(advice), ["Footwork", "Defend"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 2);
});

test("silent/piercing wail: −6 Strength to a 3×6 attacker — the hits do nothing", () => {
  const advice = advise(scenario({ hand: [wail(), defend()],
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 40, maxHp: 40, block: 0, hittable: true, intents: [{ type: "Attack", damage: 6, hits: 3, total: 18 }], powers: [] }] }));
  assert.deepEqual(steps(advice), ["Piercing Wail"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 1);
});

// Живой баг (A6, Waterfall Giant 20/240, ход 10): совет ушёл в блок, не увидев Shiv из Leading Strike и Accuracy.
const leadingStrike = () => card("CARD.LEADING_STRIKE", "Leading Strike", "Attack", 1, { Damage: { base: 3, value: 3, vs: [3] }, Shivs: { base: 2 } });
const giant = (hp = 20) => [{ id: "MONSTER.WATERFALL_GIANT", name: "Waterfall Giant", hp, maxHp: 240, block: 0, hittable: true,
  intents: [{ type: "Attack", damage: 25, hits: 1, total: 25 }, { type: "Buff" }], powers: [] }];
const accuracy = (amount) => [{ id: "POWER.ACCURACY_POWER", name: "Accuracy", amount }];
// Подсказка «гонка» — только когда урон плана не меньше блока (заголовок «Урон N, блок M»).
function assertRaceHintMatchesPlan(advice) {
  const m = /Урон (\d+), блок (\d+)/.exec(advice.recommendation);
  if (m && Number(m[1]) < Number(m[2])) assert.doesNotMatch(advice.detail, /гонка выгоднее|Гонка:/, advice.recommendation);
}
function giantScenario({ acc = 4, energy = 3, hand } = {}) {
  const snap = scenario({ energy, hp: 46, enemies: giant(), hand: hand || [leadingStrike(), survivor(), defend(), strike(), strike()] });
  snap.combat.player.powers = acc ? accuracy(acc) : [];
  return snap;
}

test("silent/leading strike + accuracy: Waterfall Giant at 20 HP — kill: Leading Strike → Shiv ×2 → Strike", () => {
  const advice = advise(giantScenario());
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Leading Strike", "Shiv ×2", "Strike"], advice.recommendation);
  assert.match(advice.recommendation, /^Убийство: Leading Strike → Shiv ×2 → Strike$/);
  assert.equal(advice.plan.hpLoss, 0);
  assertInvariants(advice, 3);
});

test("silent/leading strike, no accuracy: 3 + 4 + 4 + 6 + 6 = 23 still kills — all three energy", () => {
  const advice = advise(giantScenario({ acc: 0 }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Leading Strike", "Shiv ×2", "Strike", "Strike"], advice.recommendation);
  assertInvariants(advice, 3);
});

test("silent/leading strike, no accuracy, 2 energy: 17 < 20 — no kill claim, the plan stays within 2 energy", () => {
  const advice = advise(giantScenario({ acc: 0, energy: 2 }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.doesNotMatch(advice.recommendation, /Убийство/);
  assertRaceHintMatchesPlan(advice);
  assertInvariants(advice, 2);
});

test("silent/race hint: a block-heavy plan against a ramping enemy does not say «гонка выгоднее»", () => {
  // Без Leading Strike: убить 20 HP нечем (Strike ×2 = 12), блок Survivor + Defend = 13.
  const advice = advise(giantScenario({ acc: 0, energy: 2, hand: [survivor(), defend(), strike(), strike()] }));
  assertRaceHintMatchesPlan(advice);
  assertInvariants(advice, 2);
});

test("silent/blade dance + accuracy 4: three Shivs of 8 kill a 24-HP enemy", () => {
  const snap = scenario({ hand: [bladeDance(), defend()], enemies: [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 24, maxHp: 60, block: 0, hittable: true, intents: [{ type: "Attack", damage: 12, hits: 1, total: 12 }], powers: [] }] });
  snap.combat.player.powers = accuracy(4);
  const advice = advise(snap);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Blade Dance", "Shiv ×3"], advice.recommendation);
});

test("silent/full hand: 10 cards — after Leading Strike only one Shiv fits (the other goes to discard)", () => {
  const filler = Array.from({ length: 8 }, () => defend());
  const advice = advise(giantScenario({ hand: [leadingStrike(), strike(), ...filler] }));
  // 3 + 8 (один Shiv) + 6 = 17 < 20 — убийства нет.
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.ok(!advice.plan.steps.some((st) => st.card === "Shiv ×2"), JSON.stringify(advice.plan.steps));
  assertInvariants(advice, 3);
});

// Живой баг (A6, этаж 21, Slumbering Beetle 43/86, Сила 2, атака 18): совет не учёл Fire Potion (20, без Силы и
// Уязвимости — ValueProp.Unpowered), Shiv от Leading Strike и Lethality 50 (LethalityPower: ×1,5 только первой
// Атаке хода; превью мода даёт его каждой атаке руки). The Hunt, добивая, даёт доп. награду картой.
const theHunt = (vs = 15) => card("CARD.THE_HUNT", "The Hunt", "Attack", 1, { Damage: { base: 10, value: vs, vs: [vs] } });
const thunderclap = (vs = 6) => card("CARD.THUNDERCLAP", "Thunderclap", "Attack", 1, { Damage: { base: 4, value: vs, vs: [vs] }, VulnerablePower: { base: 1 } }, { target: "AllEnemies" });
const leadingStrikeL = (vs = 4) => card("CARD.LEADING_STRIKE", "Leading Strike", "Attack", 1, { Damage: { base: 3, value: vs, vs: [vs] }, Shivs: { base: 2 } });
const firePotion = () => ({ id: "POTION.FIRE_POTION", name: "Fire Potion", target: "AnyEnemy", vars: { Damage: { base: 20 } } });
function beetleScenario({ potions = [firePotion()], lethality = 50, previewMult = 1.5 } = {}) {
  const v = (n) => Math.floor(n * previewMult);
  const snap = scenario({
    energy: 4, hp: 66,
    hand: [theHunt(v(10)), survivor(), defend(), thunderclap(v(4)), leadingStrikeL(v(3))],
    enemies: [{ id: "MONSTER.SLUMBERING_BEETLE", name: "Slumbering Beetle", hp: 43, maxHp: 86, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 18, hits: 1, total: 18 }, { type: "Buff" }], powers: [{ id: "POWER.STRENGTH_POWER", name: "Strength", amount: 2 }] }]
  });
  snap.combat.potions = potions;
  snap.run.potionSlots = 3;
  snap.combat.player.powers = lethality ? [{ id: "POWER.LETHALITY_POWER", name: "Lethality", amount: lethality }] : [];
  return snap;
}

test("silent/beetle + Fire Potion: kill — Thunderclap → Leading Strike → Shiv ×2 → Fire Potion → The Hunt (The Hunt finishes)", () => {
  const advice = advise(beetleScenario());
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Thunderclap", "Leading Strike", "Shiv ×2", "Fire Potion", "The Hunt"], advice.recommendation);
  assert.deepEqual(advice.plan.potionsUsed, ["Fire Potion"]);
  assert.match(advice.recommendation, /^Убийство/);
  assert.match(advice.detail, /The Hunt добивает/);
  assert.equal(advice.plan.hpLoss, 0);
  assertInvariants(advice, 4);
});

test("silent/beetle, no potion: Lethality on Thunderclap first beats The Hunt first (37 vs 35) — no kill claim", () => {
  const advice = advise(beetleScenario({ potions: [] }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.equal(steps(advice)[0], "Thunderclap", advice.recommendation);
  assert.match(advice.recommendation, /^Урон 37\b/, advice.recommendation);
  assertInvariants(advice, 4);
});

test("silent/lethality already spent this turn (preview without ×1.5): attack damage is not divided again", () => {
  // Атака уже была: превью без множителя — Thunderclap 4, затем с Уязвимостью Leading Strike 4, Shiv 6 + 6, The Hunt 15.
  const advice = advise(beetleScenario({ potions: [], previewMult: 1 }));
  assert.match(advice.recommendation, /^Урон 35\b/, advice.recommendation);
});
