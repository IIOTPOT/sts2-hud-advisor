const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

// Sovereign Blade и Forge (ForgeCmd, SummonForth). Закалка хранится на самой карте (Damage) и растёт у всех клинков,
// где бы они ни лежали. Нет клинка вне сожжённых — первая закалка создаёт его в руке (10 + N). Summon Forth
// возвращает в руку клинки из любой стопки, потом закаляет. Клинок — Retain.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const card = (id, name, type, cost, vars, extra = {}) => ({
  id: `CARD.${id}`, name, type, cost, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const vs = (n) => ({ base: n, value: n, vs: [n, n] });
const pile = (n) => ({ base: n, value: n, vs: [] });
const forge = (n) => ({ Forge: { base: n, value: n } });
const strike = (n = 6) => card("STRIKE_REGENT", "Strike", "Attack", 1, { Damage: vs(n) });
const defend = (n = 5) => card("DEFEND_REGENT", "Defend", "Skill", 1, { Block: { base: n, value: n } });
const summon = (n = 8) => card("SUMMON_FORTH", "Summon Forth", "Skill", 0, forge(n));
const wrought = (cost = 0) => card("WROUGHT_IN_WAR", "Wrought in War", "Attack", cost, { Damage: vs(7), ...forge(7) });
const refine = () => card("REFINE_BLADE", "Refine Blade", "Skill", 1, forge(8));
const blade = (n, damage = vs(n)) => card("SOVEREIGN_BLADE", "Sovereign Blade", "Attack", 2, { Damage: damage, Repeat: { base: 1, value: 1 } }, { keywords: ["Retain"] });
const outBlade = (n) => blade(n, pile(n));
const power = (id, amount) => ({ id: `POWER.${id}_POWER`, name: id, amount, displayAmount: amount });
const foe = (hp, attack, extra = {}) => ({ index: 0, id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: Math.max(100, hp), block: 0, hittable: true, powers: [],
  intents: attack ? [{ type: "Attack", damage: attack, hits: 1, total: attack }] : [{ type: "Buff" }], ...extra });

function plan({ hand, energy = 3, hp = 55, enemies, powers = [], draw = [strike(), defend()], discard = [], exhaust = [], potions = [], room = null }) {
  const s = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  s.ts = TS;
  s.run.hp = hp;
  s.run.character = "REGENT";
  if (room) s.run.room = room;
  Object.assign(s.combat, { turn: 3, energy, maxEnergy: 3, stars: 1, turnState: "player", hand, handLimit: 10, potions,
    player: { hp, maxHp: 88, block: 0, powers }, enemies, drawPile: draw.length, drawPileCards: draw,
    discardPile: discard.length, discardPileCards: discard, exhaustPileCards: exhaust });
  const { advice } = buildModAnalysis(interpretSnapshot(s, { now: TS + 1500 }), {});
  assert.ok(advice.recommendation.length <= 70, advice.recommendation);
  assert.ok(advice.detail.length <= 230, advice.detail);
  return { ...advice, names: advice.plan.steps.map((x) => x.card.replace(/\+$/, "")) };
}

test("live 8: Summon Forth returns the forged blade, Wrought in War forges, then the blade hits", () => {
  const dot = card("PALE_BLUE_DOT", "Pale Blue Dot", "Power", 0, { Cards: { base: 1 }, CardPlay: { base: 5 } });
  const a = plan({ hand: [summon(), dot, wrought(), strike(9)], draw: [outBlade(23), defend(), defend()], enemies: [foe(67, 45, { powers: [power("STRENGTH", 10)] })] });
  const at = (n) => a.names.indexOf(n);
  assert.ok(at("Summon Forth") >= 0 && at("Sovereign Blade") > at("Summon Forth") && at("Sovereign Blade") > at("Wrought in War"), a.names.join(" → "));
  assert.equal(a.plan.status, "plan");
  assert.match(a.recommendation, /54/, "7 + (23 + 8 + 7) + 9");
});

test("live 8 with the Vulnerable Potion: 1.5 × the forged blade is lethal", () => {
  const potion = { id: "POTION.VULNERABLE_POTION", name: "Vulnerable Potion", target: "AnyEnemy", vars: { VulnerablePower: { base: 3 } } };
  const a = plan({ hand: [summon(), wrought(), strike(9)], draw: [outBlade(23), defend()], potions: [potion], room: "Boss", enemies: [foe(67, 45)] });
  assert.equal(a.plan.status, "lethal", a.recommendation);
  assert.ok(a.names.indexOf("Vulnerable Potion") < a.names.indexOf("Sovereign Blade"));
});

test("the blade comes back from the discard and even the exhaust pile", () => {
  for (const where of ["discard", "exhaust"]) {
    const a = plan({ hand: [summon()], [where]: [outBlade(20)], enemies: [foe(28, 10)] });
    assert.deepEqual([a.names, a.plan.status], [["Summon Forth", "Sovereign Blade"], "lethal"], where);
  }
});

test("the first forge of the combat creates the blade in hand: 10 + 8", () => {
  const a = plan({ hand: [refine()], enemies: [foe(18, 10)] });
  assert.deepEqual([a.names, a.plan.status], [["Refine Blade", "Sovereign Blade"], "lethal"]);
  assert.notEqual(plan({ hand: [refine()], enemies: [foe(19, 10)] }).plan.status, "lethal");
});

