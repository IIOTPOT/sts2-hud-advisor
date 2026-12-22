require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { cardEffectCoverage } = require("../src/advisor/card-effects");

// Модель хода с картами, которые действуют на тебя и на руку (три живых случая со скриншотов):
//  1) Toxins ×2 в руке (−5 HP каждая в конце хода) и Offering (самоурон) — HP 29;
//  2) ложное «не выжить», когда в руке Offering+ / Luminesce, а в колоде добора есть блок — HP 17;
//  3) Thrash сжигает случайную Атаку руки — Perfected Strike надо сыграть до него — HP 3.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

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
const dmg = (n, enemies) => ({ Damage: { base: n, value: n, vs: Array(enemies).fill(n) } });
const strike = (n = 6, enemies = 1) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, dmg(n, enemies));
const defend = (b = 5) => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: b, value: b } });
const luminesce = () => card("CARD.LUMINESCE", "Luminesce", "Skill", 0, { Energy: { base: 2 } }, { keywords: ["Exhaust", "Retain"] });
const offering = (upgraded = false) => card("CARD.OFFERING", "Offering", "Skill", 0,
  { HpLoss: { base: 6 }, Energy: { base: 2 }, Cards: { base: upgraded ? 5 : 3 } }, { upgraded, keywords: ["Exhaust"] });
const toxic = (enemies = 2) => card("CARD.TOXIC", "Toxic", "Status", 1, dmg(5, enemies), { keywords: ["Exhaust"], target: "None" });
const tremble = () => card("CARD.TREMBLE", "Tremble", "Skill", 1, { VulnerablePower: { base: 2 } }, { target: "AnyEnemy" });
const cruelty = () => card("CARD.CRUELTY", "Cruelty", "Power", 1, { CrueltyPower: { base: 25 } });
const bane = () => card("CARD.ASCENDERS_BANE", "Ascender's Bane", "Curse", -1, {},
  { canPlay: false, keywords: ["Unplayable", "Ethereal"], target: "None" });

function scenario({ hp, energy = 3, hand, enemies, drawPileCards = null, discardPileCards = [], potions = [] }) {
  const snap = fixture("combat-block.json");
  snap.ts = TS;
  snap.run.hp = hp;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions,
    player: { hp, maxHp: 80, block: 0, powers: [] },
    drawPile: drawPileCards ? drawPileCards.length : 8,
    drawPileCards, discardPileCards, enemies
  });
  return snap;
}
const enemy = (id, hp, maxHp, intents, powers = []) => ({ id, name: "x", hp, maxHp, block: 0, hittable: true, intents, powers });
const attack = (damage, hits = 1) => ({ type: "Attack", damage, hits, total: damage * hits });
const reattach = [{ id: "POWER.REATTACH_POWER", name: "loc:Reattach", amount: 25 }];

test("hand/toxins: unplayed Toxins and Offering's self-damage are in the HP loss; Toxins are weighed", () => {
  const advice = advise(scenario({
    hp: 29,
    hand: [luminesce(), toxic(), toxic(), tremble(), offering(true), bane(), cruelty(), offering()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, 44, [attack(13)]), enemy("MONSTER.MYTE", 41, 64, [{ type: "Debuff" }])]
  }));
  const cards = advice.plan.steps.map((s) => s.card);
  const toxinsPlayed = cards.filter((c) => c === "Toxic").length;
  const offerings = cards.filter((c) => c.startsWith("Offering")).length;
  assert.ok(offerings < 2, `no two Offerings in a row at 29 HP without need: ${cards.join(",")}`);
  // Итог HP: 13 входящего (блока в руке нет) + 5 за каждую несыгранную Toxic + 6 за каждую Offering.
  assert.equal(advice.plan.hpLoss, 13 + 5 * (2 - toxinsPlayed) + 6 * offerings, cards.join(","));
  const lossBy = advice.plan.lossBy;
  assert.ok(lossBy, "HP loss breakdown in the payload");
  assert.equal(lossBy.attacks, 13);
  assert.equal(lossBy.endTurn.reduce((s, x) => s + x.amount, 0), 5 * (2 - toxinsPlayed));
  assert.equal(lossBy.self, 6 * offerings);
  if (toxinsPlayed < 2) assert.match(advice.detail, /Toxic/);
  else assert.ok(advice.plan.statusCards.every((s) => s.action === "play"), JSON.stringify(advice.plan.statusCards));
  assert.equal(advice.plan.statusCards.length, 2, "both Toxins are listed with a decision");
});

test("hand/toxins-explained: no energy for Toxins → the loss is shown and the reason is named", () => {
  const advice = advise(scenario({
    hp: 40, energy: 1,
    hand: [toxic(1), defend(8)],
    enemies: [enemy("MONSTER.JAW_WORM", 40, 44, [attack(10)])]
  }));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.deepEqual(cards, ["Defend"], "blocking 8 of 10 beats removing a 5-damage Toxic");
  assert.equal(advice.plan.hpLoss, 7, "10 + 5 (Toxic) − 8 block");
  assert.match(advice.detail, /Toxic/);
  assert.match(advice.detail, /−5/);
});

