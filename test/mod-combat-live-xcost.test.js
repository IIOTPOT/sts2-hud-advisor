require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Живые случаи 2026-12-22.
// A: X-карта берёт всю энергию в момент розыгрыша (CardModel.ResolveEnergyXValue) — источники энергии до неё.
// B: Terror Eel, Shriek 70: на ≤70 HP — ход оглушения, потом Ужас (99 Уязвимости). Порог не обойти, только отложить,
// поэтому свободный урон не «без пользы».

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const card = (id, name, type, cost, vars, extra = {}) => ({
  id: `CARD.${id}`, name, type, cost, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const n = (base, value = base) => ({ base, value, vs: [value] });
const power = (id, amount) => ({ id: `POWER.${id}_POWER`, name: id, amount, displayAmount: amount });
const foe = (hp, damage, hits = 1, extra = {}) => ({ index: 0, id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: 150, block: 0, hittable: true, powers: [],
  intents: damage ? [{ type: "Attack", damage, hits, total: damage * hits }] : [{ type: "Buff" }], ...extra });

function plan(character, combat, hp = 50) {
  const s = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  s.ts = TS;
  s.run.character = character;
  s.run.hp = hp;
  Object.assign(s.combat, { turn: 4, energy: 3, maxEnergy: 3, turnState: "player", handLimit: 10, potions: [], drawPile: 0, drawPileCards: [],
    discardPile: 0, discardPileCards: [], exhaustPileCards: [], player: { hp, maxHp: 75, block: 0, powers: [] } }, combat);
  const { advice } = buildModAnalysis(interpretSnapshot(s, { now: TS + 1500 }), {});
  assert.ok(advice.recommendation.length <= 70, advice.recommendation);
  assert.ok(advice.detail.length <= 230, advice.detail);
  return { ...advice, names: advice.plan.steps.map((x) => x.card.replace(/\+$/, "")) };
}

const eradicate = () => card("ERADICATE", "Eradicate", "Attack", 0, { Damage: n(14) }, { costsX: true, upgraded: true, keywords: ["Retain"] });
const wisp = () => card("WISP", "Wisp", "Skill", 0, { Energy: n(1) }, { keywords: ["Exhaust"] });
const mad = () => card("MAD_SCIENCE", "Mad Science", "Skill", 1, { Block: n(8, 4), EnergizedEnergy: n(2) }, { rider: "Energized" });
const defend = (v = 5) => card("DEFEND_NECROBINDER", "Defend", "Skill", 1, { Block: n(v) });
const strike = () => card("STRIKE_DEFECT", "Strike", "Attack", 1, { Damage: n(6) });

test("live A: Wisp and Mad Science go before the X card, X = 5", () => {
  const spur = card("SPUR", "Spur", "Skill", 1, { Summon: n(5), Heal: n(7) }, { upgraded: true, keywords: ["Retain"] });
  const sic = card("SIC_EM", "Sic 'Em", "Attack", 1, { OstyDamage: n(6), SicEmPower: n(4) }, { upgraded: true });
  const a = plan("NECROBINDER", { hand: [eradicate(), wisp(), defend(4), mad(), spur, sic], osty: { alive: true, hp: 25, maxHp: 40, block: 0, powers: [] },
    player: { hp: 39, maxHp: 49, block: 0, powers: [power("DEXTERITY", -4)] }, enemies: [foe(94, 17, 1, { block: 10 })] }, 39);
  assert.deepEqual(a.names, ["Wisp", "Mad Science", "Eradicate"]);
  assert.match(a.recommendation, /урон 60, блок 4/, "14 × 5 − 10 блока");
});

test("X lethal counts the energy gained before it, and not a point more", () => {
  const status = (hp) => plan("NECROBINDER", { hand: [eradicate(), wisp(), mad()], enemies: [foe(hp, 5)] }).plan.status;
  assert.equal(status(70), "lethal");
  assert.notEqual(status(71), "lethal");
});

test("an energy potion goes before the X card", () => {
  const potion = { id: "POTION.ENERGY_POTION", name: "Energy Potion", target: "Self", vars: { Energy: { base: 2 } } };
  const a = plan("NECROBINDER", { hand: [eradicate()], potions: [potion], enemies: [foe(70, 5)] });
  assert.equal(a.plan.status, "lethal", a.recommendation);
  assert.deepEqual(a.names, ["Energy Potion", "Eradicate"]);
});

test("X takes what is left: block first, the rest of the energy into X", () => {
  const a = plan("NECROBINDER", { hand: [eradicate(), defend(12)], enemies: [foe(28, 12)] });
  assert.equal(a.plan.status, "lethal", "X = 3 alone kills");
  const b = plan("NECROBINDER", { hand: [eradicate(), defend(12)], enemies: [foe(140, 12)] }, 14);
  assert.deepEqual(b.names, ["Defend", "Eradicate"]);
  assert.match(b.recommendation, /28/, "X = 2 after the block");
});

test("no energy at all: the X card is not in the plan", () => {
  const a = plan("NECROBINDER", { energy: 0, hand: [eradicate(), defend()], enemies: [foe(90, 5)] });
  assert.deepEqual(a.names, []);
});

const orb = (type, passive, evoke) => ({ id: `ORB.${type}_ORB`, name: type, passive, evoke });
const eel = (hp, extra = {}) => foe(hp, 3, 3, { id: "MONSTER.TERROR_EEL", name: "Terror Eel", maxHp: 140, move: "THRASH_MOVE", powers: [power("SHRIEK", 70)],
  intents: [{ type: "Attack", damage: 3, hits: 3, total: 9 }, { type: "Buff" }], ...extra });
const defect = (enemy, orbs = []) => plan("DEFECT", { energy: 2, hand: [strike(), strike(), strike()], orbs, orbSlots: 3, enemies: [enemy],
  drawPile: 1, drawPileCards: [strike()], discardPile: 7, discardPileCards: Array.from({ length: 7 }, strike),
  player: { hp: 30, maxHp: 75, block: 11, powers: [power("FOCUS", 3)] } }, 30);

test("live B: Terror Eel at 81 with Shriek 70 — both strikes, the stun is named, no stale next attack", () => {
  for (const orbs of [[], [orb("LIGHTNING", 3, 8), orb("LIGHTNING", 3, 8), orb("FROST", 2, 5)]]) {
    const a = defect(eel(81), orbs);
    assert.deepEqual(a.names, ["Strike", "Strike"]);
    assert.match(a.recommendation, /Оглуши Terror Eel/);
    assert.doesNotMatch(a.detail, /без пользы|Дальше: Terror Eel 16/);
  }
});

test("free damage is never left on the table, at any HP of the enemy", () => {
  for (let hp = 13; hp <= 140; hp += 1) {
    assert.deepEqual(defect(foe(hp, 3, 3)).names, ["Strike", "Strike"], `plain enemy, ${hp} HP`);
    const a = defect(eel(hp, hp > 70 ? {} : { powers: [] }));
    if (a.names.length < 2) assert.match(a.detail, /Shriek/, `Terror Eel, ${hp} HP: ${a.recommendation} | ${a.detail}`);
  }
});

test("an attack held back because of the enemy's power names that power", () => {
  const a = plan("DEFECT", { energy: 1, hand: [strike()], enemies: [foe(90, 0, 1, { powers: [power("THORNS", 12)] })] }, 10);
  assert.deepEqual(a.names, []);
  assert.match(a.detail, /Strike — мешает THORNS/);
});
