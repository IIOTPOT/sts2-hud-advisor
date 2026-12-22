require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { enchantmentAmount, enchantmentKey, enchantmentReason } = require("../src/advisor/enchantments");

test("enchantments: key, amount from snapshot or relic, Russian reason", () => {
  assert.equal(enchantmentKey("ENCHANTMENT.NIMBLE"), "NIMBLE");
  assert.equal(enchantmentKey({ id: "ENCHANTMENT.SWIFT", amount: 1 }), "SWIFT");
  assert.equal(enchantmentKey(null), null);
  assert.equal(enchantmentAmount("NIMBLE", {}, { relicIds: ["RELIC.FRESNEL_LENS"] }), 2);
  assert.equal(enchantmentAmount("NIMBLE", {}, { relics: ["Fresnel Lens"] }), 2);
  assert.equal(enchantmentAmount("NIMBLE", { enchantmentAmount: 3 }, { relics: ["Fresnel Lens"] }), 3);
  assert.equal(enchantmentAmount("NIMBLE", {}, {}), null);
  assert.equal(enchantmentReason({ enchantment: "ENCHANTMENT.NIMBLE" }, { relics: ["Fresnel Lens"] }), "с зачарованием Nimble: +2 блока");
  assert.equal(enchantmentReason({ enchantment: "ENCHANTMENT.NIMBLE" }, {}), "с зачарованием Nimble: больше блока");
  assert.equal(enchantmentReason({ enchantment: { id: "ENCHANTMENT.SWIFT", amount: 2 } }, {}), "с зачарованием Swift: при первом розыгрыше добор 2");
  assert.equal(enchantmentReason({ enchantment: "ENCHANTMENT.ROYALLY_APPROVED" }, {}), "с зачарованием Royally Approved");
  assert.equal(enchantmentReason({}, {}), null);
});