test("hand/millipede: draw and energy in hand → never 'doomed'; Luminesce/Offering+ first", () => {
  const advice = advise(scenario({
    hp: 17,
    hand: [luminesce(), card("CARD.COLOSSUS", "Colossus", "Skill", 1, { Block: { base: 4, value: 4 }, Colossus: { base: 1 } }),
      offering(true), card("CARD.INFLAME", "Inflame", "Power", 1, { StrengthPower: { base: 3 } }, { upgraded: true }),
      strike(6, 3), strike(6, 3)],
    drawPileCards: [defend(), defend(), defend(), strike(6, 3), strike(6, 3), card("CARD.BASH", "Bash", "Attack", 2,
      { Damage: { base: 8, value: 8, vs: [8, 8, 8] }, VulnerablePower: { base: 2 } })],
    enemies: [
      enemy("MONSTER.DECIMILLIPEDE_SEGMENT_FRONT", 28, 40, [attack(6), { type: "Debuff" }], reattach),
      enemy("MONSTER.DECIMILLIPEDE_SEGMENT_MIDDLE", 38, 44, [attack(7, 2)], reattach),
      enemy("MONSTER.DECIMILLIPEDE_SEGMENT_BACK", 12, 46, [attack(6), { type: "Buff" }], reattach)
    ]
  }));
  assert.notEqual(advice.plan.status, "doomed");
  assert.doesNotMatch(advice.recommendation, /не выжить/);
  assert.ok(["Luminesce", "Offering+"].includes(advice.plan.steps[0].card), advice.plan.steps.map((s) => s.card).join(","));
  assert.equal(advice.plan.survives, true);
});

test("hand/draw-chance: only the draw can save → 'Смертельно без добора', survival chance counted", () => {
  const advice = advise(scenario({
    hp: 12, energy: 1,
    hand: [offering(true), strike()],
    drawPileCards: [defend(), defend(), defend(), defend(), strike(), strike()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, 44, [attack(15)])]
  }));
  assert.equal(advice.plan.status, "draw_chance");
  assert.equal(advice.plan.steps[0].card, "Offering+");
  assert.match(advice.recommendation, /^Смертельно без добора — играй Offering\+ \(5 карт, \+2 энергии\)/);
  // 5 из 6: минимум 3 Defend → 15 блока на 3 энергии (1 + 2 от Offering+) — выживание гарантировано.
  assert.equal(advice.plan.draw.survival, 1);
  assert.match(advice.detail, /после добора пересчитаю/);
});

test("hand/draw-chance: self-damage that kills is never suggested → cautious 'по расчёту не выжить'", () => {
  const advice = advise(scenario({
    hp: 6, energy: 1,
    hand: [offering(true), strike()],
    drawPileCards: [defend(), defend(), defend(), defend(), strike(), strike()],
    enemies: [enemy("MONSTER.JAW_WORM", 40, 44, [attack(15)])]
  }));
  assert.equal(advice.plan.status, "doomed");
  assert.ok(!advice.plan.steps.some((s) => s.card.startsWith("Offering")), "Offering would kill at 6 HP");
  assert.match(advice.recommendation, /по расчёту не выжить/);
});

test("hand/thrash: Perfected Strike before Thrash (Thrash may exhaust it), reason named", () => {
  const perfected = card("CARD.PERFECTED_STRIKE", "Perfected Strike", "Attack", 2,
    { CalculationBase: { base: 6 }, ExtraDamage: { base: 2 }, CalculatedDamage: { base: 6, value: 23, vs: [23, 23] } });
  const thrash = card("CARD.THRASH", "Thrash", "Attack", 1, dmg(13, 2), { keywords: [] });
  const advice = advise(scenario({
    hp: 3,
    hand: [perfected, thrash, strike(6, 2), card("CARD.BASH", "Bash", "Attack", 2,
      { Damage: { base: 8, value: 8, vs: [8, 8] }, VulnerablePower: { base: 2 } }), defend()],
    enemies: [
      enemy("MONSTER.DECIMILLIPEDE_SEGMENT_FRONT", 22, 40, [attack(7, 2)], reattach),
      enemy("MONSTER.DECIMILLIPEDE_SEGMENT_MIDDLE", 25, 44, [attack(8), { type: "Debuff" }], reattach)
    ]
  }));
  const cards = advice.plan.steps.map((s) => s.card);
  assert.ok(cards.includes("Thrash") && cards.includes("Perfected Strike"), cards.join(","));
  assert.ok(cards.indexOf("Perfected Strike") < cards.indexOf("Thrash"), `Perfected Strike first: ${cards.join(",")}`);
  assert.match(advice.detail, /Thrash может (её |его )?сжечь/);
  // Оба живых сегмента умирают (третий уже мёртв, оживает) — по ReattachPower бой кончается: летал честный.
  assert.equal(advice.plan.lethal, true);
});

test("hand/coverage: every player card is classified, none unknown for Ironclad and colorless", () => {
  const cov = cardEffectCoverage();
  for (const pool of ["Ironclad", "Colorless", "Curse", "Status"]) {
    assert.ok(cov[pool], pool);
    assert.equal(cov[pool].unknown, 0, `${pool}: ${JSON.stringify(cov[pool])}`);
  }
  const total = Object.values(cov).reduce((s, p) => s + p.game + p.modeled + p.approx + p.unknown, 0);
  assert.ok(total > 500, `all pools: ${total}`);
});
