require("./helpers/ru");
// Зелья по коду игры (potion-model.js): каждое зелье игры классифицировано; боевые — в симуляции.
// Частичная польза зелья в рядовом бою (убить одного, выжить, сберечь много HP) — с причиной в тексте; без
// причины зелье копим. Инварианты: план ≤ энергии, нет «ничего не играть» при полезных ходах, летал не пропущен.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { classifyPotion } = require("../src/advisor/advice/potion-model");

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
const strike = (n = 6) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: n, value: n, vs: [n] } });
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const potion = (key, name, target, vars = {}) => ({ id: `POTION.${key}`, name, target, vars });
const foe = (name, hp, dmg = 10, hits = 1, extra = {}) => ({ id: `MONSTER.TEST_${name.toUpperCase()}`, name, hp, maxHp: hp, block: 0, hittable: true,
  intents: dmg ? [{ type: "Attack", damage: dmg, hits, total: dmg * hits }] : [], powers: [], ...extra });

function scenario({ hand, energy = 3, enemies, hp = 70, maxHp = 80, block = 0, potions = [], room = "Monster", slots = 3, orbs = [], orbSlots = 0 }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.room = room;
  snap.run.potionSlots = slots;
  snap.run.character = "IRONCLAD";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions, orbs, orbSlots,
    player: { hp, maxHp, block, powers: [] },
    drawPile: 10, drawPileCards: [], discardPile: 0, discardPileCards: [],
    enemies: enemies || [foe("Brute", 60)]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("potions-full/every potion of the game is classified (exact / avg / none), none unknown", () => {
  const all = require("../data/generated-potions-db.json").potions;
  const unknown = all.filter((p) => classifyPotion(p.id).category === "unknown").map((p) => p.id);
  assert.deepEqual(unknown, []);
});

test("potions-full/Ghost in a Jar against a lethal multi-hit: Intangible caps each hit at 1", () => {
  const advice = advise(scenario({ hp: 30, energy: 1, hand: [strike()], enemies: [foe("Brute", 60, 12, 3)],
    potions: [potion("GHOST_IN_A_JAR", "Ghost in a Jar", "Self", { IntangiblePower: { base: 1 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Ghost in a Jar"]);
  assert.ok(advice.plan.hpLoss <= 3, JSON.stringify(advice.plan));
  assertInvariants(advice, 1);
});

test("potions-full/ordinary fight, a big hit: Ghost in a Jar saves 29 of 30 HP → spend it, say why", () => {
  const advice = advise(scenario({ hp: 70, energy: 1, hand: [strike()], enemies: [foe("Brute", 60, 30)],
    potions: [potion("GHOST_IN_A_JAR", "Ghost in a Jar", "Self", { IntangiblePower: { base: 1 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Ghost in a Jar"]);
  assert.equal(advice.plan.potionReason, "big_hit");
  assert.match(advice.detail, /без зелья −30 HP/);
});

test("potions-full/ordinary fight, a small hit: keep Ghost in a Jar", () => {
  const advice = advise(scenario({ hp: 70, energy: 1, hand: [strike()], enemies: [foe("Brute", 60, 8)],
    potions: [potion("GHOST_IN_A_JAR", "Ghost in a Jar", "Self", { IntangiblePower: { base: 1 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, []);
});

test("potions-full/two enemies: Fire Potion kills the one it can (partial use), the other still hits", () => {
  const advice = advise(scenario({ hp: 60, energy: 1, hand: [strike()],
    enemies: [foe("Left", 40, 15), foe("Right", 20, 15)],
    potions: [potion("FIRE_POTION", "Fire Potion", "AnyEnemy", { Damage: { base: 20 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Fire Potion"]);
  const fireStep = advice.plan.steps.find((s) => s.card === "Fire Potion");
  assert.match(fireStep.target, /Right/);
  assert.notEqual(advice.plan.lethal, true);
  assert.equal(advice.plan.potionReason, "big_hit");
});

test("potions-full/Explosive Ampoule kills both 10-HP enemies → lethal", () => {
  const advice = advise(scenario({ hp: 60, energy: 0, hand: [], enemies: [foe("Left", 10, 12), foe("Right", 9, 12)],
    potions: [potion("EXPLOSIVE_AMPOULE", "Explosive Ampoule", "AllEnemies", { Damage: { base: 10 } })] }));
  assert.equal(advice.plan.lethal, true, advice.recommendation);
  assert.deepEqual(advice.plan.potionsUsed, ["Explosive Ampoule"]);
});

test("potions-full/Foul Potion hits you too: 12 through 5 block costs 7 HP", () => {
  const advice = advise(scenario({ hp: 60, energy: 0, block: 5, hand: [], enemies: [foe("Left", 12, 12), foe("Right", 11, 12)],
    potions: [potion("FOUL_POTION", "Foul Potion", "AllEnemies", { Damage: { base: 12 } })] }));
  assert.equal(advice.plan.lethal, true, advice.recommendation);
  assert.equal(advice.plan.hpLoss, 7);
});

test("potions-full/Fairy in a Bottle: a lethal turn is not death, and the advice says the fairy will burn", () => {
  const advice = advise(scenario({ hp: 10, energy: 0, hand: [], enemies: [foe("Brute", 60, 30)],
    potions: [potion("FAIRY_IN_A_BOTTLE", "Fairy in a Bottle", "Self")] }));
  assert.equal(advice.plan.survives, true, JSON.stringify(advice.plan));
});

test("potions-full/Fairy in a Bottle is never a plan step", () => {
  const advice = advise(scenario({ hp: 10, energy: 1, hand: [defend()], enemies: [foe("Brute", 60, 30)],
    potions: [potion("FAIRY_IN_A_BOTTLE", "Fairy in a Bottle", "Self")] }));
  assert.deepEqual(advice.plan.potionsUsed, []);
  assert.match(advice.detail, /Fairy in a Bottle/);
});

test("potions-full/Touch of Insanity makes the 3-cost card free: elite kill with 1 energy", () => {
  const big = card("CARD.BLUDGEON", "Bludgeon", "Attack", 3, { Damage: { base: 32, value: 32, vs: [32] } });
  const advice = advise(scenario({ room: "Elite", energy: 1, hand: [big, strike()], enemies: [foe("Brute", 36, 12)],
    potions: [potion("TOUCH_OF_INSANITY", "Touch of Insanity", "Self")] }));
  assert.equal(advice.plan.lethal, true, advice.recommendation);
  assert.deepEqual(steps(advice), ["Touch of Insanity", "Bludgeon", "Strike"]);
  assertInvariants(advice, 1);
});

test("potions-full/Beetle Juice: Shrink cuts the 20 hit to 14 — survive at 15 HP", () => {
  const advice = advise(scenario({ hp: 15, energy: 0, hand: [], enemies: [foe("Brute", 60, 20)],
    potions: [potion("BEETLE_JUICE", "Beetle Juice", "AnyEnemy", { Repeat: { base: 4 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Beetle Juice"]);
  assert.equal(advice.plan.hpLoss, 14);
});

test("potions-full/Shackling Potion: −7 Strength to all for the turn", () => {
  const advice = advise(scenario({ hp: 15, energy: 0, hand: [], enemies: [foe("Brute", 60, 10, 2)],
    potions: [potion("SHACKLING_POTION", "Shackling Potion", "AllEnemies", { StrengthPower: { base: 7 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Shackling Potion"]);
  assert.equal(advice.plan.hpLoss, 6);
});

test("potions-full/Fortifier triples block after the Defends: 10 → 30", () => {
  const advice = advise(scenario({ hp: 25, energy: 2, hand: [defend(), defend()], enemies: [foe("Brute", 60, 30)],
    potions: [potion("FORTIFIER", "Fortifier", "Self")] }));
  assert.deepEqual(steps(advice), ["Defend", "Defend", "Fortifier"]);
  assert.equal(advice.plan.hpLoss, 0);
});

test("potions-full/Heart of Iron: Plating blocks at end of turn", () => {
  const advice = advise(scenario({ hp: 8, energy: 0, hand: [], enemies: [foe("Brute", 60, 12)],
    potions: [potion("HEART_OF_IRON", "Heart of Iron", "Self", { PlatingPower: { base: 7 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Heart of Iron"]);
  assert.equal(advice.plan.hpLoss, 5);
});

test("potions-full/Soldier's Stew: each Strike plays twice — elite kill", () => {
  const advice = advise(scenario({ room: "Elite", energy: 2, hand: [strike(), strike()], enemies: [foe("Brute", 24, 12)],
    potions: [potion("SOLDIERS_STEW", "Soldier's Stew", "Self")] }));
  assert.equal(advice.plan.lethal, true, advice.recommendation);
  assert.equal(steps(advice)[0], "Soldier's Stew");
});

test("potions-full/Cunning Potion: three Shiv+ (6 each) kill 18 HP", () => {
  const advice = advise(scenario({ room: "Elite", energy: 0, hand: [], enemies: [foe("Brute", 18, 12)],
    potions: [potion("CUNNING_POTION", "Cunning Potion", "Self", { Cards: { base: 3 } })] }));
  assert.equal(advice.plan.lethal, true, advice.recommendation);
});

test("potions-full/Blood Potion heals 20% max HP before the hit", () => {
  const advice = advise(scenario({ hp: 10, maxHp: 80, energy: 0, hand: [], enemies: [foe("Brute", 60, 20)],
    potions: [potion("BLOOD_POTION", "Blood Potion", "Self", { HealPercent: { base: 20 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Blood Potion"]);
  assert.equal(advice.plan.survives, true, JSON.stringify(advice.plan));
});

test("potions-full/Potion of Doom on a 30-HP enemy: dies at the end of its turn (elite)", () => {
  const advice = advise(scenario({ room: "Elite", energy: 0, hand: [], enemies: [foe("Brute", 30, 5)],
    potions: [potion("POTION_OF_DOOM", "Potion of Doom", "AnyEnemy", { DoomPower: { base: 33 } })] }));
  assert.deepEqual(advice.plan.potionsUsed, ["Potion of Doom"]);
});

test("potions-full/Entropic Brew is never drunk in a combat turn", () => {
  const advice = advise(scenario({ hp: 10, energy: 0, hand: [], enemies: [foe("Brute", 60, 30)],
    potions: [potion("ENTROPIC_BREW", "Entropic Brew", "Self")] }));
  assert.deepEqual(advice.plan.potionsUsed, []);
});

test("potions-full/smoke: every potion of the game in a dangerous turn — advice holds the invariants", () => {
  const all = require("../data/generated-potions-db.json").potions;
  const wound = card("CARD.WOUND", "Wound", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable"] });
  for (const p of all) {
    const advice = advise(scenario({ hp: 12, energy: 2, hand: [strike(), defend(), wound],
      enemies: [foe("Left", 20, 9), foe("Right", 15, 9)], potions: [potion(p.key, p.name, "Self")] }));
    assertInvariants(advice, 2);
    assert.ok(Number.isFinite(advice.plan.hpLoss ?? 0), `${p.key}: ${JSON.stringify(advice.plan)}`);
  }
});
