"use strict";

// Зачарование предложенной карты → короткое объяснение для HUD (балл не меняет).
// Мод пишет только id зачарования («ENCHANTMENT.NIMBLE»), без величины; величину
// берём из снимка, если она есть (enchantmentAmount), иначе из реликвии, которая
// зачаровывает награды. Числа — из кода игры (sts2.dll, ilspycmd, v0.111.1):
// FresnelLens: DynamicVar("NimbleAmount", 2); Nimble.EnchantBlockAdditive → +Amount
// к каждому получению блока этой картой.
//
// Выгрузка Spire Codex (scripts/analyze-upgrade-effects.js, раздел зачарований)
// показывает, что сильные игроки берут зачарованные Nimble карты заметно чаще,
// но такие показы бывают только с Fresnel Lens, а пара «карта + Fresnel Lens»
// уже есть в контекстных таблицах — поэтому в балл зачарование не добавляется
// (не считать один и тот же эффект дважды).

const { tr } = require("./i18n");

const RELIC_AMOUNTS = {
  NIMBLE: { FRESNEL_LENS: 2 }
};

const DESCRIBE = {
  NIMBLE: (n) => (n ? tr("enchant.block", { n }) : tr("enchant.moreBlock")),
  SHARP: (n) => (n ? tr("enchant.damage", { n }) : tr("enchant.moreDamage")),
  VIGOROUS: (n) => (n ? tr("enchant.damageOnFirstPlay", { n }) : tr("enchant.moreDamageOnFirstPlay")),
  SWIFT: (n) => (n ? tr("enchant.drawOnFirstPlay", { n }) : tr("enchant.drawOnFirstPlay2")),
  MOMENTUM: (n) => (n ? tr("enchant.damageGrowsByPerPlay", { n }) : tr("enchant.damageGrowsWithEveryPlay")),
  GLAM: () => tr("enchant.oncePerFightPlaysAgain"),
  STEADY: () => tr("enchant.staysInHand"),
  IMBUED: () => tr("enchant.playsItselfAtTheStart"),
  INKY: () => tr("enchant.appliesWeak"),
  PERFECT_FIT: () => tr("enchant.returnsToTheTopOf"),
  SLUMBERING_ESSENCE: () => tr("enchant.getsCheaperWhileItStays")
};

function enchantmentKey(value) {
  if (!value) return null;
  const id = typeof value === "object" ? value.id : value;
  if (typeof id !== "string" || !id.trim()) return null;
  return id.trim().toUpperCase().replace(/^ENCHANTMENT\./, "");
}

function titleOf(key) {
  return key.toLowerCase().split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function relicKeys(state = {}) {
  const ids = Array.isArray(state.relicIds) ? state.relicIds : [];
  const names = Array.isArray(state.relics) ? state.relics : [];
  return new Set([
    ...ids.map((id) => String(id).toUpperCase().replace(/^RELIC\./, "")),
    ...names.map((name) => String(name).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, ""))
  ]);
}

function enchantmentAmount(key, card = {}, state = {}) {
  const own = Number(card.enchantmentAmount ?? card.enchantment?.amount);
  if (Number.isFinite(own) && own > 0) return own;
  const owned = relicKeys(state);
  for (const [relic, amount] of Object.entries(RELIC_AMOUNTS[key] || {})) {
    if (owned.has(relic)) return amount;
  }
  return null;
}

// enchantmentReason — «с зачарованием Nimble: +2 блока» или null.
function enchantmentReason(card = {}, state = {}) {
  const key = enchantmentKey(card.enchantment);
  if (!key) return null;
  const describe = DESCRIBE[key];
  const amount = enchantmentAmount(key, card, state);
  return describe ? tr("enchant.enchantedWith", { titleOf: titleOf(key), describe: describe(amount) }) : tr("enchant.enchantedWith2", { titleOf: titleOf(key) });
}

module.exports = { enchantmentAmount, enchantmentKey, enchantmentReason };
