"use strict";

// Сигналы и ловушки реликвий (по гайдам сильных игроков). Таблица «реликвия → условие
// по колоде → поправка + причина».
//
// Сигнал: реликвия направления (яд, Shiv, сжигание, сброс, Силы…) работает только при
// картах этого направления. Есть хотя бы одна такая карта (или реликвия, дающая механику) —
// сигнал, плюс к оценке. Нет — минус; в акте 1 мягче: пакет ещё можно собрать (тайминг).
// Это механика, а не мнение: без карт яда Snecko Skull буквально ничего не делает.
//
// Ловушка: реликвия с платой, которая бьёт по части колод. Условие («колода играет 10+
// карт за ход», «колода быстрая») по снимку точно не проверить, а у Codex нет статистики
// реликвий в разрезе колоды — поэтому только предупреждение, оценка не меняется.
// Цифры из кода игры (sts2.dll): Velvet Choker — +1 энергия, не больше 6 карт за ход;
// Brimstone — каждый ход +2 Силы себе и +1 Сила всем врагам; Big Mushroom — +20 макс. HP,
// но −2 карты только в первой руке боя (TurnNumber == 1).

const { tr } = require("../i18n");
const { hasSignal } = require("../text-signals");

const SIGNAL_BONUS = 0.8;
const SIGNAL_BONUS_STRONG = 1.2;
const STRONG_SUPPORT = 3;
const DEAD_PENALTY = 1.2;
const DEAD_PENALTY_ACT1 = 0.4;
const CHOKER_LIMIT = 6;
const CHOKER_MANY_CARDS = 4;

// Направления: проверка карты (признаки текста + тип) и реликвии, дающие механику сами.
const MECHANICS = {
  poison: { get label() { return tr("relics.poison"); }, test: (c) => hasSignal(c.db, "poison"), relics: ["TWISTED_FUNNEL"] },
  shiv: { get label() { return tr("relics.shiv"); }, test: (c) => hasSignal(c.db, "shiv"), relics: ["NINJA_SCROLL"] },
  exhaust: { get label() { return tr("relics.exhaust"); }, test: (c) => hasSignal(c.db, "exhaust"), relics: ["TOASTY_MITTENS"] },
  discard: { get label() { return tr("relics.discard"); }, test: (c) => hasSignal(c.db, "discard"), relics: ["GAMBLING_CHIP"] },
  power: { get label() { return tr("relics.power"); }, test: (c) => c.type === "Power", relics: [] },
  doom: { label: "Doom", test: (c) => hasSignal(c.db, "doom"), relics: [] },
  weak: { get label() { return tr("relics.weak"); }, test: (c) => hasSignal(c.db, "weak"), relics: ["RED_MASK"] },
  vulnerable: { get label() { return tr("relics.vulnerable"); }, test: (c) => hasSignal(c.db, "vulnerable"), relics: ["BAG_OF_MARBLES", "HAND_DRILL"] },
  retain: { label: "Retain", test: (c) => hasSignal(c.db, "retain"), relics: ["RUNIC_PYRAMID", "RINGING_TRIANGLE"] },
  strength: {
    get label() { return tr("relics.strengthGain"); },
    test: (c) => hasSignal(c.db, "gainStrength"),
    relics: ["VAJRA", "SWORD_OF_JADE", "BRIMSTONE", "SHURIKEN", "GIRYA"]
  }
};

const RELIC_SIGNALS = [
  { ids: ["SNECKO_SKULL"], need: "poison" },
  { ids: ["HELICAL_DART"], need: "shiv" },
  { ids: ["CHARONS_ASHES", "FORGOTTEN_SOUL", "JOSS_PAPER", "BURNING_STICKS"], need: "exhaust" },
  { ids: ["TINGSHA", "TOUGH_BANDAGES"], need: "discard" },
  { ids: ["GAME_PIECE", "MUMMIFIED_HAND", "LOST_WISP", "PERMAFROST", "JEWELED_MASK"], need: "power" },
  { ids: ["BOOK_REPAIR_KNIFE", "UNDYING_SIGIL"], need: "doom" },
  { ids: ["PAPER_KRANE"], need: "weak" },
  { ids: ["PAPER_PHROG"], need: "vulnerable" },
  { ids: ["BOOKMARK"], need: "retain" },
  { ids: ["RUINED_HELMET"], need: "strength" }
];

