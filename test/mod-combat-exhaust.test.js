require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Заголовок называет главную выгоду плана, а не итог по блоку; Second Wind знает, что сожжёт.
// Код игры: SecondWind.OnPlay — Exhaust каждой карты руки, кроме Attack, и блок за каждую;
// DrumOfBattle.AfterCardExhausted — энергия; FeelNoPainPower.AfterCardExhausted — блок.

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
const taunt = () => card("CARD.TAUNT", "Taunt+", "Skill", 1, { Block: { base: 7, value: 7 }, VulnerablePower: { base: 2 } },
  { target: "AnyEnemy", upgraded: true });
const pommel = () => card("CARD.POMMEL_STRIKE", "Pommel Strike+", "Attack", 1,
  { Damage: { base: 10, value: 16, vs: [16] }, Cards: { base: 2 } }, { upgraded: true });
const secondWind = () => card("CARD.SECOND_WIND", "Second Wind+", "Skill", 1, { Block: { base: 7, value: 7 } }, { upgraded: true });
const defend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const defendPlus = () => card("CARD.DEFEND_IRONCLAD", "Defend+", "Skill", 1, { Block: { base: 8, value: 8 } }, { upgraded: true });
const strike = () => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 9, vs: [9] } });
const bane = () => card("CARD.ASCENDERS_BANE", "Ascender's Bane", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable", "Ethereal"], target: "None" });
const wound = () => card("CARD.WOUND", "Wound", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable"], target: "None" });
const inflame = () => card("CARD.INFLAME", "Inflame", "Power", 1, { StrengthPower: { base: 2 } });
const drum = () => card("CARD.DRUM_OF_BATTLE", "Drum of Battle+", "Skill", 1, { Cards: { base: 2 }, Energy: { base: 3 } }, { upgraded: true });

function scenario({ hand, energy = 1, hp = 68, block = 0, enemy = {}, playerPowers = [], drawPileCards = [] }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 83, block, powers: [{ id: "POWER.STRENGTH_POWER", name: "Strength", amount: 3 }, ...playerPowers] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 5, discardPileCards: [],
    enemies: [{
      id: "MONSTER.AEONGLASS", name: "Aeonglass", hp: 476, maxHp: 512, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 11, hits: 2, total: 22 }], powers: [], ...enemy
    }]
  });
  return snap;
}

const steps = (advice) => advice.plan.steps.map((s) => s.card);

test("exhaust/headline: the hourglass hand names the Artifact charge, not the block total", () => {
  const advice = advise(scenario({
    hand: [secondWind(), pommel(), taunt(), defendPlus()], block: 43,
    enemy: { hp: 476, block: 33, powers: [{ id: "POWER.ARTIFACT_POWER", name: "Artifact", amount: 3 }] },
    drawPileCards: [taunt(), strike()]
  }));
  assert.equal(advice.recommendation, "Taunt+: снимет заряд Artifact (3 → 2)");
});

test("exhaust/headline: block over the incoming hit is not named; useful block is", () => {
  const spare = advise(scenario({ hand: [defendPlus(), strike()], energy: 2, block: 40 }));
  assert.doesNotMatch(spare.recommendation, /[Бб]лок/, spare.recommendation);
  const needed = advise(scenario({ hand: [defendPlus()], energy: 1, block: 0 }));
  assert.match(needed.recommendation, /^Блок 8/, needed.recommendation);
});

test("exhaust/second wind long fight: burns the curse, the wound and a Defend — names them, deck cleaner", () => {
  const advice = advise(scenario({ hand: [secondWind(), strike(), bane(), wound(), defend()], energy: 1 }));
  assert.deepEqual(steps(advice), ["Second Wind+"], advice.recommendation);
  assert.match(advice.detail, /Second Wind\+ — сожжёт Ascender's Bane, Wound, Defend/);
  assert.match(advice.detail, /колода чище/);
  assert.equal(advice.plan.blockGained, 21, JSON.stringify(advice.plan));
});

test("exhaust/second wind short fight: the enemy dies next turn — thinning is worth ~0, the Strike kills now", () => {
  const advice = advise(scenario({
    hand: [secondWind(), strike(), bane(), wound()], energy: 1,
    enemy: { hp: 9, maxHp: 60, intents: [{ type: "Attack", damage: 5, hits: 1, total: 5 }] }
  }));
  assert.deepEqual(steps(advice), ["Strike"], advice.recommendation);
});

test("exhaust/second wind keeps a key card: Inflame in hand, no attack incoming → no Second Wind", () => {
  const advice = advise(scenario({
    hand: [secondWind(), inflame(), defend()], energy: 1,
    enemy: { intents: [{ type: "Buff" }] }
  }));
  assert.notDeepEqual(steps(advice), ["Second Wind+"], advice.recommendation);
});

test("exhaust/drum synergy: Second Wind+ exhausts Drum of Battle+ → +3 energy for the Strikes", () => {
  const advice = advise(scenario({ hand: [secondWind(), drum(), strike(), strike()], energy: 1 }));
  const cards = steps(advice);
  assert.equal(cards[0], "Second Wind+", cards.join(","));
  assert.equal(cards.filter((c) => c === "Strike").length, 2, cards.join(","));
  assert.equal(advice.plan.energyGained, 3);
  assert.match(advice.detail, /Drum of Battle\+/);
});

test("exhaust/feel no pain: each burned card adds the power's block", () => {
  const advice = advise(scenario({
    hand: [secondWind(), bane(), wound()], energy: 1,
    playerPowers: [{ id: "POWER.FEEL_NO_PAIN_POWER", name: "Feel No Pain", amount: 3 }]
  }));
  assert.deepEqual(steps(advice), ["Second Wind+"]);
  assert.equal(advice.plan.blockGained, 7 * 2 + 3 * 2, JSON.stringify(advice.plan));
});
