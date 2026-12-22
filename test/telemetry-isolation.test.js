const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { appendCardRewardTelemetry } = require("../src/advisor/telemetry");

// STAB-05 scaffolding (Wave 0, red allowed).
// Контракт: сбой записи телеметрии (fs.appendFileSync бросает) НЕ должен рвать анализ;
// сбой surfaced через status-callback ровно один раз на переходе ok→fail
// (не тихое проглатывание — console.error + warn-статус).
//
// Seam (план 04): telemetry.js должен экспортировать safeAppendTelemetry(analysis, runState, options)
// с options.onStatus(level) и внутренним lastTelemetryOk-переходом. Пока seam не экспортирован —
// тест оборачивает appendCardRewardTelemetry в локальную копию safeAppendTelemetry-логики,
// чтобы зафиксировать ожидаемый контракт (синтаксис валиден, node --check exit 0).

function loadSafeAppend() {
  try {
    const mod = require("../src/advisor/telemetry");
    if (typeof mod.safeAppendTelemetry === "function") return mod.safeAppendTelemetry;
  } catch {
    // Seam ещё не реализован — Wave 0 допускает локальную модель ниже.
  }
  return null;
}

// Локальная модель ожидаемого контракта (заменится импортом seam из telemetry.js, план 04).
function safeAppendTelemetryModel(analysis, runState, options = {}) {
  const onStatus = typeof options.onStatus === "function" ? options.onStatus : () => {};
  const state = options._state || { lastOk: true };
  try {
    appendCardRewardTelemetry(analysis, runState, options);
    state.lastOk = true;
  } catch (error) {
    // Видимость сбоя: console.error + warn-статус один раз на переходе ok→fail.
    if (state.lastOk !== false) {
      console.error(`telemetry: append failed: ${error?.message || error}`);
      onStatus("warn");
    }
    state.lastOk = false;
  }
  return state.lastOk;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sts2-telemetry-"));
}

test("STAB-05: сбой appendFileSync не пробрасывает throw, статус-callback вызван один раз", () => {
  const safeAppend = loadSafeAppend() || safeAppendTelemetryModel;

  const realAppend = fs.appendFileSync;
  const realError = console.error;
  const dir = makeTempDir();
  try {
    console.error = () => {};
    fs.appendFileSync = () => {
      throw new Error("ENOSPC: simulated telemetry write failure");
    };

    let warnCalls = 0;
    const onStatus = (level) => {
      if (level === "warn") warnCalls += 1;
    };
    const state = { lastOk: true };
    const analysis = { screenType: "card_reward", detectedCards: [] };
    const runState = {};
    const options = {
      // OBS-01: STAB-05 проверяет write-path, поэтому явно включаем opt-in gate.
      enabled: true,
      outputPath: path.join(dir, "telemetry", "card-rewards.jsonl"),
      onStatus,
      _state: state
    };

    // Не должно бросать.
    assert.doesNotThrow(() => safeAppend(analysis, runState, options));
    // Повторный сбой — статус НЕ дублируется (только один раз на переходе ok→fail).
    assert.doesNotThrow(() => safeAppend(analysis, runState, options));

    assert.equal(warnCalls, 1, "warn-статус вызван ровно один раз на переходе ok→fail");
  } finally {
    fs.appendFileSync = realAppend;
    console.error = realError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("STAB-05: успешная запись телеметрии не вызывает warn-статус", () => {
  const safeAppend = loadSafeAppend() || safeAppendTelemetryModel;

  const dir = makeTempDir();
  try {
    let warnCalls = 0;
    const onStatus = (level) => {
      if (level === "warn") warnCalls += 1;
    };
    const analysis = { screenType: "card_reward", detectedCards: [] };
    const runState = {};
    const options = {
      // OBS-01: STAB-05 happy-path тоже должен реально писать — включаем opt-in gate.
      enabled: true,
      outputPath: path.join(dir, "telemetry", "card-rewards.jsonl"),
      onStatus,
      _state: { lastOk: true }
    };

    assert.doesNotThrow(() => safeAppend(analysis, runState, options));
    assert.equal(warnCalls, 0, "happy-path не должен поднимать warn-статус");
    assert.equal(fs.existsSync(options.outputPath), true, "файл телеметрии создан");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
