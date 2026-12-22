const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { parseHandCard } = require("../src/advisor/advice/mod-combat");

// «Всегда предлагает добирать» (живой случай, Ironclad A6, этаж 46): рука 10 карт, энергия 4,
// HUD — «Сначала Drum of Battle+: добор 2», план Drum(1) + Bash(2) + Strike+ + Strike + Defend+ = 6 энергии.
// Код игры: Drum of Battle — «Draw 2. When this card is Exhausted, gain N energy»: энергия только при
// сжигании, не при розыгрыше. Расчёт считал её энергией розыгрыша. Полная рука: добор останавливается на
// лимите (CardPile.MaxCardsInHand = 10), лишние карты остаются в колоде добора.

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
const dmg = (value, vs) => ({ Damage: { base: value, value, vs: [vs] } });
const drum = () => card("CARD.DRUM_OF_BATTLE", "Drum of Battle+", "Skill", 1, { Cards: { base: 2 }, Energy: { base: 3 } }, { upgraded: true });
const fullHand = () => [
  card("CARD.ASCENDERS_BANE", "Ascender's Bane", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable", "Ethereal"], target: "None" }),
  drum(),
  card("CARD.STRIKE_IRONCLAD", "Strike+", "Attack", 1, dmg(12, 18), { upgraded: true }),
  card("CARD.DEFEND_IRONCLAD", "Defend+", "Skill", 1, { Block: { base: 8, value: 8 } }, { upgraded: true }),
  card("CARD.DEFEND_IRONCLAD", "Defend+", "Skill", 1, { Block: { base: 8, value: 8 } }, { upgraded: true }),
  card("CARD.EXPECT_A_FIGHT", "Expect a Fight", "Skill", 3, { CalculationBase: { base: 15 }, CalculationExtra: { base: 5 }, CalculatedBlock: { base: 30, value: 30 } }),
  card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, dmg(9, 13)),
  card("CARD.SECOND_WIND", "Second Wind", "Skill", 1, { Block: { base: 5, value: 5 } }),
  card("CARD.BASH", "Bash", "Attack", 2, { Damage: { base: 11, value: 11, vs: [16] }, VulnerablePower: { base: 2 } }),
  card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } })
];
const pile = () => [
  card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, dmg(9, 13)),
  card("CARD.POMMEL_STRIKE", "Pommel Strike+", "Attack", 1, { Damage: { base: 13, value: 13, vs: [19] }, Cards: { base: 2 } }, { upgraded: true }),
  card("CARD.INFLAME", "Inflame", "Power", 1, { StrengthPower: { base: 2 } }),
  card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } })
];

function scenario({ hand = fullHand(), energy = 4, drawPileCards = pile() } = {}) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = 41;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp: 41, maxHp: 82, block: 12, powers: [{ id: "POWER.STRENGTH_POWER", name: "Strength", amount: 3 }] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: 7, discardPileCards: [],
    enemies: [{
      id: "MONSTER.TEST_BRUTE", name: "Brute", hp: 100, maxHp: 148, block: 0, hittable: true,
      intents: [{ type: "Attack", damage: 6, hits: 3, total: 18 }],
      powers: [{ id: "POWER.STRENGTH_POWER", name: "Strength", amount: 6 }, { id: "POWER.VULNERABLE_POWER", name: "Vulnerable", amount: 3 }]
    }]
  });
  return snap;
}

// Шаги плана исполнимы: на каждом шаге стоимость ≤ энергии, с энергией, полученной по ходу.
function assertPlayable(advice, energy, hand) {
  let left = energy;
  const byName = new Map(hand.map((c) => [c.name, c]));
  for (const step of advice.plan.steps) {
    const c = byName.get(step.card);
    if (!c) continue; // зелье или карта из добора
    assert.ok(c.cost <= left, `${step.card} costs ${c.cost}, energy left ${left}: ${advice.plan.steps.map((s) => s.card).join(" → ")}`);
    left += (step.energy || 0) - c.cost;
  }
}

test("draw/drum: Drum of Battle gives energy only when exhausted — playing it gives none", () => {
  const pc = parseHandCard(drum(), 0, 4, []);
  assert.equal(pc.energyGain, 0);
  assert.equal(pc.draw, 2);
});

test("draw/full hand: 10 cards, 4 energy — no Drum first, the plan fits the energy", () => {
  const hand = fullHand();
  const advice = advise(scenario({ hand }));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.notEqual(cards[0], "Drum of Battle+", `${advice.recommendation} | ${cards.join(",")}`);
  assert.doesNotMatch(advice.recommendation, /добор/);
  assertPlayable(advice, 4, hand);
  // Энергия по ходу — только настоящая: Second Wind сжигает Drum of Battle+ (+3 при сжигании).
  assert.ok(advice.plan.energyUsed <= 4 + advice.plan.energyGained, `energy used ${advice.plan.energyUsed}`);
  if (advice.plan.energyGained > 0) assert.equal(cards[0], "Second Wind", cards.join(","));
  // Bash + удары или блок — по расчёту выживания/гонки; входящий 18 при блоке 12 — не больше 6 HP.
  assert.ok(cards.includes("Bash"), cards.join(","));
  assert.ok(advice.plan.hpLoss <= 6, advice.detail);
});

test("draw/hand space: one free slot after the draw card → the draw counts as 1 card", () => {
  const hand = fullHand();
  const advice = advise(scenario({ hand, energy: 6 }));
  const d = advice.plan.draw;
  if (d) assert.ok(d.space <= 1 + advice.plan.steps.findIndex((s) => s.draw > 0), JSON.stringify(d));
  assertPlayable(advice, 6, hand);
});

// Инвариант на всех боевых фикстурах мода: план не тратит больше энергии, чем есть, с полученной по ходу.
test("draw/invariant: every combat fixture's plan fits the energy (gained energy included)", () => {
  for (const name of fs.readdirSync(FIXTURES).filter((f) => /^combat-.*\.json$/.test(f))) {
    const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
    snap.ts = TS;
    const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 1500 }), {});
    const plan = analysis?.advice?.plan;
    if (!plan || plan.waiting) continue;
    const energy = Number(snap.combat.energy) || 0;
    assert.ok(plan.energyUsed <= energy + (plan.energyGained || 0),
      `${name}: used ${plan.energyUsed}, energy ${energy} + gained ${plan.energyGained}: ${plan.steps.map((s) => s.card).join(" → ")}`);
  }
});