// Ловушки: when(deck, state) → текст предупреждения или null.
const RELIC_TRAPS = [
  {
    ids: ["VELVET_CHOKER"],
    when: (deck) => {
      // Колода, играющая много карт за ход: Shiv-ы и добор.
      const many = deck.filter((c) => MECHANICS.shiv.test(c) || hasSignal(c.db, "drawsCards")).length;
      return many >= CHOKER_MANY_CARDS
        ? tr("relics.maxCardsPerTurnBut", { CHOKERLIMIT: CHOKER_LIMIT, many })
        : null;
    }
  },
  { ids: ["BRIMSTONE"], when: () => tr("relics.n2StrengthEachTurnBut") },
  { ids: ["BIG_MUSHROOM"], when: () => tr("relics.n20MaxHpButThe") },
  { ids: ["ECTOPLASM"], when: (deck, state) => tr("relics.youNoLongerGainGold", { extra: Number(state.gold) > 0 ? tr("relics.goldNow", { gold: state.gold }) : "" }) }
];

let cardDb = null;
function resolveCard(name) {
  if (!cardDb) cardDb = require("../card-db");
  return cardDb.findCardByName(String(name || "").replace(/\++$/, ""));
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

// Карты колоды как { name, type, db }: признаки текста из базы, тип из мода (в базе часто Unknown).
function deckEntries(state = {}) {
  const fromMod = asArray(state.deckCards);
  const source = fromMod.length ? fromMod : asArray(state.deck).map((name) => ({ name }));
  return source.map((card) => {
    const db = resolveCard(card.name) || {};
    const type = card.type && card.type !== "Unknown" ? card.type : db.type;
    return { name: card.name, type, db };
  });
}

function relicKey(relic) {
  return String(relic?.id || relic || "").replace(/^RELIC\./, "");
}

// relicSignal(relic, state) → { delta, reason, warning, kind } | null
function relicSignal(relic, state = {}) {
  const key = relicKey(relic);
  const name = relic?.name || key;
  const signal = RELIC_SIGNALS.find((entry) => entry.ids.includes(key));
  if (signal) {
    const mech = MECHANICS[signal.need];
    const deck = deckEntries(state);
    const count = deck.filter(mech.test).length;
    const owned = new Set(asArray(state.relicIds).map(relicKey));
    const viaRelic = mech.relics.find((id) => owned.has(id));
    if (count > 0 || viaRelic) {
      const delta = count >= STRONG_SUPPORT ? SIGNAL_BONUS_STRONG : SIGNAL_BONUS;
      const what = count > 0 ? tr("relics.inTheDeck", { count, label: mech.label }) : tr("relics.aRelicAlreadyGivesYou", { label: mech.label });
      return { kind: "signal", need: signal.need, support: count, delta, warning: false, reason: tr("relics.signal", { name, what }) };
    }
    const act = Number(state.act) || 1;
    if (act <= 1) {
      return { kind: "dead", need: signal.need, support: 0, delta: -DEAD_PENALTY_ACT1, warning: false, reason: tr("relics.noCardsYetWorksOnly", { name, label: mech.label }) };
    }
    return { kind: "dead", need: signal.need, support: 0, delta: -DEAD_PENALTY, warning: false, reason: tr("relics.noCardsInTheDeck", { name, label: mech.label }) };
  }
  const trap = RELIC_TRAPS.find((entry) => entry.ids.includes(key));
  if (trap) {
    const text = trap.when(deckEntries(state), state);
    if (text) return { kind: "trap", delta: 0, warning: true, reason: `${name}: ${text}` };
  }
  return null;
}

module.exports = { relicSignal, deckEntries, RELIC_SIGNALS, RELIC_TRAPS, MECHANICS };
