"use strict";

// Профиль колоды «по работе карт» (по гайдам сильных игроков: Jorbs, Baalorlord,
// Untapped): быстрый урон, урон по группе, блок/смягчение (включая Слабость),
// усиление (scaling), добор/управление колодой; доля блока, доля улучшенных
// карт, длина цикла. Чистые функции: на входе карты (объекты базы или имена),
// на выходе числа. Используют оценщик наград (reward-scorer) и офлайн-тренер.
//
// Роли размечаются по признакам текста карты (role* в text-signals.js; теги базы шумные: например,
// у Mangle тег strength из-за «Enemy loses Strength»), спорные карты — вручную
// в ROLE_OVERRIDES.

const { hasGameText, hasSignal, textNumber } = require("./text-signals");

const ROLES = ["damage", "aoe", "block", "scaling", "draw"];

// Ручные поправки к разметке (ключ карты → роли целиком).
const ROLE_OVERRIDES = {
  MANGLE: ["damage", "block"], // −Strength врагу на ход = смягчение, не усиление
  HELLRAISER: ["scaling"], // «whenever you draw» — не добор
  BODY_SLAM: ["damage"], // урон от блока, сам блок не даёт
  BULLET_TIME: [], // запрещает добор
  PANACHE: ["scaling", "aoe"]
};

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function cardKey(card = {}) {
  const id = String(card.id || "").replace(/^CARD\./, "");
  if (id) return id;
  return String(card.name || "").replace(/\++$/, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

function isBasic(card = {}) {
  return asArray(card.tags).includes("basic") || /^(STRIKE|DEFEND)(_|$)/.test(cardKey(card));
}

// classifyCard — роли карты по признакам текста (с ручными поправками) и размер добора.
function classifyCard(card = {}) {
  const key = cardKey(card);
  let roles;
  if (ROLE_OVERRIDES[key]) {
    roles = ROLE_OVERRIDES[key].slice();
  } else {
    roles = [];
    const damage = hasSignal(card, "roleDamage") || (card.type === "Attack" && !hasGameText(card));
    if (damage) roles.push("damage");
    if (damage && hasSignal(card, "roleAll")) roles.push("aoe");
    if (hasSignal(card, "roleBlock")) roles.push("block");
    if (hasSignal(card, "roleScaling") || (card.type === "Power" && !roles.length)) roles.push("scaling");
    if (hasSignal(card, "roleDraw")) roles.push("draw");
  }
  return {
    key,
    roles,
    basic: isBasic(card),
    draw: roles.includes("draw") ? Math.max(1, textNumber(card, "draw")) : 0,
    upgraded: /\+$/.test(String(card.name || "")) || Number(card.upgraded || card.current_upgrade_level || 0) > 0
  };
}

function round(value, digits = 2) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

// buildDeckProfile — профиль колоды. cards: объекты карт (textSignals или description, type, tags)
// или имена; resolve(name) превращает имя в карту базы (по умолчанию — card-db).
// Имя с «+» считается улучшенной картой.
function buildDeckProfile(cards = [], options = {}) {
  const resolve = options.resolve || defaultResolve;
  const counts = Object.fromEntries(ROLES.map((r) => [r, 0]));
  let size = 0;
  let basic = 0;
  let upgraded = 0;
  let drawCards = 0;
  for (const input of asArray(cards)) {
    const card = typeof input === "string"
      ? { ...(resolve(input.replace(/\++$/, "")) || { name: input }), name: input }
      : input;
    const info = classifyCard(card);
    size += 1;
    if (info.basic) basic += 1;
    if (info.upgraded) upgraded += 1;
    if (info.draw > 0) drawCards += 1;
    for (const role of info.roles) {
      // Быстрый урон считаем без стартовых Strike: их ценность гайды не учитывают.
      if (role === "damage" && info.basic) continue;
      counts[role] += 1;
    }
  }
  return {
    size,
    basic,
    damage: counts.damage,
    aoe: counts.aoe,
    block: counts.block,
    blockShare: size ? round(counts.block / size) : 0,
    scaling: counts.scaling,
    draw: counts.draw,
    upgraded,
    upgradedShare: size ? round(upgraded / size) : 0,
    // Длина цикла (гайд Baalorlord): (размер − число карт с добором) / 5 ходов.
    cycleLength: round(Math.max(0, size - drawCards) / 5, 1)
  };
}

let cardDb = null;
function defaultResolve(name) {
  if (!cardDb) cardDb = require("./card-db");
  return cardDb.findCardByName(name);
}

module.exports = {
  buildDeckProfile,
  classifyCard,
  ROLES,
  ROLE_OVERRIDES
};
