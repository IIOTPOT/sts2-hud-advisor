const path = require("node:path");
const { atomicWriteFileSync } = require("./run-state");
const { readJsonSafe } = require("./safe-json");
const { DEFAULT_LANGUAGE, LANGUAGES } = require("./i18n");

// OBS-04: локальный gitignored файл пользовательских настроек (НЕ .planning/config.json).
// Зеркалит run-state STATE_PATH idiom; персистится через тот же exported
// atomicWriteFileSync (temp+fsync+rename — без частичной записи) и читается через
// общий readJsonSafe (fallback к defaults без throw на missing/corrupt).
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const SETTINGS_PATH = path.join(PROJECT_ROOT, "settings.json");

// telemetry.enabled по умолчанию false — privacy default A2 / OBS-01.
const DEFAULT_SETTINGS = {
  // HUD: opacity — плотность тёмной подложки карточки (под ней системное размытие), scale —
  // масштаб всего HUD, position — место относительно окна игры, offsetX/offsetY — сдвиг от
  // этого места в точках, compact — короткая карточка (подробная — Ctrl+Option+C).
  // displayId — монитор HUD там, где слежения за окном игры нет (не macOS); null — основной.
  // width/height — потолок окна (сама карточка по содержимому).
  // eco — экономный режим без системного размытия (фон карточки плотнее): "off" — никогда,
  // "on" — всегда, "battery" — только при работе от батареи (переключается сам).
  overlay: {
    width: 440,
    height: 600,
    opacity: 0.6,
    scale: 1,
    position: "left",
    offsetX: 0,
    offsetY: 0,
    displayId: null,
    compact: true,
    eco: "off"
  },
  // Язык подсказок: "en" или "ru" (Ctrl+Option+L переключает в HUD).
  language: DEFAULT_LANGUAGE,
  toolPaths: { tesseract: null, swift: null },
  telemetry: { enabled: false }
};

// Sane min/max для геометрии оверлея (зеркалит positionOverlay Math.min/max idiom).
const MIN_WIDTH = 300;
const MAX_WIDTH = 1200;
const MIN_HEIGHT = 170;
const MAX_HEIGHT = 900;
const MIN_OPACITY = 0.1;
const MAX_OPACITY = 1.0;
const MIN_SCALE = 0.7;
const MAX_SCALE = 1.6;
const MAX_OFFSET = 2000;
// Места HUD относительно окна игры (см. src/advisor/hud-layout.js).
const OVERLAY_POSITIONS = ["left", "top-center", "top-right"];
const ECO_MODES = ["off", "on", "battery"];

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampOpacity(value) {
  return clampNumber(value, MIN_OPACITY, MAX_OPACITY, DEFAULT_SETTINGS.overlay.opacity);
}

function clampScale(value) {
  return Math.round(clampNumber(value, MIN_SCALE, MAX_SCALE, DEFAULT_SETTINGS.overlay.scale) * 100) / 100;
}

function clampGeometry(overlay = {}) {
  const defaults = DEFAULT_SETTINGS.overlay;
  return {
    width: clampNumber(overlay.width, MIN_WIDTH, MAX_WIDTH, defaults.width),
    height: clampNumber(overlay.height, MIN_HEIGHT, MAX_HEIGHT, defaults.height),
    opacity: clampOpacity(overlay.opacity),
    scale: clampScale(overlay.scale),
    position: OVERLAY_POSITIONS.includes(overlay.position) ? overlay.position : defaults.position,
    offsetX: Math.round(clampNumber(overlay.offsetX, -MAX_OFFSET, MAX_OFFSET, defaults.offsetX)),
    offsetY: Math.round(clampNumber(overlay.offsetY, -MAX_OFFSET, MAX_OFFSET, defaults.offsetY)),
    displayId: Number.isSafeInteger(overlay.displayId) ? overlay.displayId : defaults.displayId,
    compact: typeof overlay.compact === "boolean" ? overlay.compact : defaults.compact,
    eco: ECO_MODES.includes(overlay.eco) ? overlay.eco : defaults.eco
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Deep-merge nested overlay/toolPaths/telemetry так, чтобы частичный файл не ронял
// дефолтные sub-keys; верхний уровень — shallow поверх defaults.
function mergeWithDefaults(fileValue) {
  const file = isPlainObject(fileValue) ? fileValue : {};
  return {
    overlay: { ...DEFAULT_SETTINGS.overlay, ...(isPlainObject(file.overlay) ? file.overlay : {}) },
    language: typeof file.language === "string" ? file.language : DEFAULT_SETTINGS.language,
    toolPaths: { ...DEFAULT_SETTINGS.toolPaths, ...(isPlainObject(file.toolPaths) ? file.toolPaths : {}) },
    telemetry: { ...DEFAULT_SETTINGS.telemetry, ...(isPlainObject(file.telemetry) ? file.telemetry : {}) }
  };
}

// Нормализует + зажимает merged настройки в каноничную форму (применяется на load и
// перед save, чтобы round-trip был симметричен и значения всегда в допустимом диапазоне).
function normalize(merged) {
  const geometry = clampGeometry(merged.overlay);
  return {
    overlay: geometry,
    language: LANGUAGES.includes(merged.language) ? merged.language : DEFAULT_SETTINGS.language,
    toolPaths: {
      tesseract: merged.toolPaths.tesseract ?? null,
      swift: merged.toolPaths.swift ?? null
    },
    telemetry: { enabled: merged.telemetry.enabled === true }
  };
}

function loadSettings(options = {}) {
  const settingsPath = options.settingsPath || SETTINGS_PATH;
  const fileValue = readJsonSafe(settingsPath, { fallback: null, label: "settings", once: true });
  return normalize(mergeWithDefaults(fileValue));
}

function saveSettings(value, options = {}) {
  const settingsPath = options.settingsPath || SETTINGS_PATH;
  const merged = normalize(mergeWithDefaults(value));
  atomicWriteFileSync(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
  return merged;
}

// Частичное изменение (форма настроек знает не все поля): остальное остаётся как в файле.
function updateSettings(patch, options = {}) {
  const current = loadSettings(options);
  const next = isPlainObject(patch) ? patch : {};
  const section = (key) => ({ ...current[key], ...(isPlainObject(next[key]) ? next[key] : {}) });
  return saveSettings({
    ...current,
    ...next,
    overlay: section("overlay"),
    toolPaths: section("toolPaths"),
    telemetry: section("telemetry")
  }, options);
}

module.exports = {
  loadSettings,
  saveSettings,
  updateSettings,
  DEFAULT_SETTINGS,
  SETTINGS_PATH,
  clampOpacity,
  clampScale,
  clampGeometry,
  OVERLAY_POSITIONS
};
