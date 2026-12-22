require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { classifyRelic } = require("../src/advisor/advice/relic-model");

// Реликвии в бою — числа по коду игры (Models/Relics). Снимок мода 0.3.9: combat.relics[{id, counter, status,
// state, vars}], combat.playedThisTurn.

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
const strike = (v = 6) => card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, dmg(6, v));
const defend = () => card("CARD.DEFEND_SILENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const shiv = (v = 4) => card("CARD.SHIV", "Shiv", "Attack", 0, dmg(4, v), { keywords: ["Exhaust"] });
const relic = (key, extra = {}) => ({ id: `RELIC.${key}`, name: key, status: "Normal", stack: 1, state: {}, vars: {}, ...extra });
const brute = (hp, attack = 10, hits = 1, powers = []) => [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: hp, block: 0, hittable: true,
  intents: [{ type: "Attack", damage: attack, hits, total: attack * hits }], powers }];

function scenario({ hand, energy = 3, hp = 50, maxHp = 80, block = 0, relics = [], played = null, enemies, potions = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "SILENT";
  snap.run.potionSlots = 3;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions, relics,
    playedThisTurn: played || { cards: 0, attacks: 0, skills: 0, powers: 0 },
    player: { hp, maxHp, block, powers: [] },
    drawPile: 5, drawPileCards: [strike(), defend(), strike(), defend(), strike()], discardPile: 0, discardPileCards: [], enemies
  });
  return snap;
}
const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("relics/classification: no combat relic left without a model (approx is empty)", () => {
  const hooks = require("../data/generated-relic-hooks.json").relics;
  const approx = Object.keys(hooks).filter((id) => classifyRelic(id).category === "approx");
  assert.deepEqual(approx, []);
});

test("Shuriken (counter 2): the next Attack gives +1 Strength — Strike 6, then 7 + 7 = 20 kills 20 HP", () => {
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], relics: [relic("SHURIKEN", { counter: 2 })], enemies: brute(20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  const without = advise(scenario({ hand: [strike(), strike(), strike()], relics: [relic("SHURIKEN", { counter: 0 })], enemies: brute(20) }));
  assert.notEqual(without.plan.status, "lethal", without.recommendation);
});

test("Ornamental Fan (counter 2): the 3rd Attack this turn gives 4 block — Strike covers a 4-damage hit", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], relics: [relic("ORNAMENTAL_FAN", { counter: 2 })], enemies: brute(40, 4) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Letter Opener (counter 2): the 3rd Skill deals 5 to all enemies (Unpowered) — Defend finishes a 5-HP enemy", () => {
  const advice = advise(scenario({ energy: 1, hand: [defend()], relics: [relic("LETTER_OPENER", { counter: 2 })], enemies: brute(5, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Nunchaku (counter 9): the 10th Attack this combat gives +1 energy — two Strikes on 1 energy", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike(), strike()], relics: [relic("NUNCHAKU", { counter: 9 })], enemies: brute(12, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
  // Старый снимок (только id реликвии): счётчик боя неизвестен — энергию не обещаем.
  const old = advise(scenario({ energy: 1, hand: [strike(), strike()], relics: [{ id: "RELIC.NUNCHAKU", name: "Nunchaku" }], enemies: brute(12, 20) }));
  assert.notEqual(old.plan.status, "lethal", old.recommendation);
});

test("Pen Nib (counter 9): preview doubles every attack in hand, only the first is doubled — 12 + 6", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(12), strike(12)], relics: [relic("PEN_NIB", { counter: 9 })], enemies: brute(19, 20) }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation); // 18 < 19
  assert.match(advice.recommendation, /^Урон 18\b/, advice.recommendation);
  const at8 = advise(scenario({ energy: 2, hand: [strike(), strike()], relics: [relic("PEN_NIB", { counter: 8 })], enemies: brute(18, 20) }));
  assert.equal(at8.plan.status, "lethal", at8.recommendation); // 6 + 12
});

test("Orichalcum: no block at turn end → 6 block before enemy attacks", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], relics: [relic("ORICHALCUM")], enemies: brute(40, 6) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Tungsten Rod: every HP loss −1 — 2 hits of 5 cost 8 HP", () => {
  const advice = advise(scenario({ energy: 0, hand: [strike()], relics: [relic("TUNGSTEN_ROD")], enemies: brute(40, 5, 2) }));
  assert.equal(advice.plan.hpLoss, 8, advice.detail);
});

