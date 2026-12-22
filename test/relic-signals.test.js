"use strict";

require("./helpers/ru");

// Сигналы и ловушки реликвий (гайды сильных игроков): реликвия направления + хотя бы
// одна карта этого направления в колоде — сигнал; без поддержки — нет (в акте 1 мягче:
// пакет ещё можно собрать). Ловушки (Velvet Choker, Brimstone, Big Mushroom, Ectoplasm) —
// только предупреждение, оценку не меняют: условие «колода играет 10+ карт» или «колода
// быстрая» по снимку не проверить точно.

const test = require("node:test");
const assert = require("node:assert/strict");
const { relicSignal, RELIC_SIGNALS, RELIC_TRAPS } = require("../src/advisor/advice/relic-signals");
const { scoreRelic, scoreRelicChoice } = require("../src/advisor/relic-scorer");
const { getAllRelics } = require("../src/advisor/relic-db");

const relicIds = () => new Set(getAllRelics().map((relic) => relic.id));

const SILENT_START = ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Defend", "Neutralize", "Survivor"];

function state(extra = {}, deck = SILENT_START) {
  return { character: "SILENT", act: 2, floor: 20, hp: 50, maxHp: 70, deck, relicIds: [], ...extra };
}

test("table: every relic id exists in the relic DB", () => {
  const known = relicIds();
  for (const entry of [...RELIC_SIGNALS, ...RELIC_TRAPS]) {
    for (const id of entry.ids) assert.ok(known.has(`RELIC.${id}`), `${id} is not in the relic DB`);
  }
});

test("signal: Snecko Skull with a poison card in the deck is a signal (+)", () => {
  const s = relicSignal({ id: "RELIC.SNECKO_SKULL", name: "Snecko Skull" }, state({}, [...SILENT_START, "Deadly Poison"]));
  assert.ok(s.delta > 0);
  assert.match(s.reason, /Snecko Skull: сигнал — в колоде 1 карта яда/);
});

test("signal: Snecko Skull without poison in act 2 does nothing (−); act 1 — milder", () => {
  const late = relicSignal({ id: "RELIC.SNECKO_SKULL", name: "Snecko Skull" }, state());
  assert.ok(late.delta < 0);
  assert.match(late.reason, /в колоде нет карт яда — не сработает/);
  const early = relicSignal({ id: "RELIC.SNECKO_SKULL", name: "Snecko Skull" }, state({ act: 1, floor: 3 }));
  assert.ok(early.delta < 0 && early.delta > late.delta, "act 1: the package can still come");
  assert.match(early.reason, /пока нет карт яда/);
});

test("signal: a relic that gives the mechanic itself counts as support (Twisted Funnel → poison)", () => {
  const s = relicSignal({ id: "RELIC.SNECKO_SKULL", name: "Snecko Skull" }, state({ relicIds: ["RELIC.TWISTED_FUNNEL"] }));
  assert.ok(s.delta > 0);
});

test("signal: Paper Phrog with Bash (Vulnerable) in an Ironclad deck is supported", () => {
  const s = relicSignal({ id: "RELIC.PAPER_PHROG", name: "Paper Phrog" }, state({ character: "IRONCLAD" }, ["Strike", "Defend", "Bash"]));
  assert.ok(s.delta > 0);
});

test("signal: Powers counted by the mod's card type when the DB has none", () => {
  const deckCards = [{ id: "CARD.X", name: "Some Power", type: "Power" }, { id: "CARD.STRIKE", name: "Strike", type: "Attack" }];
  const s = relicSignal({ id: "RELIC.GAME_PIECE", name: "Game Piece" }, state({ deckCards, deck: ["Some Power", "Strike"] }));
  assert.ok(s.delta > 0);
});

test("trap: Velvet Choker with many draw/Shiv cards — warning only, score unchanged", () => {
  const deck = [...SILENT_START, "Blade Dance", "Blade Dance", "Acrobatics", "Prepared", "Backflip"];
  const s = relicSignal({ id: "RELIC.VELVET_CHOKER", name: "Velvet Choker" }, state({}, deck));
  assert.equal(s.delta, 0);
  assert.equal(s.warning, true);
  assert.match(s.reason, /Velvet Choker: не больше 6 карт за ход/);
});

test("trap: Velvet Choker with a plain deck — no warning", () => {
  assert.equal(relicSignal({ id: "RELIC.VELVET_CHOKER", name: "Velvet Choker" }, state()), null);
});

test("trap: Brimstone and Big Mushroom always warn, never change the score", () => {
  const b = relicSignal({ id: "RELIC.BRIMSTONE", name: "Brimstone" }, state());
  assert.equal(b.delta, 0);
  assert.match(b.reason, /враги тоже/);
  const m = relicSignal({ id: "RELIC.BIG_MUSHROOM", name: "Big Mushroom" }, state());
  assert.equal(m.delta, 0);
  assert.match(m.reason, /первая рука на 2 карты меньше/);
});

test("unrelated relic — no signal", () => {
  assert.equal(relicSignal({ id: "RELIC.ANCHOR", name: "Anchor" }, state()), null);
});

test("scoreRelic: the signal moves the score and goes first among reasons", () => {
  const base = scoreRelic({ id: "RELIC.SNECKO_SKULL", name: "Snecko Skull" }, state({ deck: ["Strike"] }));
  const supported = scoreRelic({ id: "RELIC.SNECKO_SKULL", name: "Snecko Skull" }, state({ deck: ["Strike", "Deadly Poison", "Noxious Fumes"] }));
  assert.ok(supported.score > base.score);
  assert.match(supported.reasons[0], /сигнал/);
  assert.match(base.reasons[0], /не сработает/);
});

test("scoreRelicChoice: a trap warning reaches the detail without changing the order", () => {
  const plain = scoreRelicChoice([{ id: "RELIC.BRIMSTONE", name: "Brimstone" }], state());
  assert.match(plain.detail, /Brimstone/);
  assert.match(plain.ranked[0].reasons[0], /враги тоже/);
});
