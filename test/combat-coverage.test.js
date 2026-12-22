const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cardEffect } = require("../src/advisor/card-effects");
const { poolReport } = require("../scripts/combat-coverage");

// Категория «точно» — только то, что симуляция действительно делает (проверено по коду игры).
test("coverage: categories follow what the simulation models, not what the extractor guessed", () => {
  assert.equal(cardEffect("CARD.SECOND_WIND").category, "modeled");
  assert.equal(cardEffect("CARD.FIEND_FIRE").category, "modeled"); // сжигает руку, удар за карту — в simulate
  assert.equal(cardEffect("CARD.ARMAMENTS").category, "modeled"); // улучшение — числа из мода 0.3.10 (hand[].upgrade)
  assert.equal(cardEffect("CARD.STAMPEDE").category, "avg"); // случайная Атака руки
  assert.equal(cardEffect("CARD.ECHOING_SLASH").category, "modeled"); // повтор при убийстве — цикл в simulate
  assert.notEqual(cardEffect("CARD.FOOTWORK").category, "approx"); // Dexterity моделируется
  assert.equal(cardEffect("CARD.RICOCHET").category, "avg"); // случайные цели — в среднем
  assert.equal(cardEffect("CARD.CALCULATED_GAMBLE").category, "avg"); // сброс руки, добор столько же — добор в среднем
  assert.equal(cardEffect("CARD.OFFERING").category, "modeled");
  assert.equal(cardEffect("CARD.STRIKE_IRONCLAD").category, "game");
});

test("coverage: every character pool is measured, weighted by picks", () => {
  for (const pool of ["Ironclad", "Silent", "Defect", "Regent", "Necrobinder"]) {
    const r = poolReport(pool);
    assert.ok(r.total > 80, `${pool}: ${r.total}`);
    assert.equal(r.unknown, 0, pool);
    assert.ok(r.weightedPct !== null && r.weightedPct >= 0 && r.weightedPct <= 100, `${pool}: ${r.weightedPct}`);
  }
});
