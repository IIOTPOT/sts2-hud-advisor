require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildModAnalysis, interpretSnapshot } = require("../src/advisor/mod-bridge");
const { adviseShop, removalTarget } = require("../src/advisor/advice/shop");
const { optionKeyText } = require("../src/advisor/advice/event");
const { findEventById } = require("../src/advisor/event-db");

// Совет магазина и события по снимку мода (фикстуры test/fixtures/mod-bridge/*.json).
// Проверяем свойства совета, а не точные баллы: снимок Codex может обновиться.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;
// Длина, которая помещается в HUD: заголовок — 2 строки, деталь — 2 строки.
const HUD_TITLE_MAX = 70;
const HUD_DETAIL_MAX = 130;

function analysis(name) {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
  const mod = interpretSnapshot(snap, { now: NOW });
  assert.equal(mod.status, "ok", `${name} is a fresh valid snapshot`);
  return buildModAnalysis(mod, {});
}

function assertFitsHud(advice) {
  assert.ok(advice.recommendation.length <= HUD_TITLE_MAX, `title fits HUD: ${advice.recommendation}`);
  assert.ok(advice.detail.length <= HUD_DETAIL_MAX, `detail fits HUD: ${advice.detail}`);
}

test("shop: buys within gold, strongest net value first, ranked marks the basket", () => {
  const { advice } = analysis("shop.json");
  assert.ok(advice.purchases.length >= 1 && advice.purchases.length <= 3);
  assert.equal(advice.goldLeft, 131 - advice.spent);
  assert.ok(advice.goldLeft >= 0);
  const buys = advice.ranked.filter((r) => r.buy);
  assert.deepEqual(buys.map((r) => r.name), advice.purchases.map((p) => p.name));
  for (let i = 1; i < buys.length; i += 1) assert.ok(buys[i - 1].net >= buys[i].net);
  assert.match(advice.detail, /Останется \d+g/);
  assertFitsHud(advice);
});

test("shop: nothing affordable worth it → «не покупай» with the reason", () => {
  const { advice } = analysis("shop-broke.json");
  assert.equal(advice.recommendation, "Ничего не покупай, копи золото");
  assert.equal(advice.pick, null);
  assert.deepEqual(advice.purchases, []);
  assert.match(advice.detail, /не хватает золота|не стоит золота/);
  assertFitsHud(advice);
});

test("shop: a curse in the deck makes card removal the top buy", () => {
  const { advice } = analysis("shop-curse.json");
  assert.equal(advice.purchases[0].kind, "removal");
  assert.equal(advice.purchases[0].name, "удаление Regret");
  assert.match(advice.detail, /проклятие/);
  assert.equal(advice.pick, null, "removal is not a card pick for Ctrl+Option+S");
  assertFitsHud(advice);
});

test("shop: weak items are not bought just because gold is there", () => {
  const state = {
    character: "Ironclad", act: 1, floor: 5, hp: 70, maxHp: 80, gold: 999,
    deck: ["Strike+", "Defend+", "Bash+"],
    deckCards: [{ id: "CARD.STRIKE_IRONCLAD", name: "Strike", type: "Attack", upgraded: true }],
    potions: ["Fire Potion", "Block Potion", "Swift Potion"], potionSlots: 3
  };
  const offer = {
    cards: [],
    relics: [],
    potions: [{ id: "POTION.FIRE_POTION", name: "Fire Potion", cost: 50, affordable: true }],
    cardRemoval: { available: true, cost: 75 }
  };
  const advice = adviseShop(offer, state);
  assert.equal(advice.recommendation, "Ничего не покупай, копи золото", "full potion slots + no basic cards → nothing to buy");
});

test("shop/removalTarget: curse > Strike > Defend; upgraded basics and unremovable curses skipped", () => {
  const profile = { act: 1, deckSize: 10 };
  const strike = { id: "CARD.STRIKE_IRONCLAD", name: "Strike", type: "Attack" };
  const defend = { id: "CARD.DEFEND_IRONCLAD", name: "Defend", type: "Skill" };
  const curse = { id: "CARD.REGRET", name: "Regret", type: "Curse" };
  const bane = { id: "CARD.ASCENDERS_BANE", name: "Ascenders Bane", type: "Curse" };
  assert.equal(removalTarget([defend, strike, curse], profile).card.id, "CARD.REGRET");
  assert.equal(removalTarget([defend, strike, bane], profile).card.id, "CARD.STRIKE_IRONCLAD");
  assert.equal(removalTarget([defend], profile).card.id, "CARD.DEFEND_IRONCLAD");
  assert.equal(removalTarget([{ ...strike, upgraded: true }], profile), null);
  assert.ok(removalTarget([strike], { act: 3, deckSize: 30 }).value < removalTarget([strike], profile).value);
});

test("event: record is found by exact game id, not fuzzy text", () => {
  assert.equal(findEventById("EVENT.CRYSTAL_SPHERE").title, "Crystal Sphere");
  assert.ok(findEventById("CRYSTAL_SPHERE").strategy, "curated entry joined by exact title");
  assert.equal(findEventById("EVENT.NOT_A_REAL_EVENT"), null);
  assert.equal(findEventById(""), null);
  assert.equal(optionKeyText("CRYSTAL_SPHERE.pages.INITIAL.options.PAYMENT_PLAN"), "payment plan");
});

test("event: a locked option is never advised and is listed as unavailable", () => {
  const result = analysis("event-crystal-sphere-locked.json");
  assert.equal(result.detectedEvent.title, "Crystal Sphere");
  assert.equal(result.detectedEvent.source, "curated");
  assert.doesNotMatch(result.advice.recommendation, /Uncover Future/);
  assert.match(result.advice.recommendation, /loc:Payment Plan/);
  assert.match(result.advice.detail, /Недоступно: loc:Uncover Future/);
  assertFitsHud(result.advice);
});

test("event: relic options (Neow-like) are ranked by win rate of the runs", () => {
  const result = analysis("event-neow-relics.json");
  assert.equal(result.screenType, "event");
  assert.equal(result.advice.ranked.length, 3);
  assert.ok(result.advice.recommendation.startsWith("Возьми "));
  assert.ok(["Precise Scissors", "Winged Boots", "Hefty Tablet"].includes(result.advice.ranked[0].name));
  assert.equal(result.advice.bestOption, [
    "Precise Scissors", "Winged Boots", "Hefty Tablet"
  ].indexOf(result.advice.ranked[0].name));
  // Оценка — по забегам (data/event-options.json), а не ручной приор и не нейтральные 5,0.
  assert.ok(result.advice.ranked.every((r) => Number.isFinite(r.pp) && r.runs > 1000));
  assert.equal(result.advice.ranked[2].name, "Hefty Tablet");
});

test("event: finished event or only proceed options → «продолжай»", () => {
  const snap = JSON.parse(fs.readFileSync(path.join(FIXTURES, "event.json"), "utf8"));
  snap.event.options = [{ index: 0, key: "BIG_FISH.pages.DONE.options.PROCEED", title: "Дальше", locked: false, proceed: true, relic: null }];
  const result = buildModAnalysis(interpretSnapshot(snap, { now: NOW }), {});
  assert.equal(result.advice.recommendation, "Событие завершено — продолжай");
});
