require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffect } = require("../src/advisor/card-effects");

// Necrobinder по коду игры: Osty (DieForYouPower) принимает непогашенный блоком урон каждого удара атаки,
// излишек удара, убившего Osty, пропадает; OstyCmd.Summon — +макс. HP живому или оживление с HP = призыв.
// Doom (DoomPower): враг с Doom ≥ HP умирает в конце своего хода; Artifact снимает Doom как дебафф.
// Мод ≥ 0.3.7 отдаёт combat.osty.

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
const bodyguard = () => card("CARD.BODYGUARD", "Bodyguard", "Skill", 1, { Summon: { base: 5 } });
const negativePulse = () => card("CARD.NEGATIVE_PULSE", "Negative Pulse", "Skill", 1, { Block: { base: 5, value: 5 }, DoomPower: { base: 7 } }, { target: "AllEnemies" });
const scourge = () => card("CARD.SCOURGE", "Scourge", "Skill", 1, { DoomPower: { base: 10 }, Cards: { base: 1 } }, { target: "AnyEnemy" });
const strike = () => card("CARD.STRIKE_NECROBINDER", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [6] } });
const defend = () => card("CARD.DEFEND_NECROBINDER", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });

function scenario({ hand, energy = 1, hp = 50, osty = null, enemies, drawPileCards = [strike(), defend()] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "NECROBINDER";
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [], osty,
    player: { hp, maxHp: 66, block: 0, powers: [] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 0, discardPileCards: [],
    enemies: enemies || [{ id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 60, maxHp: 60, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 12, hits: 1, total: 12 }], powers: [] }]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);
function assertInvariants(advice, energy) {
  assert.ok(advice.plan.energyUsed <= energy + (advice.plan.energyGained || 0), `energy ${advice.plan.energyUsed}/${energy}`);
  if (advice.plan.steps.length) assert.doesNotMatch(advice.recommendation, /ничего не играть/);
}

test("necro/coverage: summon and Doom cards are exact; No Escape (calculated Doom) too", () => {
  for (const id of ["CARD.BODYGUARD", "CARD.AFTERLIFE", "CARD.NEGATIVE_PULSE", "CARD.SCOURGE", "CARD.DEATHBRINGER"]) {
    assert.notEqual(cardEffect(id).category, "approx", id);
  }
  assert.equal(cardEffect("CARD.NO_ESCAPE").category, "modeled"); // Doom = база + 5 за каждые 10 Doom цели
});

test("necro/bodyguard: no Osty, one 12 hit — Osty with 5 HP takes 5, the other 7 come back to you", () => {
  const advice = advise(scenario({ hand: [bodyguard()], osty: { alive: false, hp: 0, maxHp: 0, block: 0, powers: [] } }));
  assert.deepEqual(steps(advice), ["Bodyguard"], advice.recommendation);
  assert.equal(advice.plan.hpLoss, 7, advice.detail);
  assert.match(advice.detail, /Osty примет 5 урона и погибнет/);
  assertInvariants(advice, 1);
});

test("necro/osty buffer: Osty 10 HP vs 3×5 — two hits to Osty, the third to you", () => {
  const advice = advise(scenario({
    hand: [strike()], osty: { alive: true, hp: 10, maxHp: 10, block: 0, powers: [] },
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 40, maxHp: 40, block: 0, hittable: true, intents: [{ type: "Attack", damage: 5, hits: 3, total: 15 }], powers: [] }]
  }));
  assert.equal(advice.plan.hpLoss, 5, advice.detail);
  assertInvariants(advice, 1);
});

test("necro/doom: Negative Pulse puts 7 Doom on a 6-HP enemy — it dies at the end of its turn", () => {
  const advice = advise(scenario({
    hand: [negativePulse(), strike()], energy: 1,
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 30, maxHp: 30, block: 0, hittable: true, intents: [{ type: "Attack", damage: 4, hits: 1, total: 4 }], powers: [{ id: "POWER.DOOM_POWER", name: "Doom", amount: 24 }] }]
  }));
  assert.deepEqual(steps(advice), ["Negative Pulse"], advice.recommendation);
  assert.match(advice.detail, /Doom 31 ≥ HP 30: Test Imp умрёт в конце своего хода/);
});

test("necro/doom artifact: Artifact eats the Doom — Scourge is not a doom kill", () => {
  const advice = advise(scenario({
    hand: [scourge()], energy: 1,
    enemies: [{ id: "MONSTER.TEST_IMP", name: "Imp", hp: 8, maxHp: 30, block: 0, hittable: true, intents: [{ type: "Attack", damage: 4, hits: 1, total: 4 }], powers: [{ id: "POWER.ARTIFACT_POWER", name: "Artifact", amount: 1 }] }]
  }));
  assert.doesNotMatch(advice.detail, /умрёт в конце своего хода/);
});
