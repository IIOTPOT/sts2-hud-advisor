const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Necrobinder: все карты пула с моделью (по коду игры, декомпиляция sts2.dll). Атаки Osty (OstyDamageVar)
// бьют от Osty: без Osty — без эффекта, Сила игрока не прибавляется, Calcify — прибавляется; мод 0.3.11 отдаёт
// их урон по врагам (vs). Doom от игрока: Reaper Form (урон атаки → Doom), Oblivion (каждая следующая карта),
// No Escape (база + 5 за каждые 10 Doom цели); Shroud/Sleight of Flesh — на наложение.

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
const dmg = (base, value = base) => ({ Damage: { base, value, vs: [value, value] } });
const odmg = (base, value = base) => ({ OstyDamage: { base, value, vs: [value, value] } });
const strike = (v = 6) => card("CARD.STRIKE_NECROBINDER", "Strike", "Attack", 1, dmg(6, v));
const defend = () => card("CARD.DEFEND_NECROBINDER", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const snap = () => card("CARD.SNAP", "Snap", "Attack", 1, odmg(7), { keywords: ["Retain"] });
const flatten = () => card("CARD.FLATTEN", "Flatten", "Attack", 2, odmg(12));
const power = (id, amount = 1) => ({ id: `POWER.${id}`, amount });
const brute = (hp, attack = 12, extra = {}) => ({ id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: Math.max(hp, 60), block: 0, hittable: true,
  intents: attack ? [{ type: "Attack", damage: attack, hits: 1, total: attack }] : [], powers: [], ...extra });
const live = (hp = 10, maxHp = hp) => ({ alive: true, hp, maxHp, block: 0, powers: [] });

function scenario({ hand, energy = 1, hp = 50, osty = live(), enemies = [brute(60)], powers = [], drawPileCards = [strike(), defend()], discardPileCards = [] }) {
  const s = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  s.ts = TS;
  s.run.hp = hp;
  s.run.character = "NECROBINDER";
  s.run.characterId = "CHARACTER.NECROBINDER";
  Object.assign(s.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [], osty,
    player: { hp, maxHp: 66, block: 0, powers },
    drawPile: drawPileCards.length, drawPileCards, discardPile: discardPileCards.length, discardPileCards,
    enemies
  });
  return s;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("Osty attack: Snap hits for Osty damage; with Osty dead it does nothing", () => {
  const alive = advise(scenario({ hand: [snap()], enemies: [brute(7)] }));
  assert.equal(alive.plan.status, "lethal", alive.recommendation);
  const dead = advise(scenario({ hand: [snap()], osty: { alive: false, hp: 0, maxHp: 10, block: 0, powers: [] }, enemies: [brute(7)] }));
  assert.notEqual(dead.plan.status, "lethal", dead.recommendation);
});

test("Calcify played this turn: Osty attacks +4 — Calcify then Snap kills 11", () => {
  const calcify = card("CARD.CALCIFY", "Calcify", "Power", 1, { CalcifyPower: { base: 4, value: 4 } });
  const advice = advise(scenario({ energy: 2, hand: [snap(), calcify], enemies: [brute(11)] }));
  assert.deepEqual(steps(advice), ["Calcify", "Snap"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Flatten costs 0 after an Osty attack this turn: Snap + Flatten on 1 energy", () => {
  const advice = advise(scenario({ energy: 1, hand: [flatten(), snap()], enemies: [brute(19)] }));
  assert.deepEqual(steps(advice), ["Snap", "Flatten"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Bone Shards kills Osty: High Five is never planned after it", () => {
  const shards = card("CARD.BONE_SHARDS", "Bone Shards", "Attack", 1, { ...odmg(9), Block: { base: 9, value: 9 } }, { target: "AllEnemies" });
  const five = card("CARD.HIGH_FIVE", "High Five", "Attack", 2, { ...odmg(11), VulnerablePower: { base: 2 } }, { target: "AllEnemies" });
  const advice = advise(scenario({ energy: 3, hand: [shards, five], enemies: [brute(60)] }));
  const order = steps(advice);
  if (order.includes("Bone Shards") && order.includes("High Five")) assert.ok(order.indexOf("High Five") < order.indexOf("Bone Shards"), order.join(" → "));
  assertInvariants(advice, 3);
});

test("Sacrifice: block = 3 × Osty max HP at play — summon first (5 → 10 max HP) for 30 block", () => {
  const sacrifice = card("CARD.SACRIFICE", "Sacrifice", "Skill", 1, { CalculatedBlock: { base: 0, value: 15 } }, { keywords: ["Retain"] });
  const bodyguard = card("CARD.BODYGUARD", "Bodyguard", "Skill", 1, { Summon: { base: 5 } });
  // 3 × 10: Osty принимает удар целиком (излишек удара, убившего Osty, пропадает) — остальные по тебе.
  const triple = brute(60, 10, { intents: [{ type: "Attack", damage: 10, hits: 3, total: 30 }] });
  const advice = advise(scenario({ energy: 2, hand: [sacrifice, bodyguard], osty: live(5), enemies: [triple] }));
  assert.deepEqual(steps(advice), ["Bodyguard", "Sacrifice"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});

test("Necro Mastery: Osty killed by Sacrifice deals its HP to every enemy", () => {
  const sacrifice = card("CARD.SACRIFICE", "Sacrifice", "Skill", 1, { CalculatedBlock: { base: 0, value: 30 } });
  const advice = advise(scenario({ energy: 1, hand: [sacrifice], osty: live(10), powers: [power("NECRO_MASTERY", 1)], enemies: [brute(10)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Reaper Form: attack damage becomes Doom — Strike leaves 6 HP with 6 Doom (dies at its turn end)", () => {
  const advice = advise(scenario({ energy: 1, hand: [strike()], powers: [power("REAPER_FORM", 1)], enemies: [brute(12)] }));
  assert.match(advice.detail, /Doom/, advice.detail);
});

test("Oblivion: each later card adds 3 Doom — Oblivion, Strike, Strike: 3 HP left with 6 Doom", () => {
  const oblivion = card("CARD.OBLIVION", "Oblivion", "Skill", 0, { DoomPower: { base: 3 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 2, hand: [strike(), strike(), oblivion], enemies: [brute(15)] }));
  assert.equal(steps(advice)[0], "Oblivion", steps(advice).join(" → "));
  assert.match(advice.detail, /Doom/, advice.detail);
});

test("No Escape: Doom 10 + 5 per 10 Doom on the target — 20 Doom becomes 40 on a 40 HP enemy", () => {
  const noEscape = card("CARD.NO_ESCAPE", "No Escape", "Skill", 1, { DoomThreshold: { base: 10 }, CalculationBase: { base: 10 }, CalculationExtra: { base: 5 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 1, hand: [noEscape], enemies: [brute(40, 12, { powers: [{ id: "POWER.DOOM_POWER", amount: 20 }] })] }));
  assert.match(advice.detail, /Doom 40/, advice.detail);
});

test("Debilitate: Vulnerable doubles (×2) for later attacks — 15 + 12 kills 27", () => {
  const debil = card("CARD.DEBILITATE", "Debilitate", "Attack", 1, { ...dmg(10, 15), DebilitatePower: { base: 2 } });
  const vuln = { id: "POWER.VULNERABLE_POWER", amount: 2 };
  const advice = advise(scenario({ energy: 2, hand: [strike(9), debil], enemies: [brute(27, 12, { powers: [vuln] })] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Sleight of Flesh: a debuff you apply deals 9 — Scourge (Doom) kills a 9 HP enemy", () => {
  const scourge = card("CARD.SCOURGE", "Scourge", "Skill", 1, { DoomPower: { base: 10 }, Cards: { base: 1 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 1, hand: [scourge], powers: [power("SLEIGHT_OF_FLESH", 9)], enemies: [brute(9)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Lethality played this turn: the first Attack ×1.5 — Strike 6 → 9", () => {
  const lethality = card("CARD.LETHALITY", "Lethality", "Power", 1, { LethalityPower: { base: 50, value: 50 } }, { keywords: ["Ethereal"] });
  const advice = advise(scenario({ energy: 2, hand: [strike(), lethality], enemies: [brute(9)] }));
  assert.deepEqual(steps(advice), ["Lethality", "Strike"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Transfigure: the next card costs +1 and plays twice — Strike 6 × 2 on 3 energy", () => {
  const transfigure = card("CARD.TRANSFIGURE", "Transfigure", "Skill", 1, { Energy: { base: 1 } }, { keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 3, hand: [strike(), transfigure], enemies: [brute(12)] }));
  assert.deepEqual(steps(advice), ["Transfigure", "Strike ×2"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 3);
});

test("Right Hand Hand in the discard pile: a 2-cost card brings it back — played free", () => {
  const rhh = card("CARD.RIGHT_HAND_HAND", "Right Hand Hand", "Attack", 0, { ...odmg(4), Energy: { base: 2 } });
  const advice = advise(scenario({ energy: 2, hand: [flatten()], discardPileCards: [rhh], enemies: [brute(16)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Banshee's Cry: −2 cost per Ethereal card played — two Ethereals bring 9 down to 5", () => {
  const banshee = card("CARD.BANSHEES_CRY", "Banshee's Cry", "Attack", 9, { ...dmg(33), Energy: { base: 2 } }, { target: "AllEnemies", keywords: ["Ethereal"] });
  const sculpt = () => card("CARD.SCULPTING_STRIKE", "Sculpting Strike", "Attack", 1, dmg(9), { keywords: ["Ethereal"] });
  const advice = advise(scenario({ energy: 7, hand: [banshee, sculpt(), sculpt()], enemies: [brute(51)] }));
  assert.deepEqual(steps(advice), ["Sculpting Strike", "Sculpting Strike", "Banshee's Cry"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Borrowed Time: +4 energy, every later card +1 cost — at most 2 Strikes after it", () => {
  const borrowed = card("CARD.BORROWED_TIME", "Borrowed Time", "Skill", 1, { Energy: { base: 4 }, ExtraCost: { base: 1 } });
  const advice = advise(scenario({ energy: 1, hand: [borrowed, strike(), strike(), strike()], enemies: [brute(60)] }));
  assert.ok(steps(advice).filter((s) => s === "Strike").length <= 2, steps(advice).join(" → "));
  assertInvariants(advice, 1);
});

test("Veilpiercer: the next Ethereal card is free — Veilpiercer, then Sculpting Strike for 0", () => {
  const veil = card("CARD.VEILPIERCER", "Veilpiercer", "Attack", 1, dmg(10), { keywords: ["Ethereal"] });
  const sculpt = card("CARD.SCULPTING_STRIKE", "Sculpting Strike", "Attack", 1, dmg(9), { keywords: ["Ethereal"] });
  const advice = advise(scenario({ energy: 1, hand: [sculpt, veil], enemies: [brute(19)] }));
  assert.deepEqual(steps(advice), ["Veilpiercer", "Sculpting Strike"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Haunt: a Soul played deals 7 past block", () => {
  const soul = card("CARD.SOUL", "Soul", "Skill", 0, { Cards: { base: 2 } }, { keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 0, hand: [soul], powers: [power("HAUNT", 7)], enemies: [brute(7, 12, { block: 5 })] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Capture Spirit: 3 unblockable damage — kills a 3 HP enemy behind 10 block", () => {
  const capture = card("CARD.CAPTURE_SPIRIT", "Capture Spirit", "Skill", 1, { ...dmg(3), Cards: { base: 3 } }, { target: "AnyEnemy" });
  const advice = advise(scenario({ energy: 1, hand: [capture], enemies: [brute(3, 12, { block: 10 })] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Danse Macabre: a 2+ cost card gives 4 block — Melancholy 13 + 4 covers 17", () => {
  const melancholy = card("CARD.MELANCHOLY", "Melancholy", "Skill", 2, { Block: { base: 13, value: 13 }, Energy: { base: 1 } });
  const advice = advise(scenario({ energy: 2, hand: [melancholy], powers: [power("DANSE_MACABRE", 4)], enemies: [brute(60, 17)] }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
});
