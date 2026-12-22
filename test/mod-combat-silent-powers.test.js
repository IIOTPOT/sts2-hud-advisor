require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Силы Silent по коду игры (advice/power-model.js): сила в бою и сила, сыгранная в этом ходу, — одни правила.
// Accuracy/Phantom Blades (первый Shiv хода) — прибавка к Shiv; Fan of Knives — Shiv по всем; Afterimage — блок
// за каждую карту; Strangle — урон врагу за каждую карту; Pounce — следующий Навык за 0; Burst — Навык дважды;
// Echoing Slash — повтор за убийство; Ricochet — случайные цели (в среднем, «проверь»).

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
const strike = () => card("CARD.STRIKE_SILENT", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6, 6, 6] } });
const defend = () => card("CARD.DEFEND_SILENT", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const survivor = () => card("CARD.SURVIVOR", "Survivor", "Skill", 1, { Block: { base: 8, value: 8 } });
const bladeDance = () => card("CARD.BLADE_DANCE", "Blade Dance", "Skill", 1, { Cards: { base: 3 } });
const accuracy = (n = 4) => card("CARD.ACCURACY", "Accuracy", "Power", 1, { AccuracyPower: { base: n } });
const shiv = () => card("CARD.SHIV", "Shiv", "Attack", 0, { Damage: { base: 4, value: 4, vs: [4, 4] } }, { keywords: ["Exhaust"] });
const strangle = () => card("CARD.STRANGLE", "Strangle", "Attack", 1, { Damage: { base: 8, value: 8, vs: [8] }, StranglePower: { base: 2 } });
const pounce = () => card("CARD.POUNCE", "Pounce", "Attack", 2, { Damage: { base: 14, value: 14, vs: [14] } });
const burst = () => card("CARD.BURST", "Burst", "Skill", 1, { Skills: { base: 1 } });
const echoingSlash = () => card("CARD.ECHOING_SLASH", "Echoing Slash", "Attack", 1, { Damage: { base: 10, value: 10, vs: [10, 10, 10] } }, { target: "AllEnemies" });
const ricochet = () => card("CARD.RICOCHET", "Ricochet", "Attack", 2, { Damage: { base: 3, value: 3, vs: [3, 3] }, Repeat: { base: 4 } }, { target: "RandomEnemy", keywords: ["Sly"] });
const noxious = () => card("CARD.NOXIOUS_FUMES", "Noxious Fumes", "Power", 1, { PoisonPerTurn: { base: 2 } });
const power = (key, amount) => ({ id: `POWER.${key}_POWER`, name: key, amount });
const foe = (hp, attack = 6, name = "Brute", extra = {}) => ({ id: `MONSTER.TEST_${name.toUpperCase()}`, name, hp, maxHp: 60, block: 0, hittable: true,
  intents: attack ? [{ type: "Attack", damage: attack, hits: 1, total: attack }] : [{ type: "Buff" }], powers: [], ...extra });

function scenario({ hand, energy = 3, hp = 50, enemies = [foe(60)], powers = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "SILENT";
  Object.assign(snap.combat, {
    energy, maxEnergy: 3, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 70, block: 0, powers },
    drawPile: 3, drawPileCards: [strike(), defend(), bladeDance()], discardPile: 0, discardPileCards: [], enemies
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("silent-powers/coverage: the power cards with trigger models are exact; random-target cards are «avg»", () => {
  for (const id of ["CARD.ACCURACY", "CARD.NOXIOUS_FUMES", "CARD.AFTERIMAGE", "CARD.PHANTOM_BLADES", "CARD.STRANGLE", "CARD.POUNCE",
    "CARD.BURST", "CARD.ENVENOM", "CARD.TRACKING", "CARD.FAN_OF_KNIVES", "CARD.EXPOSE", "CARD.ECHOING_SLASH", "CARD.SPEEDSTER"]) {
    assert.ok(["game", "modeled"].includes(cardEffect(id).category), `${id}: ${cardEffect(id).category}`);
  }
  assert.equal(cardEffect("CARD.RICOCHET").category, "avg");
});

test("silent-powers/accuracy: played this turn = already in play — Accuracy → Blade Dance kills 24 (3 × 8)", () => {
  const enemies = [foe(24, 12)];
  const played = advise(scenario({ hand: [accuracy(4), bladeDance()], energy: 2, enemies }));
  assert.equal(played.plan.status, "lethal", played.recommendation);
  assert.deepEqual(steps(played), ["Accuracy", "Blade Dance", "Shiv ×3"]);
  const held = advise(scenario({ hand: [bladeDance()], energy: 1, enemies, powers: [power("ACCURACY", 4)] }));
  assert.equal(held.plan.status, "lethal", held.recommendation);
  assertInvariants(played, 2);
});

test("silent-powers/phantom blades: only the first Shiv of the turn gets +9 — 13 + 4 + 4 = 21 kills 21, not 22", () => {
  const kill = advise(scenario({ hand: [bladeDance()], energy: 1, enemies: [foe(21, 12)], powers: [power("PHANTOM_BLADES", 9)] }));
  assert.equal(kill.plan.status, "lethal", kill.recommendation);
  const short = advise(scenario({ hand: [bladeDance()], energy: 1, enemies: [foe(22, 12)], powers: [power("PHANTOM_BLADES", 9)] }));
  assert.notEqual(short.plan.status, "lethal", short.recommendation);
});

test("silent-powers/fan of knives: a Shiv in hand hits every enemy — two 4-HP enemies die to one Shiv", () => {
  const advice = advise(scenario({ hand: [shiv(), defend()], energy: 1, enemies: [foe(4, 5, "Left"), foe(4, 5, "Right")], powers: [power("FAN_OF_KNIVES", 1)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.deepEqual(steps(advice), ["Shiv"]);
});

test("silent-powers/afterimage: 1 block per card played — three Strikes also block a 3 hit", () => {
  const advice = advise(scenario({ hand: [strike(), strike(), strike()], enemies: [foe(60, 3)], powers: [power("AFTERIMAGE", 1)] }));
  assert.deepEqual(steps(advice), ["Strike", "Strike", "Strike"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 3);
});

test("silent-powers/strangle: 8 now, then 2 per card played this turn — Strangle → Strike → Strike = 8 + 8 + 8 = 24 kills 24", () => {
  const advice = advise(scenario({ hand: [strangle(), strike(), strike()], enemies: [foe(24, 12)] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assert.equal(steps(advice)[0], "Strangle");
  assertInvariants(advice, 3);
});

test("silent-powers/pounce: the next Skill costs 0 — Pounce (2) + Survivor on 2 energy", () => {
  const advice = advise(scenario({ hand: [pounce(), survivor()], energy: 2, enemies: [foe(60, 8)] }));
  assert.deepEqual(steps(advice), ["Pounce", "Survivor"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 2);
});

test("silent-powers/burst: the next Skill is played twice — Burst → Survivor ×2 blocks 16", () => {
  const advice = advise(scenario({ hand: [burst(), survivor(), strike()], energy: 2, enemies: [foe(60, 16)] }));
  assert.deepEqual(steps(advice), ["Burst", "Survivor ×2"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assertInvariants(advice, 2);
});

test("silent-powers/echoing slash: two 10-HP kills → two more swings — the 30-HP enemy dies too", () => {
  const advice = advise(scenario({ hand: [echoingSlash()], energy: 1, enemies: [foe(10, 5, "A"), foe(10, 5, "B"), foe(30, 5, "C")] }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("silent-powers/ricochet: random targets against two enemies — no kill claim, «проверь»", () => {
  const advice = advise(scenario({ hand: [ricochet()], energy: 2, enemies: [foe(6, 5, "A"), foe(6, 5, "B")] }));
  assert.notEqual(advice.plan.status, "lethal", advice.recommendation);
  assert.match(advice.detail, /проверь/);
});

test("silent-powers/noxious fumes: a quiet turn (no attack) — the power is played for its future poison", () => {
  const advice = advise(scenario({ hand: [noxious(), defend()], energy: 1, enemies: [foe(60, 0)] }));
  assert.deepEqual(steps(advice), ["Noxious Fumes"], advice.recommendation);
  assertInvariants(advice, 1);
});
