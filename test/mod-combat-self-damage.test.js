const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Самоурон ради добора должен окупаться. Живой случай (Ironclad A6, этаж 19, обычный бой): HP 61/72,
// энергия 3, Exoskeleton 22/26 HP (Hard to Kill 9 — не больше 9 HP за удар, Сила 2), атакует на 10, следующий
// ход — Enrage (бафф). Рука: Strike, Strike+, Flame Barrier, Offering+, Taunt; колода добора известна.
// HUD советовал «Сначала Offering+: добор 5 … −16 HP». Ценность добора считала все 5 карт сыгранными, хотя
// энергии на них — 3, и план копил энергию на добор вместо Flame Barrier. Верно: Flame Barrier + удар, 0 HP.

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
// Hard to Kill 9: превью урона по врагу (vs) не больше 9.
const dmg = (n) => ({ Damage: { base: n, value: n, vs: [Math.min(9, n)] } });
const strike = (n, upgraded = false) => card("CARD.STRIKE_IRONCLAD", upgraded ? "Strike+" : "Strike", "Attack", 1, dmg(n),
  { upgraded, keywords: ["Ethereal"] });
const flameBarrier = () => card("CARD.FLAME_BARRIER", "Flame Barrier", "Skill", 2,
  { Block: { base: 12, value: 14 }, DamageBack: { base: 4 } });
const offering = () => card("CARD.OFFERING", "Offering+", "Skill", 0,
  { HpLoss: { base: 6 }, Energy: { base: 2 }, Cards: { base: 5 } }, { upgraded: true, keywords: ["Exhaust"] });
const taunt = (upgraded = false) => card("CARD.TAUNT", "Taunt", "Skill", 1,
  { Block: { base: upgraded ? 7 : 6, value: upgraded ? 7 : 6 }, VulnerablePower: { base: upgraded ? 2 : 1 } },
  { target: "AnyEnemy", upgraded });
const drawPile = () => [
  card("CARD.BASH", "Bash", "Attack", 2, { Damage: { base: 8, value: 10, vs: [] }, VulnerablePower: { base: 2 } }),
  card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 8, value: 8 } }, { upgraded: true, keywords: ["Ethereal"] }),
  card("CARD.POMMEL_STRIKE", "Pommel Strike", "Attack", 1, { Damage: { base: 10, value: 12, vs: [] }, Cards: { base: 2 } }, { upgraded: true }),
  card("CARD.SECOND_WIND", "Second Wind", "Skill", 1, { Block: { base: 5, value: 7 } }),
  card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 9, value: 11, vs: [] } }, { upgraded: true, keywords: ["Ethereal"] }),
  card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, { Damage: { base: 6, value: 8, vs: [] } }, { keywords: ["Ethereal"] }),
  taunt(true)
];
const exoskeleton = (followUp) => ({
  id: "MONSTER.EXOSKELETON", name: "Exoskeleton", hp: 22, maxHp: 26, block: 0, hittable: true,
  intents: [{ type: "Attack", damage: 10, hits: 1, total: 10 }],
  powers: [
    { id: "POWER.HARD_TO_KILL_POWER", name: "Hard to Kill", amount: 9 },
    { id: "POWER.STRENGTH_POWER", name: "Strength", amount: 2 }
  ],
  followUp
});
const ENRAGE = [{ move: "ENRAGE_MOVE", intents: [{ type: "Buff" }], certain: true }];

function scenario({ hand, followUp = ENRAGE, hp = 61 }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.maxHp = 72;
  Object.assign(snap.combat, {
    energy: 3, turnState: "player", hand, handLimit: 10, potions: [],
    player: { hp, maxHp: 72, block: 0, powers: [] },
    drawPile: 7, drawPileCards: drawPile(), discardPile: 0, discardPileCards: [],
    enemies: [exoskeleton(followUp)]
  });
  return snap;
}

const cards = (advice) => advice.plan.steps.map((s) => s.card);

test("self-damage/exoskeleton: block and hit beat Offering+ — 0 HP lost instead of −16", () => {
  const advice = advise(scenario({ hand: [strike(6), strike(9, true), flameBarrier(), offering(), taunt()] }));
  const played = cards(advice);
  assert.ok(!played.includes("Offering+"), `no Offering+ in an ordinary fight with block in hand: ${played.join(",")}`);
  assert.ok(played.includes("Flame Barrier"), played.join(","));
  assert.ok(played.some((c) => c.startsWith("Strike")), played.join(","));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  assert.doesNotMatch(advice.recommendation, /Offering/);
});

test("self-damage/offering-kills: no block in hand, Offering+ draws the kill → it pays (−6 instead of −10)", () => {
  const advice = advise(scenario({ hand: [strike(6), strike(9, true), offering()] }));
  assert.equal(cards(advice)[0], "Offering+", advice.recommendation);
  // Показанный итог согласован с расчётом: самоурон 6, удар врага снимет добитие из добора.
  assert.ok(advice.plan.hpLoss <= 10, advice.detail);
});

test("self-damage/consistency: a shown draw plan never leaves blockable damage unblocked with energy to spare", () => {
  const advice = advise(scenario({ hand: [strike(6), strike(9, true), flameBarrier(), offering(), taunt()] }));
  if (cards(advice).includes("Offering+")) {
    assert.ok(cards(advice).includes("Flame Barrier") || advice.plan.hpLoss <= 6, advice.detail);
  }
});

// Цена HP на акт (hp-cost.js): без маршрута — обычная (костры впереди неизвестны); конец акта без
// костров до босса и с запасом HP — дешевле (Древний вернёт недостающее); маршрут известен по карте.
test("self-damage/hp-price: act-wide HP cost only with a known route; cheap before the boss with HP to spare", () => {
  const plain = advise(scenario({ hand: [strike(6), flameBarrier()] }));
  assert.equal(plain.plan.hpCost, null, "no route — no act-wide price");
  const snap = scenario({ hand: [strike(6), flameBarrier()], hp: 72 });
  snap.run.act = 1;
  snap.run.floor = 14;
  snap.run.ascension = 0;
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 1500 }), { routeAhead: { bossIn: 2, eliteIn: null, restIn: null } });
  const cost = analysis.advice.plan.hpCost;
  assert.ok(cost, "route known → act-wide price");
  assert.ok(cost.perHp < 1, `HP is cheap right before the boss at full HP: ${JSON.stringify(cost)}`);
});
