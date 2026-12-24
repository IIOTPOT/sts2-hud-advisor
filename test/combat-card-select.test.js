require("./helpers/ru");
// Выбор карт внутри боя (мод 0.3.14, screenType "combat_card_select"): взять из добора/сброса, выбрать из
// предложенных, положить наверх колоды, сжечь/сбросить карту руки. Варианты прогоняются боевой моделью:
// летал → выживание → лучший ход; проклятия не берём; при сбросе/сжигании — обратная логика.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { sourceRule } = require("../src/advisor/advice/combat-select");
const { simulationCount } = require("../src/advisor/advice/mod-combat");

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;

function analyze(snap) {
  snap.ts = TS;
  return buildModAnalysis(interpretSnapshot(snap, { now: TS + 500 }), {});
}

function advise(snap) {
  const analysis = analyze(snap);
  assert.ok(analysis, "combat select advice");
  assert.equal(analysis.screenType, "combat_card_select");
  const { advice } = analysis;
  assert.ok(advice.recommendation.length <= 70, `headline ≤70: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= 230, `detail short: ${advice.detail}`);
  return advice;
}

const card = (id, name, type, cost, vars, extra = {}) => ({
  id, name, upgraded: false, upgrades: 0, type, rarity: "Common", enchantment: null,
  cost, costsX: false, starCost: null, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
});
const dmg = (n) => ({ Damage: { base: n, value: n, vs: [n] } });
const strike = () => card("CARD.STRIKE_SILENT", "loc:Strike", "Attack", 1, dmg(6));
const defend = () => card("CARD.DEFEND_SILENT", "loc:Defend", "Skill", 1, { Block: { base: 5, value: 5 } });
const hunt = () => card("CARD.THE_HUNT", "loc:The Hunt", "Attack", 1, dmg(15), { keywords: ["Exhaust"] });
const inflame = () => card("CARD.INFLAME", "loc:Inflame", "Power", 1, { StrengthPower: { base: 2, value: 2 } });
const wound = () => card("CARD.WOUND", "loc:Wound", "Status", -1, {}, { canPlay: false, keywords: ["Unplayable"] });
const bane = () => card("CARD.ASCENDERS_BANE", "loc:Ascender's Bane", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable", "Ethereal"] });
const tactician = () => card("CARD.TACTICIAN", "loc:Tactician", "Skill", 3, { Energy: { base: 1, value: 1 } }, { keywords: ["Sly"] });
const foe = (hp, attack = 10) => ({ index: 0, combatId: 1, id: "MONSTER.TEST_BRUTE", name: "Громила", hp, maxHp: hp, block: 0, hittable: true,
  powers: [], intents: attack ? [{ type: "Attack", damage: attack, hits: 1, total: attack }] : [] });

function scenario({ hand = [], energy = 3, hp = 50, enemies = [foe(40)], drawPileCards = [], discardPileCards = [], select }) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-block.json"), "utf8"));
  snap.schema = "sts-hud-bridge/0.3.14";
  snap.screen = "NCombatPileCardSelectScreen";
  snap.screenType = "combat_card_select";
  snap.run.hp = hp;
  snap.run.character = "SILENT";
  Object.assign(snap.combat, {
    energy, maxEnergy: 3, turnState: "busy", hand, handLimit: 10, potions: [], orbs: [], orbSlots: 0,
    player: { hp, maxHp: 70, block: 0, powers: [] },
    drawPile: drawPileCards.length, drawPileCards, discardPile: discardPileCards.length, discardPileCards, exhaustPileCards: [],
    enemies
  });
  snap.combatSelect = { minSelect: 1, maxSelect: 1, resolving: [], ...select };
  return snap;
}

const picks = (advice) => advice.combatSelect.picks.map((p) => p.name);

test("combat-select/screenshot (Foregone Conclusion, pick 2 of the draw pile before the hand draw): two useful cards, never the curse", () => {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "combat-card-select-foregone.json"), "utf8"));
  // Объём перебора — в расчётах хода, а не в секундах: секунды зависят от машины (медленный раннер CI).
  const before = simulationCount();
  const advice = advise(snap);
  const runs = simulationCount() - before;
  assert.match(advice.recommendation, /^Возьми: .+ \+ .+/);
  assert.equal(advice.combatSelect.picks.length, 2);
  assert.ok(!picks(advice).includes("Ascender's Bane"), picks(advice).join(", "));
  assert.equal(advice.combatSelect.dest, "hand");
  assert.equal(advice.combatSelect.source, "FOREGONE_CONCLUSION_POWER");
  assert.match(advice.detail, /по раздаче/);
  // Английские имена (перевод в скобках добавляет HUD по localNames).
  assert.doesNotMatch(advice.recommendation, /[А-Яа-я]{3,}\)/);
  assert.ok(runs > 0 && runs <= 32000, `${runs} simulations`);
});

test("combat-select/identical cards are counted once: five Strikes are 6 cases, not 32 subsets", () => {
  const before = simulationCount();
  const advice = advise(scenario({
    energy: 5, hand: Array.from({ length: 5 }, strike), enemies: [foe(200)], drawPileCards: [hunt()],
    select: { kind: "pile", pile: "Draw", purpose: "TUTOR.selectionScreenPrompt", cards: [hunt()] }
  }));
  const runs = simulationCount() - before;
  assert.deepEqual(picks(advice), ["The Hunt"]);
  // Без карты — 6 случаев, с The Hunt — 12 (минус невозможный по энергии); полный перебор — 32 + 63.
  assert.ok(runs <= 24, `${runs} simulations`);
});

test("combat-select/«draw first» turns are compared by the expected result after the draw, not by the opening alone", () => {
  // Смертельный удар, спасает только добор: блок в колоде. Второй добор (Soul) лучше, чем ещё одна атака.
  const soul = () => card("CARD.SOUL", "loc:Soul", "Skill", 0, { Cards: { base: 2, value: 2 } }, { keywords: ["Exhaust"] });
  const wall = () => card("CARD.DEFEND_SILENT", "loc:Defend", "Skill", 1, { Block: { base: 12, value: 12 } });
  const pile = [strike(), soul(), wall(), wall(), strike(), strike()];
  const take = (cards) => advise(scenario({
    energy: 2, hp: 12, hand: [strike()], enemies: [foe(120, 20)], drawPileCards: pile,
    select: { kind: "pile", pile: "Draw", purpose: "TUTOR.selectionScreenPrompt", cards }
  }));
  const a = take([strike(), soul()]);
  // По оценке до добора Soul — «ничего не сделали» (хуже Strike, с которой игрок погибает); верно — Soul.
  assert.deepEqual(picks(a), ["Soul"]);
  assert.equal(a.plan.status, "draw_chance");
  assert.ok(Number.isFinite(a.plan.draw.expScore));
  // Потеря — после ожидаемого добора, а не 0 «до удара врага».
  assert.equal(a.combatSelect.hpLoss, Math.round(a.plan.draw.expLoss));
  assert.ok(a.combatSelect.hpLoss > 0);
  assert.equal(a.combatSelect.ranked[0].score, Math.round(a.plan.draw.expScore * 10) / 10);
});

test("combat-select/take two: a card that is weak alone but best next to the top one is found (Neow's Fury)", () => {
  // Энергии на одну атаку. Сила за 0 в одиночку слабее всех атак, но с ударом по пять раз она лучшая пара.
  const small = (n) => card(`CARD.TEST_SMALL_${n}`, `loc:Small ${n}`, "Attack", 1, dmg(n));
  const flurry = () => card("CARD.TEST_FLURRY", "loc:Flurry", "Attack", 1, { ...dmg(5), Repeat: { base: 5, value: 5 } });
  const flex = () => card("CARD.TEST_FLEX", "loc:Flex", "Skill", 0, { StrengthPower: { base: 2, value: 2 } });
  const cards = [small(19), small(20), small(21), small(22), small(23), small(24), flurry(), flex()];
  const a = advise(scenario({
    energy: 1, hand: [], enemies: [foe(200, 0)], discardPileCards: cards,
    select: { kind: "pile", pile: "Discard", purpose: "NEOWS_FURY.selectionScreenPrompt", minSelect: 0, maxSelect: 2, cards }
  }));
  const ranked = a.combatSelect.ranked.map((r) => r.name);
  assert.ok(!ranked.slice(0, 5).some((n) => /Flex/.test(n)), ranked.join());
  assert.deepEqual(picks(a).map((n) => n.replace("Test ", "")).sort(), ["Flex", "Flurry"]);
});

test("combat-select/lethal only with one card of the draw pile (Tutor): take The Hunt, reason «летал»", () => {
  const advice = advise(scenario({
    energy: 2, hand: [strike()], enemies: [foe(21)],
    drawPileCards: [defend(), hunt(), strike()],
    select: { kind: "pile", pile: "Draw", purpose: "TUTOR.selectionScreenPrompt", cards: [defend(), hunt(), strike()] }
  }));
  assert.deepEqual(picks(advice), ["The Hunt"]);
  assert.equal(advice.combatSelect.lethal, true);
  assert.match(advice.detail, /^Летал/);
});

test("combat-select/pick 1 of the discard pile (Hologram) when a big hit comes: the block card", () => {
  const advice = advise(scenario({
    energy: 1, hp: 12, hand: [], enemies: [foe(60, 16)],
    discardPileCards: [strike(), defend(), inflame()],
    select: { kind: "pile", pile: "Discard", purpose: "HOLOGRAM.selectionScreenPrompt", cards: [strike(), defend(), inflame()] }
  }));
  assert.deepEqual(picks(advice), ["Defend"]);
});

test("combat-select/exhaust a hand card (True Grit / Burning Pact prompt TO_EXHAUST): the Wound goes", () => {
  const hand = [strike(), defend(), wound()];
  const advice = advise(scenario({
    hand, select: { kind: "hand", pile: "Hand", promptTable: "card_selection", purpose: "TO_EXHAUST", cards: hand }
  }));
  assert.match(advice.recommendation, /^Сожги: Wound/);
  assert.deepEqual(picks(advice), ["Wound"]);
});

test("combat-select/discard from hand (Acrobatics prompt TO_DISCARD): a Sly card is discarded — it plays for free", () => {
  const hand = [strike(), defend(), tactician()];
  const advice = advise(scenario({
    hand, energy: 1, select: { kind: "hand", pile: "Hand", promptTable: "card_selection", purpose: "TO_DISCARD", cards: hand }
  }));
  assert.deepEqual(picks(advice), ["Tactician"]);
  assert.match(advice.detail, /даром/);
});

test("combat-select/exhaust from the draw pile (Cleanse, TO_EXHAUST): the curse first", () => {
  const offered = [strike(), bane(), inflame()];
  const advice = advise(scenario({
    drawPileCards: offered,
    select: { kind: "pile", pile: "Draw", promptTable: "card_selection", purpose: "TO_EXHAUST", cards: offered }
  }));
  assert.deepEqual(picks(advice), ["Ascender's Bane"]);
});

test("combat-select/put on top of the draw pile (Headbutt from discard): not the Wound, the card for next turn", () => {
  const offered = [wound(), defend(), inflame()];
  const advice = advise(scenario({
    discardPileCards: offered,
    select: { kind: "pile", pile: "Discard", purpose: "HEADBUTT.selectionScreenPrompt", cards: offered }
  }));
  assert.match(advice.recommendation, /^Наверх колоды: /);
  assert.ok(!picks(advice).includes("Wound"));
});

test("combat-select/full hand (10 cards) and the choice can be skipped (Neow's Fury 0..2): don't take", () => {
  const hand = Array.from({ length: 10 }, () => defend());
  const advice = advise(scenario({
    hand, discardPileCards: [strike(), hunt()],
    select: { kind: "pile", pile: "Discard", purpose: "NEOWS_FURY.selectionScreenPrompt", minSelect: 0, maxSelect: 2, cards: [strike(), hunt()] }
  }));
  assert.match(advice.recommendation, /рука полна/i);
  assert.deepEqual(picks(advice), []);
});

test("combat-select/choose one of offered cards (Discovery): the card is free this turn — lethal with it", () => {
  const offered = [defend(), strike(), hunt()];
  const advice = advise(scenario({
    energy: 0, hand: [], enemies: [foe(15)],
    select: { kind: "choose", minSelect: 0, maxSelect: 1, canSkip: true, resolving: ["CARD.DISCOVERY"], cards: offered }
  }));
  assert.deepEqual(picks(advice), ["The Hunt"]);
  assert.equal(advice.combatSelect.lethal, true);
});

test("combat-select/Quasar's choice is not free: with no energy left a cheap block card is no better than nothing", () => {
  assert.equal(sourceRule({ kind: "choose", resolving: ["CARD.QUASAR"] }).free, false);
  assert.equal(sourceRule({ kind: "choose", resolving: ["CARD.DISCOVERY"] }).free, true);
  assert.equal(sourceRule({ kind: "choose", resolving: [] }).free, true);
  // Knowledge Demon: выбор проклятия знания — не «возьми в руку», совета нет.
  assert.equal(sourceRule({ kind: "choose", resolving: [], cards: [{ id: "CARD.SLOTH" }, { id: "CARD.MIND_ROT" }] }), null);
});

test("combat-select/unknown source or old mod: no invented advice", () => {
  const unknown = scenario({ select: { kind: "pile", pile: "Draw", purpose: "SOMETHING_NEW.selectionScreenPrompt", cards: [strike()] } });
  assert.equal(analyze(unknown), null);
  const noBlock = scenario({ select: { kind: "pile", pile: "Draw", purpose: "TUTOR.selectionScreenPrompt", cards: [] } });
  assert.equal(analyze(noBlock), null);
});

test("combat-select/every source in the table maps to a destination the advisor handles", () => {
  const { SOURCES } = require("../src/advisor/advice/combat-select");
  for (const [key, rule] of Object.entries(SOURCES)) {
    assert.ok(["hand", "top", "exhaust", "transform", "discard", "upgrade", "copy", "free", "repeat", "sly", "nightmare", "ethereal", "retain", "transfigure"].includes(rule.dest), key);
  }
});

// Скрипт врага (enemy-script.js): «наверх колоды» считается против СЛЕДУЮЩЕГО хода врага по его автомату.
const bigDefend = () => card("CARD.TEST_BIG_DEFEND", "Стена", "Skill", 1, { Block: { base: 14, value: 14 } });
const scripted = (id, move, followId, log, intents, hp = 60) => ({
  index: 0, combatId: 1, id, name: id, hp, maxHp: hp, block: 0, hittable: true, powers: [], move, intents,
  script: { state: move, followId, mustPerformOnce: false, performedFirst: true, log, slot: null, fields: {} }
});

test("combat-select/top of deck (Headbutt) against the enemy's NEXT move: Byrdonis swoops 17 next — the block card", () => {
  const offered = [strike(), bigDefend()];
  const enemy = scripted("MONSTER.BYRDONIS", "PECK_MOVE", "SWOOP_MOVE", ["SWOOP_MOVE", "PECK_MOVE"], [{ type: "Attack", damage: 1, hits: 1, total: 1 }]);
  const advice = advise(scenario({
    enemies: [enemy], discardPileCards: offered,
    select: { kind: "pile", pile: "Discard", purpose: "HEADBUTT.selectionScreenPrompt", cards: offered }
  }));
  assert.deepEqual(picks(advice), ["Test Big Defend"]);
});

test("combat-select/top of deck (Headbutt): the enemy only buffs next turn — the attack", () => {
  const offered = [strike(), bigDefend()];
  const enemy = scripted("MONSTER.BOWLBUG_NECTAR", "THRASH_MOVE", "BUFF_MOVE", ["THRASH_MOVE"], [{ type: "Attack", damage: 15, hits: 1, total: 15 }]);
  const advice = advise(scenario({
    enemies: [enemy], discardPileCards: offered,
    select: { kind: "pile", pile: "Discard", purpose: "HEADBUTT.selectionScreenPrompt", cards: offered }
  }));
  assert.deepEqual(picks(advice), ["Strike"]);
});

// ---- Шесть выборов из руки, у которых раньше не было совета ----------------------------------------
const handSelect = (purpose, cards, extra = {}) => ({ kind: "hand", pile: "Hand", purpose, cards, ...extra });
const blockSkill = (n, id = "CARD.TEST_BLOCK") => card(id, `Блок ${n}`, "Skill", 1, { Block: { base: n, value: n } });

test("combat-select/Decisions Decisions: the Skill played 3 times free — the biggest block when the foe hits hard", () => {
  const hand = [defend(), blockSkill(9, "CARD.TEST_BIG_BLOCK"), strike()];
  const advice = advise(scenario({ hand, energy: 0, enemies: [foe(80, 30)],
    select: handSelect("DECISIONS_DECISIONS.selectionScreenPrompt", [defend(), blockSkill(9, "CARD.TEST_BIG_BLOCK")]) }));
  assert.deepEqual(picks(advice), ["Test Big Block"]);
  assert.match(advice.recommendation, /×3/);
});

test("combat-select/Hand Trick: Sly on the Skill that a discard this turn will throw for free", () => {
  const acrobatics = card("CARD.PREPARED", "loc:Prepared", "Skill", 0, { Cards: { base: 1, value: 1 } });
  const hand = [acrobatics, blockSkill(12, "CARD.TEST_BIG_BLOCK"), defend()];
  const advice = advise(scenario({ hand, energy: 0, enemies: [foe(80, 20)],
    select: handSelect("HAND_TRICK.selectionScreenPrompt", [acrobatics, blockSkill(12, "CARD.TEST_BIG_BLOCK"), defend()]) }));
  assert.equal(advice.combatSelect.dest, "sly");
  assert.deepEqual(picks(advice), ["Test Big Block"]);
});

test("combat-select/Nightmare: three copies next turn — the strongest card, never a Status", () => {
  const hand = [strike(), hunt(), wound()];
  const advice = advise(scenario({ hand, enemies: [foe(80, 5)], select: handSelect("NIGHTMARE.selectionScreenPrompt", hand) }));
  assert.deepEqual(picks(advice), ["The Hunt"]);
  assert.match(advice.recommendation, /3 копии/);
});

test("combat-select/Sculpting Strike: Ethereal on the curse — it burns at the end of turn", () => {
  const hand = [strike(), defend(), card("CARD.DOUBT", "loc:Doubt", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable"] })];
  const advice = advise(scenario({ hand, select: handSelect("SCULPTING_STRIKE.selectionScreenPrompt", hand) }));
  assert.deepEqual(picks(advice), ["Doubt"]);
  assert.match(advice.detail, /сгорит/);
});

test("combat-select/Sculpting Strike without junk: Ethereal on a card this turn plays anyway", () => {
  const hand = [strike(), inflame()];
  const advice = advise(scenario({ hand, energy: 1, enemies: [foe(6, 10)], select: handSelect("SCULPTING_STRIKE.selectionScreenPrompt", hand) }));
  assert.deepEqual(picks(advice), ["Strike"]);
});

test("combat-select/Snap: Retain the card this turn cannot play, the best next turn", () => {
  const hand = [strike(), hunt(), defend()];
  const advice = advise(scenario({ hand, energy: 1, enemies: [foe(80, 0)], select: handSelect("SNAP.selectionScreenPrompt", hand) }));
  assert.equal(advice.combatSelect.dest, "retain");
  // Ход и так играет The Hunt (15 урона за 1 энергию) — оставить надо Удар.
  assert.deepEqual(picks(advice), ["Strike"]);
});

test("combat-select/Transfigure: the card worth playing twice (+1 cost) — The Hunt, not Defend", () => {
  const hand = [hunt(), defend()];
  const advice = advise(scenario({ hand, energy: 2, enemies: [foe(80, 5)], select: handSelect("TRANSFIGURE.selectionScreenPrompt", hand) }));
  assert.deepEqual(picks(advice), ["The Hunt"]);
  assert.match(advice.recommendation, /дважды/);
});
