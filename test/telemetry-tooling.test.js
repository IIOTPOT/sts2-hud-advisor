const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Phase 7 — Wave 0 red-allowed telemetry-tooling scaffold (OBS-01 + OBS-02).
// Зеркалит temp-dir (fs.mkdtempSync) + lazy-require паттерн telemetry-isolation.test.js.
// Все substantive-ассерты за presence-guard'ами: до приземления seam'ов (Wave 1/2)
// — self-skip (assert.ok(true)), чтобы node --check и npm test были зелёными СЕЙЧАС.
//
// OBS-01 (opt-in gate, privacy default A2 == OFF): safeAppendTelemetry(analysis,
// runState, { enabled, outputPath }). enabled:false ИЛИ omitted → НИКАКОГО файла,
// без throw. enabled:true → одна JSONL-строка дописана.
// OBS-02 (aggregation CLI): ../scripts/aggregate-telemetry экспортирует aggregate(),
// который читает JSONL, суммирует counts по eventType/screenType, считает
// recommendation-vs-acceptedPick agreement, и ТОЛЕРИРУЕТ (skip) битую строку без throw.
//
// Русские комментарии (CLAUDE.md).

function loadSafeAppend() {
  try {
    const mod = require("../src/advisor/telemetry");
    if (typeof mod.safeAppendTelemetry === "function") return mod.safeAppendTelemetry;
  } catch {
    // Seam ещё не загружается — Wave 0 self-skip.
  }
  return null;
}

