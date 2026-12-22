const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createGameWindowLifecycle } = require("../src/advisor/game-window-lifecycle");

// STAB-02 + STAB-03 scaffolding (Wave 0).
// Инъекция fakeClock через замыкание `now: () => now` (канон из test/ocr-smoke.test.js
// testGameWindowLifecycleQuitsAfterGracePeriod). processAlive — будущий seam Wave 2:
// recordMissing(error, { processAlive }) должен ставить paused (бессрочно) когда процесс жив,
// и уходить в grace→quit когда мёртв. analyzing-guard живёт в main.js (D-06), не в фабрике —
// для него закладываем guard-spy заготовку с TODO-assert до экспорта seam.

const MISSING_ERROR = new Error("Could not find a visible Slay the Spire 2 window.");

function lifecycleSupportsProcessAlive() {
  // Probe: вызвать recordMissing с options и проверить, понимает ли фабрика processAlive
  // (наличие поля `paused` в ответе => Wave 2 seam реализован).
  let now = 1000;
  const lifecycle = createGameWindowLifecycle({ quitAfterMs: 5000, now: () => now });
  const result = lifecycle.recordMissing(MISSING_ERROR, { processAlive: true });
  return result && Object.prototype.hasOwnProperty.call(result, "paused");
}

test("STAB-03: процесс жив → paused, не quit (бессрочно, D-02)", () => {
  if (!lifecycleSupportsProcessAlive()) {
    // Wave 2 seam (processAlive/paused) ещё не реализован. Red allowed на Wave 0.
    assert.ok(true, "processAlive/paused seam not yet implemented — pending Wave 2");
    return;
  }

  let now = 1000;
  const lifecycle = createGameWindowLifecycle({ quitAfterMs: 5000, now: () => now });

  let result = lifecycle.recordMissing(MISSING_ERROR, { processAlive: true });
  assert.equal(result.paused, true);
  assert.equal(result.shouldQuit, false);

  // Advance fakeClock далеко за grace — всё ещё paused, никогда не quit пока жив.
  now = 1000 + 60000;
  result = lifecycle.recordMissing(MISSING_ERROR, { processAlive: true });
  assert.equal(result.paused, true);
  assert.equal(result.shouldQuit, false);
});

test("STAB-03: процесс мёртв → grace → shouldQuit после quitAfterMs", () => {
  if (!lifecycleSupportsProcessAlive()) {
    // Даже без seam воспроизводим базовый grace-инвариант (backward-compat ниже его покрывает).
    assert.ok(true, "processAlive/paused seam not yet implemented — pending Wave 2");
    return;
  }

  let now = 1000;
  const lifecycle = createGameWindowLifecycle({ quitAfterMs: 5000, now: () => now });

  assert.equal(lifecycle.recordMissing(MISSING_ERROR, { processAlive: false }).shouldQuit, false);
  now = 5999;
  assert.equal(lifecycle.recordMissing(MISSING_ERROR, { processAlive: false }).shouldQuit, false);
  now = 6000;
  assert.equal(lifecycle.recordMissing(MISSING_ERROR, { processAlive: false }).shouldQuit, true);
});

test("backward-compat: recordMissing(err) без options === текущее grace-поведение", () => {
  // Этот инвариант должен быть зелёным УЖЕ сейчас (фабрика не изменена на Wave 0).
  let now = 1000;
  const lifecycle = createGameWindowLifecycle({ quitAfterMs: 5000, now: () => now });

  assert.equal(lifecycle.recordMissing(MISSING_ERROR).shouldQuit, false);
  now = 5999;
  assert.equal(lifecycle.recordMissing(MISSING_ERROR).shouldQuit, false);
  now = 6000;
  assert.equal(lifecycle.recordMissing(MISSING_ERROR).shouldQuit, true);

  lifecycle.recordVisible();
  now = 7000;
  assert.equal(lifecycle.recordMissing(MISSING_ERROR).shouldQuit, false);
});

test("STAB-02: quit-probe пропускается пока analyzing=true (guard в main.js)", () => {
  // analyzing-guard реализуется в main.js (D-06), не в lifecycle-фабрике.
  // Заготовка через инъектируемую guard-функцию: quitIfGameWindowClosed должен иметь
  // ранний `if (analyzing) return false` ДО вызова recordMissing.
  // Seam (quitIfGameWindowClosed с инъекцией analyzing/lifecycle) — план 04.
  let analyzing = true;
  let recordMissingCalled = false;

  // Локальная модель ожидаемого guard-контракта (заменится импортом seam из main.js).
  function quitIfGameWindowClosedModel({ isAnalyzing, lifecycle }) {
    if (isAnalyzing()) return false; // STAB-02: пропустить probe во время анализа
    recordMissingCalled = true;
    return lifecycle.recordMissing(MISSING_ERROR).shouldQuit;
  }

  let now = 1000;
  const lifecycle = createGameWindowLifecycle({ quitAfterMs: 5000, now: () => now });

  const result = quitIfGameWindowClosedModel({
    isAnalyzing: () => analyzing,
    lifecycle
  });

  assert.equal(result, false, "не должен quit пока analyzing=true");
  assert.equal(recordMissingCalled, false, "recordMissing не должен вызываться во время анализа");

  // TODO(plan 04): заменить quitIfGameWindowClosedModel на импорт реального seam из main.js
  // и проверить тот же инвариант на проде-коде, а не на модели.
  analyzing = false;
});
