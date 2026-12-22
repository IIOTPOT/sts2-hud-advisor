// OBS-03: startup diagnostics collector. Composes the in-repo tool/permission/
// window/save probe seams into one injectable collector that NEVER hard-fails
// (fail-safe philosophy, зеркалит setProcessAliveProbe injectable seam в main.js).
// Любой бросающий/reject-ающий probe деградирует в status-строку, недоступный
// permission API → "unknown" — HUD никогда не падает из-за диагностики.

const GAME_PROCESS_NAME = "Slay the Spire 2";

// Lazy default deps: реальные probes тянутся только при вызове без инъекции, чтобы
// тесты (test/diagnostics.test.js) гоняли с fakes без реальных tools/Electron.
function makeDefaultDeps() {
  const { findTesseract } = require("./ocr");
  const { findSwift } = require("./vision-ocr");
  const { getMacWindowBounds } = require("./window-capture");
  const { listCurrentRunSaveCandidates } = require("./game-save");
  let systemPreferences = null;
  try {
    ({ systemPreferences } = require("electron"));
  } catch {
    // Не в Electron-контексте — permission-проверки деградируют в "unknown".
  }
  return {
    findTesseract,
    findSwift,
    getMacWindowBounds: () => getMacWindowBounds(GAME_PROCESS_NAME),
    listCurrentRunSaveCandidates,
    systemPreferences
  };
}

// Превращает probe, который ИЛИ возвращает path/значение, ИЛИ бросает, в status-строку.
async function probeStatus(probe, okValue, missingValue) {
  if (typeof probe !== "function") return missingValue;
  try {
    await probe();
    return okValue;
  } catch (error) {
    return error?.message ? `${missingValue}: ${error.message}` : missingValue;
  }
}

async function runDiagnostics(deps) {
  const d = deps || makeDefaultDeps();
  const out = {};
  // OCR, окно игры и разрешения есть только на macOS: на других системах важен лишь сейв.
  const macOnly = !deps && process.platform !== "darwin";

  out.tesseract = await probeStatus(d.findTesseract, "ok", "missing");
  out.swift = await probeStatus(d.findSwift, "ok", "missing");
  out.gameWindow = await probeStatus(d.getMacWindowBounds, "visible", "not-visible");

  // Screen Recording: best-effort через systemPreferences.getMediaAccessStatus
  // (electron#36722 — статус может быть устаревшим до перезапуска; никогда не
  // hard-fail). Отсутствие API/контекста → "unknown".
  try {
    const sp = d.systemPreferences;
    if (sp && typeof sp.getMediaAccessStatus === "function") {
      const status = sp.getMediaAccessStatus("screen");
      out.screenRecording = typeof status === "string" && status ? status : "unknown";
    } else {
      out.screenRecording = "unknown";
    }
  } catch {
    out.screenRecording = "unknown";
  }

  // Accessibility: no-prompt проверка (isTrustedAccessibilityClient(false)).
  try {
    const sp = d.systemPreferences;
    if (sp && typeof sp.isTrustedAccessibilityClient === "function") {
      out.accessibility = sp.isTrustedAccessibilityClient(false) ? "trusted" : "not-trusted";
    } else {
      out.accessibility = "unknown";
    }
  } catch {
    out.accessibility = "unknown";
  }

  // Save path: первый mtime-sorted кандидат, иначе "missing" (статус всегда строка).
  try {
    const candidates = (await d.listCurrentRunSaveCandidates?.()) || [];
    const first = Array.isArray(candidates) ? candidates[0] : null;
    const savePath = first && typeof first === "object" ? first.path : first;
    out.savePath = savePath ? String(savePath) : "missing";
  } catch (error) {
    out.savePath = error?.message ? `missing: ${error.message}` : "missing";
  }

  if (macOnly) {
    for (const key of ["tesseract", "swift", "gameWindow", "screenRecording", "accessibility"]) out[key] = "macOS only";
  }
  return out;
}

module.exports = {
  runDiagnostics,
  makeDefaultDeps,
  GAME_PROCESS_NAME
};
