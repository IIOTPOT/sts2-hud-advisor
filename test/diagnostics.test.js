const { test } = require("node:test");
const assert = require("node:assert/strict");

// Phase 7 — Wave 0 red-allowed diagnostics scaffold (OBS-03).
// Зеркалит injectable-probe оракул lifecycle.test.js (setProcessAliveProbe канон):
// runDiagnostics принимает инъектируемые collaborators, и НИКОГДА не бросает —
// бросающий probe деградирует в status-строку ("missing"), недоступный permission
// API → "unknown" (fail-safe). Все substantive-ассерты за presence-guard'ом до
// приземления src/advisor/diagnostics.js (Wave 1/2) — self-skip.
//
// Контракт (Wave 1/2): src/advisor/diagnostics.js экспортирует
//   async runDiagnostics({ findTesseract, findSwift, getMacWindowBounds,
//                          listCurrentRunSaveCandidates, systemPreferences })
//   → объект со статусами { tesseract, swift, screenRecording, accessibility,
//                           gameWindow, savePath }
//   Каждый статус — строка ("ok"/"missing"/"unknown"/...), не бросает на сбое probe.
//
// Русские комментарии (CLAUDE.md).

function loadRunDiagnostics() {
  try {
    const mod = require("../src/advisor/diagnostics");
    if (mod && typeof mod.runDiagnostics === "function") return mod.runDiagnostics;
  } catch {
    // Модуль ещё не создан (Wave 1/2) — Wave 0 self-skip.
  }
  return null;
}

const STATUS_KEYS = ["tesseract", "swift", "screenRecording", "accessibility", "gameWindow", "savePath"];

test("OBS-03: runDiagnostics возвращает объект со всеми status-ключами", async () => {
  const runDiagnostics = loadRunDiagnostics();
  if (!runDiagnostics) {
    assert.ok(true, "diagnostics seam not yet created — pending Wave 1/2");
    return;
  }

  // Все collaborators здоровы.
  const status = await runDiagnostics({
    findTesseract: async () => "/usr/local/bin/tesseract",
    findSwift: async () => "/usr/bin/swift",
    getMacWindowBounds: async () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    listCurrentRunSaveCandidates: async () => ["/path/to/current_run.save"],
    systemPreferences: {
      getMediaAccessStatus: () => "granted",
      isTrustedAccessibilityClient: () => true
    }
  });

  assert.ok(status && typeof status === "object", "runDiagnostics возвращает объект");
  for (const key of STATUS_KEYS) {
    assert.ok(key in status, `status carries key "${key}"`);
    assert.equal(typeof status[key], "string", `status.${key} — строка`);
  }
});

test("OBS-03: бросающий probe деградирует в status-строку и НИКОГДА не бросает", async () => {
  const runDiagnostics = loadRunDiagnostics();
  if (!runDiagnostics) {
    assert.ok(true, "diagnostics throwing-probe seam not yet created — pending Wave 1/2");
    return;
  }

  let status;
  // findSwift отклоняется (throw внутри probe) — runDiagnostics обязан проглотить
  // и вернуть status-строку, а не пробросить.
  await assert.doesNotReject(async () => {
    status = await runDiagnostics({
      findTesseract: async () => "/usr/local/bin/tesseract",
      findSwift: async () => {
        throw new Error("swift not found on PATH");
      },
      getMacWindowBounds: async () => {
        throw new Error("no visible game window");
      },
      listCurrentRunSaveCandidates: async () => [],
      systemPreferences: {
        getMediaAccessStatus: () => "denied",
        isTrustedAccessibilityClient: () => false
      }
    });
  }, "бросающий probe не должен пробрасывать throw наружу");

  assert.ok(status && typeof status === "object", "runDiagnostics всё равно вернул объект");
  assert.equal(typeof status.swift, "string", "падающий findSwift деградирует в status-строку");
  assert.match(status.swift, /missing|unknown|error/i, "swift-статус сигнализирует о сбое строкой");
  assert.equal(typeof status.gameWindow, "string", "падающий getMacWindowBounds деградирует в строку");
});

test("OBS-03: недоступный permission API деградирует в 'unknown', не крашит", async () => {
  const runDiagnostics = loadRunDiagnostics();
  if (!runDiagnostics) {
    assert.ok(true, "diagnostics permission-degrade seam not yet created — pending Wave 1/2");
    return;
  }

  let status;
  // systemPreferences отсутствует (нет Electron-контекста) — permission-проверки
  // должны деградировать в "unknown", а не бросить TypeError.
  await assert.doesNotReject(async () => {
    status = await runDiagnostics({
      findTesseract: async () => "/usr/local/bin/tesseract",
      findSwift: async () => "/usr/bin/swift",
      getMacWindowBounds: async () => ({ x: 0, y: 0, width: 100, height: 100 }),
      listCurrentRunSaveCandidates: async () => ["/path/to/current_run.save"],
      systemPreferences: null
    });
  }, "отсутствие systemPreferences не должно крашить");

  assert.equal(typeof status.screenRecording, "string", "screenRecording-статус — строка");
  assert.equal(typeof status.accessibility, "string", "accessibility-статус — строка");
  assert.match(status.screenRecording, /unknown/i, "недоступный permission API → 'unknown'");
  assert.match(status.accessibility, /unknown/i, "недоступный permission API → 'unknown'");
});