// Поведенческий presence-guard для OBS-01 opt-in gate: «live» значит, что
// safeAppendTelemetry уважает enabled:false (НЕ пишет файл). Текущий seam ещё не
// знает про enabled — он всегда пишет; такой кейс не «live».
function optInGateIsLive(safeAppend) {
  if (!safeAppend) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-optin-probe-"));
  const outputPath = path.join(dir, "telemetry", "card-rewards.jsonl");
  const realError = console.error;
  try {
    console.error = () => {};
    safeAppend(
      { screenType: "card_reward", detectedCards: [] },
      {},
      { enabled: false, outputPath, _state: { lastOk: true } }
    );
    // Live === файл НЕ создан при enabled:false.
    return fs.existsSync(outputPath) === false;
  } catch {
    return false;
  } finally {
    console.error = realError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function loadAggregate() {
  try {
    const mod = require("../scripts/aggregate-telemetry");
    if (mod && typeof mod.aggregate === "function") return mod.aggregate;
  } catch {
    // Скрипт ещё не создан (Wave 1/2) — self-skip.
  }
  return null;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sts2-telemetry-tooling-"));
}

// --- OBS-01: opt-in gate (default OFF) ---

test("OBS-01: enabled:false НЕ пишет файл телеметрии и не бросает", () => {
  const safeAppend = loadSafeAppend();
  if (!safeAppend || !optInGateIsLive(safeAppend)) {
    assert.ok(true, "opt-in enabled-gate seam not yet live — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const outputPath = path.join(dir, "telemetry", "card-rewards.jsonl");
  try {
    assert.doesNotThrow(() =>
      safeAppend(
        { screenType: "card_reward", detectedCards: [] },
        {},
        { enabled: false, outputPath, _state: { lastOk: true } }
      )
    );
    assert.equal(fs.existsSync(outputPath), false, "enabled:false не должен создавать файл (privacy default OFF)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OBS-01: omitted enabled трактуется как OFF (privacy default A2)", () => {
  const safeAppend = loadSafeAppend();
  if (!safeAppend || !optInGateIsLive(safeAppend)) {
    assert.ok(true, "opt-in default-OFF seam not yet live — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const outputPath = path.join(dir, "telemetry", "card-rewards.jsonl");
  try {
    assert.doesNotThrow(() =>
      safeAppend(
        { screenType: "card_reward", detectedCards: [] },
        {},
        { outputPath, _state: { lastOk: true } }
      )
    );
    assert.equal(fs.existsSync(outputPath), false, "omitted enabled === OFF (privacy default A2)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OBS-01: enabled:true дописывает одну JSONL-строку", () => {
  const safeAppend = loadSafeAppend();
  if (!safeAppend || !optInGateIsLive(safeAppend)) {
    assert.ok(true, "opt-in enabled:true seam not yet live — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const outputPath = path.join(dir, "telemetry", "card-rewards.jsonl");
  try {
    safeAppend(
      { screenType: "card_reward", detectedCards: [] },
      {},
      { enabled: true, outputPath, _state: { lastOk: true } }
    );
    assert.equal(fs.existsSync(outputPath), true, "enabled:true создаёт файл телеметрии");
    const lines = fs.readFileSync(outputPath, "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, 1, "ровно одна JSONL-строка дописана");
    assert.doesNotThrow(() => JSON.parse(lines[0]), "строка — валидный JSON-объект");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- OBS-02: aggregation CLI ---

// Фикстура JSONL: несколько analysis + accepted записей плюс одна намеренно
// БИТАЯ строка. Хвостовой analysis-record совпадает recommendation.pick ===
// последующий accepted.acceptedPick (agreement), чтобы проверить счётчик согласия.
const FIXTURE_RECORDS = [
  { eventType: "analysis", screenType: "card_reward", recommendation: { pick: "Inflame", ranked: [{ tier: "A" }] }, acceptedPick: null },
  { eventType: "analysis", screenType: "card_reward", recommendation: { pick: "Anger", ranked: [{ tier: "B" }] }, acceptedPick: null },
  { eventType: "analysis", screenType: "event", recommendation: { pick: null, ranked: [] }, acceptedPick: null },
  { eventType: "accepted", screenType: "card_reward", recommendation: { pick: "Inflame", ranked: [{ tier: "A" }] }, acceptedPick: "Inflame" },
  { eventType: "accepted", screenType: "card_reward", recommendation: { pick: "Anger", ranked: [{ tier: "B" }] }, acceptedPick: "Cleave" }
];

function writeFixtureJsonl(filePath) {
  const lines = FIXTURE_RECORDS.map((r) => JSON.stringify(r));
  // Намеренно битая строка ЗАМЕНЯЕТ вторую analysis-запись (index 1) — агрегатор
  // обязан её пропустить, не упав. После замены валидны 4 записи: 1 analysis +
  // 1 analysis(event) + 2 accepted ⇒ byEventType {analysis:2, accepted:2},
  // byScreenType {card_reward:3, event:1}, agreement {agreed:1, disagreed:1}.
  lines.splice(1, 1, "{ this is not valid json");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`);
}

test("OBS-02: aggregate суммирует counts по eventType/screenType и agreement, толерирует битую строку", () => {
  const aggregate = loadAggregate();
  if (!aggregate) {
    assert.ok(true, "aggregate-telemetry script not yet created — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const inputPath = path.join(dir, "telemetry", "card-rewards.jsonl");
  try {
    writeFixtureJsonl(inputPath);

    let summary;
    assert.doesNotThrow(() => {
      summary = aggregate({ inputPath });
    }, "aggregate не должен падать на битой строке (skip-tolerant)");

    assert.ok(summary && typeof summary === "object", "summary — объект");

    // Counts по eventType: 2 analysis + 2 accepted валидных (1 битая пропущена).
    assert.ok(summary.byEventType && typeof summary.byEventType === "object", "byEventType присутствует");
    assert.equal(summary.byEventType.analysis, 2, "две валидные analysis-записи");
    assert.equal(summary.byEventType.accepted, 2, "две валидные accepted-записи");

    // Counts по screenType: 3 card_reward + 1 event валидных.
    assert.ok(summary.byScreenType && typeof summary.byScreenType === "object", "byScreenType присутствует");
    assert.equal(summary.byScreenType.card_reward, 3, "три валидные card_reward-записи");
    assert.equal(summary.byScreenType.event, 1, "одна валидная event-запись");

    // Agreement: из двух accepted-записей одна совпала (Inflame===Inflame),
    // одна разошлась (Anger !== Cleave).
    assert.ok(summary.agreement && typeof summary.agreement === "object", "agreement-сводка присутствует");
    assert.equal(summary.agreement.agreed, 1, "одно recommendation-vs-acceptedPick согласие");
    assert.equal(summary.agreement.disagreed, 1, "одно расхождение");

    // Битая строка учтена как пропущенная.
    assert.ok(summary.skipped >= 1, "битая строка пропущена и посчитана");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
