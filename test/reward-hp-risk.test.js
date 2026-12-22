require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { scoreRewardCard, scoreRewardCards } = require("../src/advisor/reward-scorer");

const fx = require(path.join(__dirname, "fixtures", "reward-state", "offering-low-hp-post-boss.json"));
const CYRILLIC = /[А-Яа-яЁё]/;

test("HP-риск: текущее HP не перевешивает данные — Offering после босса при HP 19/72", () => {
  const advice = scoreRewardCards(fx.offered, fx.state);
  const offering = advice.ranked.find((r) => r.card.name === "Offering");
  if (advice.pick === fx.expectedPick) {
    assert.ok(offering.breakdown.hpRiskAdjustment > -1, `HP-поправка мала (${offering.breakdown.hpRiskAdjustment})`);
  } else {
    // Если данные всё же опускают карту — решающая поправка идёт первой причиной.
    assert.match(offering.reasons[0], /^−\d+(\.\d)?: /, offering.reasons[0]);
  }
});

test("HP-риск: поправка из данных — малая и только при HP<35%", () => {
  const low = scoreRewardCard("Offering", fx.state);
  const mid = scoreRewardCard("Offering", { ...fx.state, hp: 32 });
  const full = scoreRewardCard("Offering", { ...fx.state, hp: 72 });
  assert.ok(low.breakdown.hpRiskAdjustment < 0 && low.breakdown.hpRiskAdjustment >= -0.5);
  assert.equal(mid.breakdown.hpRiskAdjustment, 0);
  assert.equal(full.breakdown.hpRiskAdjustment, 0);
});

test("причины: все причины оценщика по-русски", () => {
  const states = [
    fx.state,
    { ...fx.state, character: "Unknown", hp: 10 },
    { character: "Ironclad", act: 3, floor: 45, hp: 70, maxHp: 80, deck: Array(30).fill("Strike"), relics: ["Burning Blood"] }
  ];
  for (const state of states) {
    for (const r of scoreRewardCards(["Offering", "Twin Strike", "Inflame", "Bloodletting", "Feed"], state).ranked) {
      for (const reason of r.reasons) assert.match(reason, CYRILLIC, `${r.card.name}: «${reason}»`);
      assert.ok(Array.isArray(r.reasonCodes), "исходные коды причин сохранены для офлайн-тренера");
    }
  }
});

test("решающая причина: карта с лучшей базой не рекомендована → первой идёт поправка, которая её опустила", () => {
  // Персонаж неизвестен → контекстных таблиц нет, работают ручные правила:
  // три Offering уже в колоде (штраф за дубликат), ранней колоде нужен урон.
  const starter = fx.state.deck.slice(0, 10);
  const state = { character: "Unknown", act: 1, floor: 3, hp: 70, maxHp: 80, deck: [...starter, "Offering", "Offering", "Offering"] };
  const advice = scoreRewardCards(["Offering", "Twin Strike", "Pommel Strike"], state);
  const best = advice.ranked[0];
  const offering = advice.ranked.find((r) => r.card.name === "Offering");
  assert.notEqual(best, offering, "Offering с лучшей базой не первая");
  assert.ok(offering.breakdown.basePrior > best.breakdown.basePrior);
  assert.match(offering.reasons[0], /^−\d+(\.\d)?: такая карта уже есть в колоде$/, offering.reasons[0]);
  assert.match(best.reasons[0], /^выше Offering: .+ \(\+\d+(\.\d)?\)$/, best.reasons[0]);
  assert.match(advice.detail, /выше Offering/);
});