test("Lizard Tail (not used): a lethal hit leaves you at 50% max HP instead of dying", () => {
  const advice = advise(scenario({ energy: 0, hp: 5, maxHp: 80, hand: [strike()], relics: [relic("LIZARD_TAIL")], enemies: brute(40, 30) }));
  assert.equal(advice.plan.hpLoss, 5 - 40, advice.detail);
  const used = advise(scenario({ energy: 0, hp: 5, maxHp: 80, hand: [strike()], relics: [relic("LIZARD_TAIL", { status: "Disabled" })], enemies: brute(40, 30) }));
  assert.ok(used.plan.hpLoss >= 5, used.detail);
});

test("Velvet Choker: 5 cards already played this turn — only one more card", () => {
  const advice = advise(scenario({ energy: 3, hand: [shiv(), shiv(), shiv()], relics: [relic("VELVET_CHOKER")],
    played: { cards: 5, attacks: 2, skills: 3, powers: 0 }, enemies: brute(40) }));
  assert.equal(steps(advice).length, 1, steps(advice).join(" → "));
});

test("Charon's Ashes: an exhausted card deals 3 to all enemies — Shiv 4 + 3 kills 7 HP", () => {
  const advice = advise(scenario({ energy: 0, hand: [shiv()], relics: [relic("CHARONS_ASHES")], enemies: brute(7, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("The Boot: an attack hit that would take 1–4 HP takes 5", () => {
  const advice = advise(scenario({ energy: 0, hand: [shiv()], relics: [relic("THE_BOOT")], enemies: brute(5, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Snecko Skull: +1 to every Poison you apply — Deadly Poison 5 → 6 kills a 6-HP enemy at its turn start", () => {
  const poison = card("CARD.DEADLY_POISON", "Deadly Poison", "Skill", 1, { PoisonPower: { base: 5 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 1, hand: [poison], relics: [relic("SNECKO_SKULL")], enemies: brute(6, 20) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Throwing Axe (unused this combat): the first card is played twice — Strike ×2 = 12", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], relics: [relic("THROWING_AXE", { status: "Active", state: { usedThisCombat: false } })], enemies: brute(12, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Unsettling Lamp (Active): the first debuff card applies double — Deadly Poison 5 → 10", () => {
  const poison = card("CARD.DEADLY_POISON", "Deadly Poison", "Skill", 1, { PoisonPower: { base: 5 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 1, hand: [poison], relics: [relic("UNSETTLING_LAMP", { status: "Active" })], enemies: brute(10, 20) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Kunai (counter 2): the next Attack gives +1 Dexterity — later Defend blocks 6", () => {
  const advice = advise(scenario({ energy: 2, hand: [strike(), defend()], relics: [relic("KUNAI", { counter: 2 })], enemies: brute(40, 6) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Rainbow Ring: Attack + Skill + Power in one turn → +1 Strength and +1 Dexterity (after the card)", () => {
  const ring = () => [relic("RAINBOW_RING", { state: { activationCountThisTurn: 0 } })];
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike()], relics: ring(),
    played: { cards: 2, attacks: 0, skills: 1, powers: 1 }, enemies: brute(13, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation); // 6 + 7
  const noPower = advise(scenario({ energy: 2, hand: [strike(), strike()], relics: ring(),
    played: { cards: 1, attacks: 0, skills: 1, powers: 0 }, enemies: brute(13, 20) }));
  assert.notEqual(noPower.plan.status, "lethal", noPower.recommendation);
});

test("old snapshot (relics by id only, no counters): no relic promises energy/damage it cannot confirm", () => {
  const ids = ["RELIC.SHURIKEN", "RELIC.PEN_NIB", "RELIC.NUNCHAKU", "RELIC.THROWING_AXE", "RELIC.LETTER_OPENER"].map((id) => ({ id, name: id }));
  const advice = advise(scenario({ energy: 1, hand: [strike(), strike()], relics: ids, enemies: brute(13, 20) }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 1);
});
