"use strict";

require("./helpers/ru");

// Экран «выбери карту из колоды» (мод 0.3.8, screenType "deck_select"). Живой случай:
// Silent, A6, акт 3, событие Grave of the Forgotten, зачарование SoulsPower (
// карта больше не сжигается), на выбор Piercing Wail, The Hunt, Backstab.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildModAnalysis, interpretSnapshot } = require("../src/advisor/mod-bridge");
const { adviseDeckSelect, drawsPerFight, purposeOf } = require("../src/advisor/advice/deck-select");

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const NOW = 1797700000000 + 1500;

function load(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function analysis(snap) {
  return buildModAnalysis(interpretSnapshot(snap, { now: NOW }), {});
}

test("live case: Grave of the Forgotten, SoulsPower → enchant Backstab (0 energy, Innate, comes back)", () => {
  const a = analysis(load("deck-select-grave-enchant.json"));
  assert.equal(a.screenType, "deck_select");
  assert.equal(a.advice.purpose, "enchant");
  assert.equal(a.advice.recommendation, "Зачаруй Backstab");
  assert.equal(a.advice.pick, "Backstab");
  assert.match(a.advice.detail, /^Backstab: за 0 энергии и с Innate без сжигания вернётся в руку ещё ~1 раз за бой — ещё 11 урона\.$/);
  assert.deepEqual(a.advice.ranked.map((r) => r.name), ["Backstab", "The Hunt", "Piercing Wail"]);
  assert.equal(a.detectedCards.length, 3);
});

test("SoulsPower: in a thin deck the non-Innate cards come back too; The Hunt counts its kill reward", () => {
  const snap = load("deck-select-grave-enchant.json");
  snap.run.deck = snap.run.deck.slice(0, 10);
  const a = analysis(snap);
  const hunt = a.advice.ranked.find((r) => r.name === "The Hunt");
  const wail = a.advice.ranked.find((r) => r.name === "Piercing Wail");
  assert.ok(hunt.score > wail.score, "The Hunt: 10 damage + another card reward per kill");
  assert.match(hunt.reasons[0], /добивание — ещё награда картой/);
});

test("draw model: Innate guarantees the first draw, then every deck cycle", () => {
  assert.equal(drawsPerFight({ keywords: ["Innate"] }, 25), 1 + 5 * 0.2);
  assert.equal(drawsPerFight({ keywords: [] }, 25), 6 * 0.2);
});

test("purpose from the game's prompt key", () => {
  assert.equal(purposeOf({ kind: "deck", purpose: "TO_REMOVE" }), "remove");
  assert.equal(purposeOf({ kind: "deck", purpose: "TO_TRANSFORM" }), "transform");
  assert.equal(purposeOf({ kind: "upgrade", purpose: "TO_UPGRADE" }), "upgrade");
  assert.equal(purposeOf({ kind: "deck", purpose: "TO_DISCARD" }), "other");
});

const STATE = { character: "SILENT", act: 2, deck: Array.from({ length: 15 }, (_, i) => `C${i}`) };

test("removal (event or shop grid): curse first, then Strike", () => {
  const offer = {
    kind: "deck",
    purpose: "TO_REMOVE",
    cards: [
      { id: "CARD.BACKSTAB", name: "Backstab", displayName: "Backstab", type: "Attack", rarity: "Uncommon" },
      { id: "CARD.STRIKE_SILENT", name: "Strike Silent", displayName: "Strike Silent", type: "Attack", rarity: "Basic" },
      { id: "CARD.DECAY", name: "Decay", displayName: "Decay", type: "Curse", rarity: "Curse" }
    ]
  };
  const a = adviseDeckSelect(offer, STATE);
  assert.equal(a.recommendation, "Удали Decay");
  const noCurse = adviseDeckSelect({ ...offer, cards: offer.cards.slice(0, 2) }, STATE);
  assert.equal(noCurse.pick, "Strike Silent");
});

test("transform: the weakest card", () => {
  const a = adviseDeckSelect({
    kind: "transform",
    purpose: "TO_TRANSFORM",
    cards: [
      { id: "CARD.DEFEND_SILENT", name: "Defend Silent", displayName: "Defend Silent", type: "Skill", rarity: "Basic" },
      { id: "CARD.BACKSTAB", name: "Backstab", displayName: "Backstab", type: "Attack", rarity: "Uncommon" }
    ]
  }, STATE);
  assert.equal(a.recommendation, "Трансформируй Defend Silent");
});

test("upgrade grid: ranked by Codex Upgrade Elo like the campfire", () => {
  const a = adviseDeckSelect({
    kind: "upgrade",
    purpose: "TO_UPGRADE",
    cards: [
      { id: "CARD.STRIKE_SILENT", name: "Strike Silent", displayName: "Strike Silent", type: "Attack", rarity: "Basic" },
      { id: "CARD.FOOTWORK", name: "Footwork", displayName: "Footwork", type: "Power", rarity: "Uncommon" }
    ]
  }, STATE);
  assert.equal(a.purpose, "upgrade");
  assert.match(a.recommendation, /^Улучши /);
  assert.notEqual(a.pick, "Strike Silent");
});

test("other enchantments by game code: Sharp needs damage, Slither favours expensive cards", () => {
  const cards = [
    { id: "CARD.A", displayName: "Cheap Hit", cost: 0, keywords: [], vars: { Damage: 4 } },
    { id: "CARD.B", displayName: "Big Hit", cost: 3, keywords: [], vars: { Damage: 20 } },
    { id: "CARD.C", displayName: "Wall", cost: 1, keywords: [], vars: { Block: 8 } }
  ];
  const sharp = adviseDeckSelect({ kind: "enchant", enchantment: "ENCHANTMENT.SHARP", enchantmentAmount: 2, cards }, STATE);
  assert.notEqual(sharp.pick, "Wall");
  assert.match(sharp.ranked.find((r) => r.name === "Wall").reasons[0], /не сработает/);
  const slither = adviseDeckSelect({ kind: "enchant", enchantment: "ENCHANTMENT.SLITHER", cards }, STATE);
  assert.equal(slither.pick, "Big Hit");
});

test("unknown purpose (discard prompt) gives no advice → status line stays", () => {
  assert.equal(adviseDeckSelect({ kind: "deck", purpose: "TO_DISCARD", cards: [{ id: "CARD.X" }] }, STATE), null);
});
