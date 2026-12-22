const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Phase 7 — Wave 0 red-allowed settings scaffold (OBS-04 + OBS-01 privacy default).
// Зеркалит round-trip/atomic-write паттерны atomic-write.test.js + safe-json.test.js.
// Все substantive-ассерты за presence-guard'ом: до приземления src/advisor/settings.js
// (Wave 1/2) — self-skip, чтобы node --check и npm test были зелёными СЕЙЧАС.
//
// Контракт (Wave 1/2): src/advisor/settings.js экспортирует
//   loadSettings({ settingsPath })  → объект (или defaults при missing/corrupt, без throw)
//   saveSettings(settings, { settingsPath }) → атомарная запись (run-state atomicWriteFileSync seam)
//   defaults: telemetry.enabled === false (OBS-01 privacy default A2), overlay-геометрия
//             (width/height/opacity), language, toolPaths.tesseract/swift
//   clamp-хелперы держат opacity/geometry в диапазоне.
//
// Русские комментарии (CLAUDE.md).

function loadSettingsModule() {
  try {
    const mod = require("../src/advisor/settings");
    if (mod && typeof mod.loadSettings === "function" && typeof mod.saveSettings === "function") {
      return mod;
    }
  } catch {
    // Модуль ещё не создан (Wave 1/2) — Wave 0 self-skip.
  }
  return null;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sts2-settings-"));
}

test("OBS-04/OBS-01: defaults включают telemetry.enabled === false (privacy default A2)", () => {
  const settings = loadSettingsModule();
  if (!settings) {
    assert.ok(true, "settings seam not yet created — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  try {
    const missing = path.join(dir, "settings.json");
    const loaded = settings.loadSettings({ settingsPath: missing });

    assert.ok(loaded && typeof loaded === "object", "loadSettings возвращает объект");
    assert.ok(loaded.telemetry && typeof loaded.telemetry === "object", "telemetry-блок присутствует");
    assert.equal(loaded.telemetry.enabled, false, "telemetry.enabled по умолчанию false (OBS-01 privacy default A2)");

    // Overlay-геометрия + язык + tool-пути присутствуют в defaults.
    assert.ok(loaded.overlay && typeof loaded.overlay === "object", "overlay-блок присутствует");
    assert.equal(typeof loaded.overlay.width, "number", "overlay.width — число");
    assert.equal(typeof loaded.overlay.height, "number", "overlay.height — число");
    assert.equal(typeof loaded.overlay.opacity, "number", "overlay.opacity — число");
    assert.equal(typeof loaded.language, "string", "language — строка");
    assert.ok(loaded.toolPaths && typeof loaded.toolPaths === "object", "toolPaths-блок присутствует");
    assert.ok("tesseract" in loaded.toolPaths, "toolPaths.tesseract присутствует");
    assert.ok("swift" in loaded.toolPaths, "toolPaths.swift присутствует");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OBS-04: save → reload round-trip симметричен (deepEqual)", () => {
  const settings = loadSettingsModule();
  if (!settings) {
    assert.ok(true, "settings seam not yet created — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  try {
    const settingsPath = path.join(dir, "settings.json");
    const base = settings.loadSettings({ settingsPath });

    const mutated = {
      ...base,
      language: "en",
      telemetry: { ...base.telemetry, enabled: true },
      overlay: { ...base.overlay, opacity: 0.8 }
    };

    settings.saveSettings(mutated, { settingsPath });
    const reloaded = settings.loadSettings({ settingsPath });

    assert.deepEqual(reloaded, mutated, "reload === сохранённый объект (round-trip симметрия)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OBS-04: битый/отсутствующий settings-файл откатывается к defaults без throw", () => {
  const settings = loadSettingsModule();
  if (!settings) {
    assert.ok(true, "settings seam not yet created — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const realError = console.error;
  try {
    console.error = () => {};
    const corrupt = path.join(dir, "settings.json");
    fs.writeFileSync(corrupt, "{not valid json");

    let loaded;
    assert.doesNotThrow(() => {
      loaded = settings.loadSettings({ settingsPath: corrupt });
    }, "битый файл не должен бросать (fallback к defaults)");

    assert.ok(loaded && typeof loaded === "object", "fallback вернул объект defaults");
    assert.equal(loaded.telemetry.enabled, false, "fallback сохраняет privacy default OFF");
  } finally {
    console.error = realError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OBS-04: opacity/geometry clamp-хелперы держат значения в диапазоне", () => {
  const settings = loadSettingsModule();
  if (!settings) {
    assert.ok(true, "settings clamp seam not yet created — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  try {
    const settingsPath = path.join(dir, "settings.json");
    const base = settings.loadSettings({ settingsPath });

    // Out-of-range opacity (>1) и отрицательная геометрия → clamp в допустимый диапазон.
    const outOfRange = {
      ...base,
      overlay: { ...base.overlay, opacity: 5, width: -100, height: 0 }
    };
    settings.saveSettings(outOfRange, { settingsPath });
    const reloaded = settings.loadSettings({ settingsPath });

    assert.ok(reloaded.overlay.opacity >= 0 && reloaded.overlay.opacity <= 1, "opacity зажат в [0,1]");
    assert.ok(reloaded.overlay.width > 0, "width зажат в положительный диапазон");
    assert.ok(reloaded.overlay.height > 0, "height зажат в положительный диапазон");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("настройки: форма панели не сбрасывает место, масштаб, вид и экономный режим", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-settings-"));
  try {
    const settingsPath = path.join(dir, "settings.json");
    const { saveSettings, updateSettings, loadSettings } = require("../src/advisor/settings");
    const kept = { scale: 1.3, position: "top-right", offsetX: 40, offsetY: -10, displayId: 3, compact: false, eco: "battery" };
    saveSettings({ overlay: kept, language: "ru", toolPaths: { swift: "/x/swift" } }, { settingsPath });
    // Ровно те поля, которые шлёт src/renderer/panel.js.
    updateSettings({ overlay: { width: 500, height: 640, opacity: 0.8 }, language: "en", toolPaths: { tesseract: null, swift: null }, telemetry: { enabled: false } }, { settingsPath });
    const after = loadSettings({ settingsPath });
    assert.deepEqual(after.overlay, { ...kept, width: 500, height: 640, opacity: 0.8 });
    assert.equal(after.language, "en");
    assert.equal(after.toolPaths.swift, null, "an emptied field is cleared");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