test("a new blade carries the player's Strength; an attack that forges creates it too", () => {
  const a = plan({ hand: [wrought(1)], powers: [power("STRENGTH", 2)], enemies: [foe(26, 10)] });
  assert.deepEqual([a.names, a.plan.status], [["Wrought in War", "Sovereign Blade"], "lethal"]);
});

test("a blade in the draw pile: forge makes it stronger but does not bring it — no blade in the plan", () => {
  const a = plan({ hand: [refine(), strike()], draw: [outBlade(23)], enemies: [foe(30, 5)] });
  assert.ok(!a.names.includes("Sovereign Blade"), a.names.join(", "));
});

test("no energy for the returned blade — it is not in the plan", () => {
  const a = plan({ hand: [summon()], energy: 1, draw: [outBlade(23)], enemies: [foe(30, 5)] });
  assert.ok(!a.names.includes("Sovereign Blade"));
  assert.deepEqual(a.names, ["Summon Forth"], "it is retained, so the return and the forge still pay");
});

test("the enemy is already Vulnerable: forge counts ×1.5, the pile blade too", () => {
  const v = { powers: [power("VULNERABLE", 2)] };
  assert.equal(plan({ hand: [summon()], draw: [outBlade(20)], enemies: [foe(42, 5, v)] }).plan.status, "lethal");
  assert.notEqual(plan({ hand: [summon()], draw: [outBlade(20)], enemies: [foe(43, 5, v)] }).plan.status, "lethal");
  assert.equal(plan({ hand: [refine(), blade(20, { base: 20, value: 20, vs: [30] })], enemies: [foe(42, 5, v)] }).plan.status, "lethal");
});

test("Strength gained this turn against an already Vulnerable enemy counts ×1.5", () => {
  const inflame = card("INFLAME", "Inflame", "Power", 1, { StrengthPower: { base: 2, value: 2 } });
  const hit = card("STRIKE_REGENT", "Strike", "Attack", 1, { Damage: { base: 6, value: 6, vs: [9] } });
  const status = (hp) => plan({ hand: [inflame, hit], energy: 2, enemies: [foe(hp, 5, { powers: [power("VULNERABLE", 2)] })] }).plan.status;
  assert.equal(status(12), "lethal");
  assert.notEqual(status(13), "lethal");
});

test("Sword Sage: the returned blade hits twice", () => {
  assert.equal(plan({ hand: [summon()], draw: [outBlade(20)], powers: [power("SWORD_SAGE", 1)], enemies: [foe(56, 5)] }).plan.status, "lethal");
});

test("Sword Sage with mod 0.3.17: replays of a pile blade already include it — still two hits, not three", () => {
  const status = (hp) => plan({ hand: [summon()], draw: [{ ...outBlade(20), replays: 1 }], powers: [power("SWORD_SAGE", 1)], enemies: [foe(hp, 5)] }).plan.status;
  assert.equal(status(56), "lethal");
  assert.notEqual(status(57), "lethal");
});

test("I Am Invincible on top is only a chance: HP in the text stays whole", () => {
  const iam = card("I_AM_INVINCIBLE", "I Am Invincible", "Skill", 1, { Block: { base: 12, value: 12 } });
  const a = plan({ hand: [strike()], draw: [iam, defend(), defend(), defend(), strike()], enemies: [foe(80, 20)] });
  assert.equal(a.plan.hpLoss, Math.round(a.plan.hpLoss));
});

test("Beat into Shape forges 5 + 5 per earlier hit on the target this turn: strike, beat, blade", () => {
  const beat = card("BEAT_INTO_SHAPE", "Beat into Shape", "Attack", 1, { Damage: vs(5), CalculationBase: { base: 5 }, CalculationExtra: { base: 5 }, CalculatedForge: { base: 5, value: 5 } });
  const alone = (hp) => plan({ hand: [beat, blade(10)], enemies: [foe(hp, 5)] }).plan.status;
  assert.equal(alone(20), "lethal");
  assert.notEqual(alone(21), "lethal", "its own hit does not count");
  const a = plan({ hand: [beat, blade(10), strike()], energy: 4, enemies: [foe(31, 5)] });
  assert.deepEqual([a.names, a.plan.status], [["Strike", "Beat into Shape", "Sovereign Blade"], "lethal"]);
});

test("Retain: a needed block goes before the blade, the blade waits in hand", () => {
  const a = plan({ hp: 20, energy: 2, hand: [blade(23), defend(8), defend(8)], enemies: [foe(200, 26)] });
  assert.deepEqual(a.names, ["Defend", "Defend"]);
});

test("Retain: a capped hit now (Slippery) — the big blade waits for a better turn", () => {
  const a = plan({ energy: 2, hand: [blade(40), strike(), strike()], enemies: [foe(200, 5, { powers: [power("SLIPPERY", 2)] })] });
  assert.deepEqual(a.names, ["Strike", "Strike"]);
});

test("Retain: nothing better to do with the energy — hit now, not hoard", () => {
  const a = plan({ energy: 2, hand: [blade(23), strike()], enemies: [foe(200, 5)] });
  assert.deepEqual(a.names, ["Sovereign Blade"]);
});
