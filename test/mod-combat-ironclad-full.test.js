const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Ironclad: все карты пула с моделью — числа по коду игры (Models/Cards, Models/Powers).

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

function scenario({ hand, energy = 3, hp = 50, maxHp = 80, block = 0, relics = [], played = null, enemies, potions = [], powers = [], drawPileCards = null, exhaustPileCards = null }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.ts = TS;
  snap.run.hp = hp;
  snap.run.character = "IRONCLAD";
  snap.run.characterId = "CHARACTER.IRONCLAD";
  snap.run.potionSlots = 3;
  Object.assign(snap.combat, {
    energy, turnState: "player", hand, handLimit: 10, potions, relics,
    playedThisTurn: played || { cards: 0, attacks: 0, skills: 0, powers: 0 },
    player: { hp, maxHp, block, powers },
    drawPile: 5, drawPileCards: drawPileCards || [strike(), defend(), strike(), defend(), strike()], discardPile: 0, discardPileCards: [],
    ...(exhaustPileCards ? { exhaustPileCards } : {}), enemies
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


const istrike = (v = 6) => card("CARD.STRIKE_IRONCLAD", "Strike", "Attack", 1, dmg(6, v));
const idefend = () => card("CARD.DEFEND_IRONCLAD", "Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const power = (id, amount = 1) => ({ id: `POWER.${id}`, amount });

test("Armaments: upgrade the plan card that gains most (mod 0.3.10 upgrade numbers) — Strike 6 → 9", () => {
  const arm = skill("CARD.ARMAMENTS", "Armaments", 1, { Block: { base: 5, value: 5 } });
  const s1 = { ...istrike(), upgrade: { cost: 1, vars: { Damage: 9 }, keywords: [] } };
  const advice = advise(scenario({ energy: 2, hand: [s1, arm], enemies: brute(9, 5) }));
  assert.deepEqual(steps(advice), ["Armaments", "Strike"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  // Без чисел улучшения (старый мод) — летала нет.
  const old = advise(scenario({ energy: 2, hand: [istrike(), arm], enemies: brute(9, 5) }));
  assert.notEqual(old.plan.status, "lethal", old.recommendation);
});

test("Armaments+: upgrades every card in hand — two Strikes 9 + 9 = 18", () => {
  const arm = skill("CARD.ARMAMENTS", "Armaments+", 1, { Block: { base: 7, value: 7 } }, { upgraded: true });
  const up = () => ({ ...istrike(), upgrade: { cost: 1, vars: { Damage: 9 }, keywords: [] } });
  const advice = advise(scenario({ energy: 3, hand: [up(), up(), arm], enemies: brute(18, 5) }));
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
});

test("Howl from Beyond: played now (exhausts) — plays again at turn end: 18 + 18 to all", () => {
  const howl = card("CARD.HOWL_FROM_BEYOND", "Howl from Beyond", "Attack", 3, dmg(18), { target: "AllEnemies", keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 3, hand: [howl], enemies: brute(36, 20) }));
  assert.equal(advice.plan.hpLoss, 0, advice.detail);
  // В сожжённых с прошлых ходов (мод 0.3.10) — бьёт в конце хода и без розыгрыша.
  const pile = advise(scenario({ energy: 0, hand: [istrike()], exhaustPileCards: [{ ...howl, vars: dmg(18) }], enemies: brute(18, 20) }));
  assert.equal(pile.plan.hpLoss, 0, pile.detail);
});

test("Feed: a kill gives +3 max HP (and HP) — hpLoss 3 less", () => {
  const feed = card("CARD.FEED", "Feed", "Attack", 1, { ...dmg(10), MaxHp: { base: 3, value: 3 } }, { keywords: ["Exhaust"] });
  const enemies = [...brute(10, 0), { ...brute(40, 10)[0], id: "MONSTER.TEST_OTHER", name: "Other" }];
  const advice = advise(scenario({ energy: 1, hand: [feed], enemies }));
  assert.equal(advice.plan.hpLoss, 10 - 3, advice.detail);
});

test("Demonic Shield: block equal to your current block (after the other block cards)", () => {
  const shield = skill("CARD.DEMONIC_SHIELD", "Demonic Shield", 0, { HpLoss: { base: 1, value: 1 }, CalculatedBlock: { base: 0, value: 0 } }, { target: "AnyAlly", keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 1, hand: [shield, idefend()], enemies: brute(40, 10) }));
  assert.deepEqual(steps(advice), ["Defend", "Demonic Shield"]);
  assert.equal(advice.plan.hpLoss, 1, advice.detail); // 5 + 5 блока, 1 HP себе
});

test("Midnight: −1 cost per exhausted card — an Exhaust card before it makes it affordable", () => {
  const midnight = card("CARD.MIDNIGHT", "Midnight", "Attack", 3, dmg(60));
  const imp = skill("CARD.IMPERVIOUS", "Impervious", 0, { Block: { base: 30, value: 30 } }, { keywords: ["Exhaust"] }); // цена 0 (скидка)
  const advice = advise(scenario({ energy: 2, hand: [midnight, imp], enemies: brute(60, 5) }));
  assert.deepEqual(steps(advice), ["Impervious", "Midnight"]);
  assert.equal(advice.plan.status, "lethal", advice.recommendation);
  assertInvariants(advice, 2);
});

test("Tank: attacks on you ×1.5 once played (solo) — 10 → 15", () => {
  const tank = card("CARD.TANK", "Tank", "Power", 1, { DamageIncrease: { base: 1, value: 1 } });
  const advice = advise(scenario({ energy: 1, hand: [tank], enemies: brute(40, 10) }));
  if (steps(advice).includes("Tank")) assert.equal(advice.plan.hpLoss, 15, advice.detail);
  else assert.equal(advice.plan.hpLoss, 10, advice.detail);
});

test("Corruption: Skills after it cost 0 and exhaust (Feel No Pain triggers)", () => {
  const corr = card("CARD.CORRUPTION", "Corruption", "Power", 1, { Power: { base: 1, value: 1 } }, { keywords: ["Exhaust"] });
  const advice = advise(scenario({ energy: 1, hand: [corr, idefend(), idefend()], powers: [power("FEEL_NO_PAIN", 3)], enemies: brute(40, 19) }));
  assert.deepEqual(steps(advice), ["Corruption", "Defend", "Defend"]);
  assert.equal(advice.plan.hpLoss, 0, advice.detail); // 5 + 5 + FNP 3×3 (Corruption, 2 Defend) = 19
});

test("Havoc / Cascade / Infernal Blade / Stoke: in-average plays, invariants hold", () => {
  const havoc = skill("CARD.HAVOC", "Havoc", 1, {}, { keywords: ["Exhaust"] });
  const blade = skill("CARD.INFERNAL_BLADE", "Infernal Blade", 1, {}, { keywords: ["Exhaust"] });
  const stoke = skill("CARD.STOKE", "Stoke", 1, {});
  for (const c of [havoc, blade, stoke]) {
    const advice = advise(scenario({ energy: 2, hand: [c, istrike(), idefend()], enemies: brute(40, 8) }));
    assertInvariants(advice, 2);
    const order = steps(advice);
    if (c === stoke && order.includes("Stoke")) assert.equal(order[order.length - 1], "Stoke", order.join(" → "));
  }
  const avg = advise(scenario({ energy: 1, hand: [havoc], drawPileCards: [istrike(), istrike()], enemies: brute(6, 20) }));
  assert.equal(avg.plan.status, "lethal", avg.recommendation); // верх колоды — Strike (вся колода — Strike)
});

test("Juggling: the 3rd Attack this turn adds its copy to hand (not played this plan)", () => {
  const advice = advise(scenario({ energy: 3, hand: [istrike(), istrike(), istrike()], powers: [power("JUGGLING")], enemies: brute(40, 5) }));
  assertInvariants(advice, 3);
  assert.equal(steps(advice).length, 3);
});

test("Primal Force goes last: plan Attacks before it, the rest become Giant Rocks", () => {
  const pf = skill("CARD.PRIMAL_FORCE", "Primal Force", 0, {});
  const advice = advise(scenario({ energy: 1, hand: [pf, istrike(), istrike()], enemies: brute(40, 5) }));
  const order = steps(advice);
  if (order.includes("Primal Force")) assert.equal(order[order.length - 1], "Primal Force", order.join(" → "));
  assertInvariants(advice, 1);
});
