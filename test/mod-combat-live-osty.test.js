require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { potionCombatNotes } = require("../src/advisor/potion-advice");

// Живые случаи 2026-12-21: Osty и порядок «сначала карты с новой информацией».
// Osty по коду игры (CreatureCmd.Damage + DieForYouPower): удар атакой гасит блок игрока, остаток каждого удара
// идёт в Osty, излишек сверх HP Osty возвращается игроку (OverkillDamage), дальше бьют игрока. Своего блока у
// Osty нет. Проверка реальным боем: 28 урона, блок 12, Osty 1 → игрок −15 (43 → 28).

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function advise(snap) {
  const analysis = buildModAnalysis(interpretSnapshot(snap, { now: TS + 1500 }), {});
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const card = (id, name, type, cost, vars, extra = {}) => ({
  id: `CARD.${id}`, name, type, cost, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const vs = (n) => ({ base: n, value: n, vs: [n, n, n, n] });
const blk = (n) => ({ Block: { base: n, value: n } });
const strike = (n = 6) => card("STRIKE_NECROBINDER", "Strike", "Attack", 1, { Damage: vs(n) });
const defend = (n = 5) => card("DEFEND_NECROBINDER", "Defend", "Skill", 1, blk(n), { upgraded: n > 5 });
const wound = () => card("WOUND", "Wound", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable"] });
const bodyguard = (n = 5) => card("BODYGUARD", "Bodyguard", "Skill", 1, { Summon: { base: n, value: n } });
const unleash = (ostyHp, extra = {}) => card("UNLEASH", "Unleash", "Attack", 1, { CalculatedDamage: { ...vs(6 + ostyHp), osty: true } }, extra);
const power = (id, amount) => ({ id: `POWER.${id}_POWER`, name: id, amount, displayAmount: amount });
const osty = (hp, maxHp = hp) => ({ alive: hp > 0, hp, maxHp, block: 0, powers: [] });
const hits = (n, k = 1) => ({ type: "Attack", damage: n, hits: k, total: n * k });
const foe = (hp, intents, extra = {}) => ({ index: 0, id: "MONSTER.TEST_BRUTE", name: "Brute", hp, maxHp: Math.max(hp, 100), block: 0, hittable: true, powers: [], intents, ...extra });

function scenario({ hand, energy = 3, hp = 50, maxHp = 71, block = 0, turn = 4, stars = null, osty: pet = null, enemies, powers = [], drawPileCards = [], discardPileCards = [], potions = [] }) {
  const s = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  s.ts = TS;
  s.run.hp = hp;
  Object.assign(s.combat, { turn, energy, maxEnergy: 3, stars, turnState: "player", hand, handLimit: 10, potions, osty: pet,
    player: { hp, maxHp, block, powers }, enemies, drawPile: drawPileCards.length, drawPileCards, discardPile: discardPileCards.length, discardPileCards });
  return s;
}
const names = (a) => a.plan.steps.map((s) => s.card.replace(/\+$/, ""));

// ---- Osty принимает урон ----

test("osty: the rest of a hit beyond Osty's HP comes back to the player — 28 into Osty 1 costs 27", () => {
  const a = advise(scenario({ hp: 43, energy: 0, hand: [wound()], osty: osty(1), enemies: [foe(109, [hits(28)])] }));
  assert.equal(a.plan.hpLoss, 27, a.detail);
});

test("live 1 (Vantom turn 7): 28 incoming, Osty 1 — Toric Toughness and Defend, HP 43 → 28 as in the real fight", () => {
  const toric = card("TORIC_TOUGHNESS", "Toric Toughness", "Skill", 2, { ...blk(7), Turns: { base: 2, value: 2 } }, { upgraded: true });
  const transfigure = card("TRANSFIGURE", "Transfigure", "Skill", 1, { Energy: { base: 1 } }, { upgraded: true });
  const a = advise(scenario({ hp: 43, turn: 7, hand: [toric, transfigure, defend(), wound(), wound()], osty: osty(1),
    enemies: [foe(109, [hits(28)], { maxHp: 173, powers: [power("STRENGTH", 2)] })] }));
  assert.deepEqual(names(a).sort(), ["Defend", "Toric Toughness"]);
  assert.equal(a.plan.hpAfter, 28);
  assert.equal(a.plan.osty.dies, true);
});

test("live 2 (Vantom turn 2): 6×2 into Osty 3 — two Defends, no HP lost and Osty lives", () => {
  const rampage = card("RAMPAGE", "Rampage", "Attack", 1, { Damage: vs(10), Increase: { base: 10 } }, { upgraded: true });
  const a = advise(scenario({ hp: 52, turn: 2, hand: [strike(), defend(), strike(), rampage, defend()], osty: osty(3, 10),
    enemies: [foe(170, [hits(6, 2)], { maxHp: 173, powers: [power("SLIPPERY", 5)] })] }));
  assert.equal(names(a).filter((n) => n === "Defend").length, 2, names(a).join(", "));
  assert.equal(a.plan.hpLoss, 0);
  assert.equal(a.plan.osty.dies, false);
});

test("multi-hit: the hit that kills Osty spills over, the next one goes to the player", () => {
  const a = advise(scenario({ hp: 52, energy: 0, hand: [wound()], osty: osty(3), enemies: [foe(170, [hits(6, 2)])] }));
  assert.equal(a.plan.hpLoss, 9, a.detail);
});

test("live 3: 11 incoming, Osty 3, one energy — Defend+ saves Osty's fight and the player's HP, never 'play nothing'", () => {
  const up = () => defend(8);
  const a = advise(scenario({ hp: 48, energy: 1, hand: [up(), up(), defend()], osty: osty(3, 14), enemies: [foe(7, [hits(11)], { maxHp: 56, powers: [power("STRENGTH", 7)] })] }));
  assert.deepEqual(names(a), ["Defend"]);
  assert.equal(a.plan.blockGained, 8);
  assert.equal(a.plan.hpLoss, 0);
  assert.deepEqual([a.plan.osty.taken, a.plan.osty.dies], [3, true]);
  assert.match(a.detail, /Osty примет 3 урона и погибнет/);
});

test("osty's HP has a price: Defend is played when only Osty would be hurt", () => {
  const a = advise(scenario({ energy: 1, hand: [defend()], osty: osty(20), enemies: [foe(90, [hits(8)])] }));
  assert.deepEqual(names(a), ["Defend"]);
  assert.equal(a.plan.osty.taken, 3);
});

test("live 4 (Vantom turn 9): block 13 covers 8 — Sic 'Em with a replay hits twice and summons, not just Bodyguard", () => {
  const sic = card("SIC_EM", "Sic 'Em", "Attack", 2, { OstyDamage: vs(9), SicEmPower: { base: 4, value: 4 } }, { upgraded: true, replays: 1 });
  const a = advise(scenario({ hp: 28, turn: 9, energy: 2, block: 13, hand: [defend(), sic, bodyguard(7)], osty: osty(2), enemies: [foe(97, [hits(8)], { maxHp: 173 })] }));
  assert.ok(names(a)[0].startsWith("Sic"), names(a).join(", "));
  assert.equal(a.plan.osty.hpAfter, 6, "2 + 4 from the second hit");
});

test("Tungsten-like order: Buffer eats the spill-over of the hit, not Osty's part", () => {
  const a = advise(scenario({ energy: 0, hand: [wound()], osty: osty(3), powers: [power("BUFFER", 1)], enemies: [foe(90, [hits(10)])] }));
  assert.equal(a.plan.hpLoss, 0);
});

test("Necro Mastery: HP Osty loses in the enemy's turn is damage to all enemies", () => {
  const run = (powers) => advise(scenario({ energy: 1, hand: [defend()], osty: osty(12), powers, enemies: [foe(60, [hits(8)])] })).plan.score;
  assert.ok(run([power("NECRO_MASTERY", 1)]) > run([]));
  const doomed = advise(scenario({ energy: 1, hand: [defend()], osty: osty(12), powers: [power("NECRO_MASTERY", 1)], enemies: [foe(8, [hits(8)])] }));
  assert.notEqual(doomed.plan.status, "lethal", "the enemy dies in its own turn, not by an empty plan");
});

// ---- Osty бьёт и получает баффы ----

test("Unleash hits for Osty's HP: Bodyguard first, then lethal", () => {
  const a = advise(scenario({ energy: 2, hand: [unleash(5), bodyguard(5)], osty: osty(5), enemies: [foe(16, [hits(20)])] }));
  assert.deepEqual(names(a), ["Bodyguard", "Unleash"]);
  assert.equal(a.plan.status, "lethal", a.detail);
});

test("Osty dead: summon first, then his attack counts; without a summon the attack is nothing", () => {
  const snap = card("SNAP", "Snap", "Attack", 1, { OstyDamage: vs(7) });
  const a = advise(scenario({ energy: 2, hand: [snap, bodyguard(5)], osty: osty(0), enemies: [foe(7, [hits(5)])] }));
  assert.deepEqual(names(a), ["Bodyguard", "Snap"]);
  assert.equal(a.plan.status, "lethal", a.detail);
});

test("the player's Strength and Vigor do not go into Osty's attacks (old mod counts Strength in Unleash)", () => {
  const old = card("UNLEASH", "Unleash", "Attack", 1, { CalculatedDamage: vs(6 + 5 + 3) });
  const a = (hp) => advise(scenario({ energy: 1, hand: [old], osty: osty(5), powers: [power("STRENGTH", 3)], enemies: [foe(hp, [hits(5)])] })).plan.status;
  assert.equal(a(11), "lethal");
  assert.notEqual(a(12), "lethal");
});

test("Rattle hits once more per Osty attack this turn", () => {
  const rattle = card("RATTLE", "Rattle", "Attack", 1, { OstyDamage: vs(7), CalculatedHits: { base: 1, value: 1 } });
  const poke = card("POKE", "Poke", "Attack", 0, { OstyDamage: vs(6) });
  const a = advise(scenario({ energy: 1, hand: [rattle, poke], osty: osty(5), enemies: [foe(20, [hits(5)])] }));
  assert.deepEqual(names(a), ["Poke", "Rattle"]);
  assert.equal(a.plan.status, "lethal", a.detail);
});

test("Sic 'Em before the other Osty attack: the attack summons", () => {
  const sic = card("SIC_EM", "Sic 'Em", "Attack", 1, { OstyDamage: vs(5), SicEmPower: { base: 3, value: 3 } });
  const snap = card("SNAP", "Snap", "Attack", 1, { OstyDamage: vs(7) });
  const a = advise(scenario({ energy: 2, hand: [snap, sic], osty: osty(5), enemies: [foe(90, [hits(5)])] }));
  assert.deepEqual(names(a), ["Sic 'Em", "Snap"]);
});

test("Spur heals Osty, not the player", () => {
  const spur = card("SPUR", "Spur", "Skill", 1, { Summon: { base: 3, value: 3 }, Heal: { base: 5, value: 5 } });
  const a = advise(scenario({ energy: 1, hp: 40, hand: [spur], osty: osty(2, 14), enemies: [foe(90, [hits(20)])] }));
  assert.equal(a.plan.hpLoss, 10, "2 + 3 + 5 = 10 of 20 absorbed");
});

// ---- Порядок: сначала карты, которые дают новую руку ----

const blade = (n = 10) => card("SOVEREIGN_BLADE", "Sovereign Blade", "Attack", 2, { Damage: vs(n) });
const wrought = (cost = 1) => card("WROUGHT_IN_WAR", "Wrought in War", "Attack", cost, { Damage: vs(7), Forge: { base: 7, value: 7 } });
const manifest = (extra = {}) => card("MANIFEST_AUTHORITY", "Manifest Authority", "Skill", 1, blk(8), { upgraded: true, ...extra });
const swift = { enchantment: "ENCHANTMENT.SWIFT", enchantmentAmount: 2, enchantmentActive: true };

test("live 5: Forge before Sovereign Blade — Wrought in War first, the blade hits for 7 more", () => {
  const a = advise(scenario({ hp: 73, maxHp: 90, turn: 2, block: 14, hand: [blade(), wrought(), defend()], enemies: [foe(300, [hits(8)])] }));
  assert.ok(names(a).indexOf("Wrought in War") < names(a).indexOf("Sovereign Blade"), names(a).join(", "));
  assert.match(a.recommendation, /24/);
});

test("live 6: Pale Blue Dot with Swift 2 goes first — the rest is decided on the new hand", () => {
  const dot = card("PALE_BLUE_DOT", "Pale Blue Dot", "Power", 0, { Cards: { base: 1, value: 1 }, CardPlay: { base: 5, value: 5 } }, swift);
  const gather = card("GATHER_LIGHT", "Gather Light", "Skill", 0, { ...blk(8), Stars: { base: 1, value: 1 } });
  const burn = card("BURN", "Burn", "Status", -1, { Damage: vs(2) }, { canPlay: false, keywords: ["Unplayable"] });
  const a = advise(scenario({ hp: 47, maxHp: 90, turn: 7, energy: 4, stars: 6, hand: [dot, manifest(), burn, gather, wrought(0)],
    discardPileCards: [...Array(12).fill(0).map(() => defend()), ...Array(12).fill(0).map(() => strike())],
    enemies: [foe(80, [hits(45)], { block: 15, maxHp: 300, powers: [power("STRENGTH", 10)] })] }));
  assert.equal(names(a)[0], "Pale Blue Dot", names(a).join(", "));
  assert.equal(a.plan.provisional, true);
  assert.ok(a.plan.steps.slice(1).every((s) => s.provisional));
});

const scrolls = () => [foe(33, [hits(14)], { index: 0, name: "A" }), foe(35, [hits(5, 2)], { index: 1, name: "B" }), foe(30, [{ type: "Buff" }], { index: 2, name: "C" })];
test("live 7: Manifest Authority (Swift 2, creates a card) goes first, not after the attacks", () => {
  const a = advise(scenario({ hp: 39, maxHp: 90, turn: 1, energy: 4, stars: 3, block: 15, hand: [defend(8), manifest(swift), strike(9), defend(8), blade()],
    drawPileCards: [...Array(10).fill(0).map(() => defend()), ...Array(11).fill(0).map(() => strike())], enemies: scrolls() }));
  assert.equal(names(a)[0], "Manifest Authority", names(a).join(", "));
  assert.match(a.recommendation, /^Сначала Manifest Authority/);
  assert.match(a.detail, /предварительный/);
});

test("info first, exception: a used Swift draws nothing", () => {
  const a = advise(scenario({ hand: [manifest({ ...swift, enchantmentActive: false })], energy: 1, enemies: [foe(80, [hits(20)])], drawPileCards: [strike(), strike()] }));
  assert.equal(a.plan.steps[0].draw || 0, 0);
});

test("info first, exception: a full hand — attacks make room before the draw", () => {
  const draw = card("TEST_DRAW", "Pommel", "Skill", 1, { Cards: { base: 3, value: 3 } });
  draw.id = "CARD.BATTLE_TRANCE";
  const junk = Array(6).fill(0).map(wound);
  const a = advise(scenario({ energy: 3, hand: [strike(), strike(), draw, wound(), ...junk], enemies: [foe(80, [hits(5)])], drawPileCards: Array(12).fill(0).map(() => strike()) }));
  const at = names(a).findIndex((n) => /Battle Trance/.test(n));
  assert.ok(at < 0 || at === 2, names(a).join(", "));
});

test("info first, exception: Void in the pile drains energy when drawn — spend the energy first", () => {
  const draw = card("BATTLE_TRANCE", "Battle Trance", "Skill", 0, { Cards: { base: 3, value: 3 } });
  const voidCard = card("VOID", "Void", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable", "Ethereal"] });
  const run = (pile) => names(advise(scenario({ energy: 1, hand: [strike(), draw], enemies: [foe(80, [hits(5)])], drawPileCards: pile })));
  assert.match(run([strike(), strike(), strike(), strike()])[0], /Battle Trance/);
  assert.equal(run([voidCard, strike(), strike(), strike()])[0], "Strike");
});

test("info first, exception: the order never breaks a lethal", () => {
  const a = advise(scenario({ energy: 3, hand: [wrought(), blade(), manifest(swift)], enemies: [foe(24, [hits(20)])], drawPileCards: [strike()] }));
  assert.equal(a.plan.status, "lethal", names(a).join(", "));
});

test("info first: a card that only creates a card (no draw) opens the plan too", () => {
  const a = advise(scenario({ hp: 39, turn: 1, energy: 3, hand: [strike(9), manifest()], enemies: [foe(80, [hits(15)])], drawPileCards: [strike()] }));
  assert.deepEqual(names(a), ["Manifest Authority", "Strike"]);
  assert.equal(a.plan.steps[1].provisional, true);
  assert.match(a.detail, /После Manifest Authority\+ — по новой руке/);
});

test("old mod: Swift of a Power is known to be fresh, of a Skill is not — no invented draw", () => {
  const old = { enchantment: "ENCHANTMENT.SWIFT" };
  const draw = (c) => advise(scenario({ energy: 1, hand: [c], enemies: [foe(80, [hits(20)])], drawPileCards: [strike(), strike()] })).plan.steps[0]?.draw || 0;
  assert.equal(draw(manifest(old)), 0);
  assert.equal(draw(card("PALE_BLUE_DOT", "Pale Blue Dot", "Power", 0, { Cards: { base: 1, value: 1 } }, old)), 2);
});

// ---- Зелья ----

test("Fairy in a Bottle is not a reason to die: block and live with 16 HP and the Fairy", () => {
  const a = advise(scenario({ hp: 47, maxHp: 90, energy: 2, hand: [defend(8), defend(8), strike()], potions: [{ id: "POTION.FAIRY_IN_A_BOTTLE", name: "Fairy in a Bottle", vars: {}, target: "Self" }],
    enemies: [foe(200, [hits(47)])] }));
  assert.deepEqual(names(a), ["Defend", "Defend"]);
  assert.equal(a.plan.hpAfter, 16);
});

test("live 6, potion: Vulnerable does not answer the incoming hit — the note says what it does; Weak does", () => {
  const combat = (id) => ({ potions: [{ id, name: "P", vars: {} }], player: { hp: 47, maxHp: 90, block: 0 }, enemies: [foe(80, [hits(45)])], turn: 7 });
  const [vuln] = potionCombatNotes(combat("POTION.VULNERABLE_POTION"), { room: "Boss" });
  assert.doesNotMatch(vuln.note, /входящий|ослабь/);
  assert.match(vuln.note, /урон/);
  assert.equal(vuln.useNow, false);
  const [weak] = potionCombatNotes(combat("POTION.WEAK_POTION"), { room: "Boss" });
  assert.match(weak.note, /входящий 45/);
  assert.equal(weak.useNow, true);
});
