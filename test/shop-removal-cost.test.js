"use strict";

require("./helpers/ru");

// Экономика удаления карты из кода игры (MerchantCardRemovalEntry): 75 + 25 за каждое
// уже сделанное удаление; на A6+ (Inflation) — 100 + 50.

const test = require("node:test");
const assert = require("node:assert/strict");
const { adviseShop, removalPrice, removalsUsedFromCost } = require("../src/advisor/advice/shop");

const deckCards = [
  { id: "CARD.STRIKE_IRONCLAD", name: "Strike", type: "Attack", rarity: "Basic" },
  { id: "CARD.DEFEND_IRONCLAD", name: "Defend", type: "Skill", rarity: "Basic" },
  { id: "CARD.BASH", name: "Bash", type: "Attack", rarity: "Basic" }
];

test("removal price follows the game formula", () => {
  assert.equal(removalPrice(0, 0), 75);
  assert.equal(removalPrice(0, 2), 125);
  assert.equal(removalPrice(6, 0), 100);
  assert.equal(removalPrice(10, 1), 150);
  assert.equal(removalsUsedFromCost(125, 0), 2);
  assert.equal(removalsUsedFromCost(150, 7), 1);
  assert.equal(removalsUsedFromCost(77, 0), null, "a price off the formula (discount relic) is not decoded");
});

test("shop: removal reason names the next price; missing cost is estimated from the formula", () => {
  const state = { character: "IRONCLAD", act: 1, ascension: 0, gold: 300, deckCards, deck: deckCards.map((c) => c.name) };
  const known = adviseShop({ cardRemoval: { available: true, cost: 100 } }, state);
  const item = known.ranked.find((r) => r.kind === "removal");
  assert.equal(item.cost, 100);
  assert.match(item.reasons[0], /следующее удаление — 125g/);

  const unknown = adviseShop({ cardRemoval: { available: true, cost: null } }, { ...state, ascension: 7 });
  const est = unknown.ranked.find((r) => r.kind === "removal");
  assert.equal(est.cost, 100, "A6+: base 100");
  assert.match(est.reasons[0], /цена по коду игры/);
});
