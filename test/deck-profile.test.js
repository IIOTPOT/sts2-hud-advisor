const { test } = require("node:test");
const assert = require("node:assert/strict");

const { buildDeckProfile, classifyCard } = require("../src/advisor/deck-profile");
const { findCardByName } = require("../src/advisor/card-db");

const roles = (name) => classifyCard(findCardByName(name)).roles;

test("classifyCard: роли по описанию карты", () => {
  assert.deepEqual(roles("Thunderclap"), ["damage", "aoe"]);
  assert.deepEqual(roles("Shrug It Off"), ["block", "draw"]);
  assert.deepEqual(roles("Inflame"), ["scaling"]);
  assert.deepEqual(roles("Neutralize"), ["damage", "block"], "Слабость = смягчение");
  assert.ok(roles("Blade Dance").includes("damage"), "Shiv-ы = урон");
  assert.equal(classifyCard(findCardByName("Backflip")).draw, 2);
});

test("classifyCard: ручные поправки спорных карт", () => {
  assert.deepEqual(roles("Mangle"), ["damage", "block"]);
  assert.deepEqual(roles("Hellraiser"), ["scaling"]);
});

test("classifyCard: чистая функция на синтетической карте", () => {
  const card = { id: "CARD.TEST", name: "Test+", type: "Skill", description: "Gain {Block:diff()} Block. Draw 2 cards." };
  assert.deepEqual(classifyCard(card), { key: "TEST", roles: ["block", "draw"], basic: false, draw: 2, upgraded: true });
});

test("buildDeckProfile: счётчики ролей, доли, длина цикла", () => {
  const deck = ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash",
    "Ascender's Bane", "Taunt+", "Taunt", "Flame Barrier", "Pommel Strike+", "Second Wind"];
  const p = buildDeckProfile(deck);
  assert.equal(p.size, 16);
  assert.equal(p.basic, 9);
  assert.equal(p.damage, 3, "Bash, Flame Barrier, Pommel Strike — без стартовых Strike");
  assert.equal(p.block, 8);
  assert.equal(p.blockShare, 0.5);
  assert.equal(p.draw, 1);
  assert.equal(p.upgraded, 2);
  assert.equal(p.upgradedShare, 0.13);
  assert.equal(p.cycleLength, 3);
});

test("buildDeckProfile: свой resolver и пустая колода", () => {
  const resolve = (name) => ({ name, description: name === "X" ? "Deal {Damage:diff()} damage to ALL enemies." : "" });
  const p = buildDeckProfile(["X", "X+", "Y"], { resolve });
  assert.equal(p.damage, 2);
  assert.equal(p.aoe, 2);
  assert.equal(p.upgraded, 1);
  assert.deepEqual(buildDeckProfile([]), { size: 0, basic: 0, damage: 0, aoe: 0, block: 0, blockShare: 0, scaling: 0, draw: 0, upgraded: 0, upgradedShare: 0, cycleLength: 0 });
});
