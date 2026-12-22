const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Silent: все карты пула с моделью — числа по коду игры (Models/Cards, Models/Powers).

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


const skill = (id, name, cost, vars = {}, extra = {}) => card(id, name, "Skill", cost, vars, extra);
const totalDamage = (advice) => advice.plan.damageDealt ?? null;

test("Storm of Steel: discard the rest of the hand → that many Shivs (4 each; upgraded 6)", () => {
  const hand = [skill("CARD.STORM_OF_STEEL", "Storm of Steel", 1), defend(), defend(), defend()];
  const advice = advise(scenario({ energy: 1, hand, enemies: brute(12, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  const plus = [skill("CARD.STORM_OF_STEEL", "Storm of Steel+", 1, {}, { upgraded: true }), defend(), defend()];
  const up = advise(scenario({ energy: 1, hand: plus, enemies: brute(12, 20) }));
  assert.equal(up.plan.status, "lethal", up.recommendation);
  const short = advise(scenario({ energy: 1, hand: [skill("CARD.STORM_OF_STEEL", "Storm of Steel", 1), defend(), defend()], enemies: brute(12, 20) }));
  assert.notEqual(short.plan.status, "lethal", short.recommendation);
});

test("whole-hand discard goes last: Storm of Steel after the cards the plan plays", () => {
  const hand = [skill("CARD.STORM_OF_STEEL", "Storm of Steel", 1), strike(), defend()];
  const advice = advise(scenario({ energy: 2, hand, enemies: brute(10, 20) }));
  const order = steps(advice);
  assert.ok(order.indexOf("Storm of Steel") === order.length - 1 || !order.includes("Storm of Steel"), order.join(" → "));
  assertInvariants(advice, 2);
});

test("Hand Trick: block 7 and Sly on a Skill — Survivor's discard then plays it free", () => {
  const trick = skill("CARD.HAND_TRICK", "Hand Trick", 1, { Block: { base: 7, value: 7 } }, { keywords: ["Sly"] });
  const survivor = skill("CARD.SURVIVOR", "Survivor", 1, { Block: { base: 8, value: 8 } });
  const deflect = skill("CARD.DEFLECT", "Deflect", 0, { Block: { base: 4, value: 4 } });
  const advice = advise(scenario({ energy: 2, hand: [trick, survivor, deflect], enemies: brute(40, 19) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail); // 7 + 8 + 4 (Deflect сыграется даром)
});

test("Pinpoint: −1 cost per Skill played this turn — Defend, Defend, Pinpoint (1) on 3 energy", () => {
  const pin = card("CARD.PINPOINT", "Pinpoint", "Attack", 3, dmg(15));
  const enemies = [...brute(15, 0), { ...brute(40, 10)[0], id: "MONSTER.TEST_OTHER", name: "Other" }];
  const advice = advise(scenario({ energy: 3, hand: [pin, defend(), defend()], enemies }));
  assert.deepEqual(steps(advice), ["Defend", "Defend", "Pinpoint"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 3);
});

test("Malaise: X = energy → −X Strength and X Weak on the target (10 → (10 − 2) × 0.75 = 6)", () => {
  const malaise = skill("CARD.MALAISE", "Malaise", 0, {}, { costsX: true, target: "AnyEnemy", keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 2, hand: [malaise], enemies: brute(40, 10) }));
  assert.equal(advice.plan.hpLoss, 6, advice.detail);
});

test("Knife Trap: every exhausted Shiv plays at the target — 3 from earlier + 1 played now", () => {
  const trap = skill("CARD.KNIFE_TRAP", "Knife Trap", 2, { CalculatedShivs: { base: 0, value: 3 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 2, hand: [trap], enemies: brute(12, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  const withShiv = advise(scenario({ energy: 2, hand: [shiv(), trap], enemies: brute(20, 20) }));
  assert.equal(withShiv.plan.status, "lethal", withShiv.recommendation); // 4 + 4 × 4
  assert.deepEqual(steps(withShiv), ["Shiv", "Knife Trap"]);
});

test("Grand Finale goes first, before any draw (a draw would refill the draw pile)", () => {
  const finale = card("CARD.GRAND_FINALE", "Grand Finale", "Attack", 0, dmg(60), { target: "AllEnemies" });
  const acro = skill("CARD.ACROBATICS", "Acrobatics", 1, { Cards: { base: 3, value: 3 } });
  const advice = advise(scenario({ energy: 1, hand: [acro, finale], enemies: brute(80, 20) }));
  assert.equal(steps(advice)[0], "Grand Finale", steps(advice).join(" → "));
});

test("Concoct: attacks that deal unblocked damage poison the target (3) — Strike 6 + poison 3 kills 9 HP", () => {
  const concoct = skill("CARD.CONCOCT", "Concoct", 0, { ConcoctPower: { base: 3, value: 3 } }, { target: "AnyAlly" });
  const advice = advise(scenario({ energy: 1, hand: [concoct, strike()], enemies: brute(9, 20) }));
  assert.deepEqual(steps(advice), ["Concoct", "Strike"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Corrosive Wave: each card drawn this turn poisons all enemies (2) — Acrobatics draws 3 → 6 poison", () => {
  const wave = skill("CARD.CORROSIVE_WAVE", "Corrosive Wave", 1, { CorrosiveWave: { base: 2, value: 2 } });
  const acro = skill("CARD.ACROBATICS", "Acrobatics", 1, { Cards: { base: 3, value: 3 } });
  const advice = advise(scenario({ energy: 2, hand: [acro, wave], enemies: brute(6, 20) }));
  assert.deepEqual(steps(advice), ["Corrosive Wave", "Acrobatics"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Shadowmeld: block ×2 this turn — Shadowmeld then Defend = 10", () => {
  const meld = skill("CARD.SHADOWMELD", "Shadowmeld", 1, { Power: { base: 1, value: 1 } });
  const advice = advise(scenario({ energy: 2, hand: [defend(), meld], enemies: brute(40, 10) }));
  assert.deepEqual(steps(advice), ["Shadowmeld", "Defend"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Wraith Form: Intangible — 3 hits of 10 take 1 HP each", () => {
  const wraith = card("CARD.WRAITH_FORM", "Wraith Form", "Power", 3, { IntangiblePower: { base: 2, value: 2 }, WraithFormPower: { base: 1, value: 1 } });
  const advice = advise(scenario({ energy: 3, hand: [wraith], enemies: brute(40, 10, 3) }));
  assert.equal(advice.plan.hpLoss, 3, advice.detail);
});

test("Fade: +6 Dexterity this turn — Defend blocks 11", () => {
  const fade = skill("CARD.FADE", "Fade", 0, { DexterityPower: { base: 6, value: 6 } }, { target: "AnyAlly", keywords: ["Retain"] });
  const advice = advise(scenario({ energy: 1, hand: [defend(), fade], enemies: brute(40, 11) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Blade Symphony: 2 Shivs (8 damage)", () => {
  const sym = skill("CARD.BLADE_SYMPHONY", "Blade Symphony", 2, { Cards: { base: 2, value: 2 } });
  const advice = advise(scenario({ energy: 2, hand: [sym], enemies: brute(8, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Skewer: X hits of 8 for all energy", () => {
  const skewer = card("CARD.SKEWER", "Skewer", "Attack", 0, dmg(8), { costsX: true });
  const advice = advise(scenario({ energy: 3, hand: [skewer], enemies: brute(24, 20) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Shadow Step / Calculated Gamble never discard cards the plan still needs (invariants)", () => {
  for (const id of ["CARD.SHADOW_STEP", "CARD.CALCULATED_GAMBLE"]) {
    const c = skill(id, id.slice(5), id === "CARD.SHADOW_STEP" ? 1 : 0, { Cards: { base: 3, value: 3 } }, { keywords: id === "CARD.CALCULATED_GAMBLE" ? ["Exhaust", "Retain"] : [] });
    const advice = advise(scenario({ energy: 3, hand: [c, strike(), strike(), defend()], enemies: brute(30, 8) }));
    const order = steps(advice);
    if (order.includes(c.name)) assert.equal(order[order.length - 1], c.name, order.join(" → "));
    assertInvariants(advice, 3);
  }
});
