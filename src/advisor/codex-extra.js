// Дополнительная статистика сообщества Spire Codex из офлайн-снимка
// data/codex-extra-metrics.json (собирает scripts/fetch-codex-extra.js):
// события (варианты), костры (действия), улучшения карт у костра, зелья.
//
// В рантайме сети нет: модуль только читает файл. Нет файла или нет строки — функции
// возвращают null, и совет откатывается на прежние правила.
//
// Срезы: сначала сильные игроки (a10), затем все. Для улучшений и зелий — сначала срез
// персонажа, затем общий. Берём первый срез, где выборка достаточна (MIN_* ниже).

const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_PATH = path.join(PROJECT_ROOT, "data", "codex-extra-metrics.json");

// Минимум выборов события (сумма по вариантам), чтобы срез события считался пригодным.
const MIN_EVENT_CHOSEN = 300;
// Минимум улучшений карты в срезе.
const MIN_UPGRADE_PICKS = 40;
// Минимум забегов с зельем в срезе.
const MIN_POTION_SEATS = 500;

function snapshotPath() {
  return process.env.STS2_CODEX_EXTRA_PATH || DEFAULT_PATH;
}

let cached;
let cachedMtime = -1;
let cachedPath = null;
const medianCache = new Map();

function mtime(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

function loadExtra() {
  const file = snapshotPath();
  const m = mtime(file);
  if (cached === undefined || m !== cachedMtime || file !== cachedPath) {
    cachedPath = file;
    cachedMtime = m;
    const raw = m ? readJsonSafe(file, { fallback: null, label: "codex-extra", once: true }) : null;
    cached = raw && raw.fields ? raw : null;
    medianCache.clear();
  }
  return cached;
}

function invalidateCodexExtraCache() {
  cached = undefined;
  cachedMtime = -1;
  medianCache.clear();
}

function rowObject(fields, row) {
  if (!Array.isArray(row)) return null;
  const out = {};
  fields.forEach((field, i) => { out[field] = Number.isFinite(row[i]) ? row[i] : null; });
  return out;
}

// "CHARACTER.IRONCLAD", "The Ironclad", "Ironclad" → "IRONCLAD".
function normalizeCharacter(value) {
  const text = String(value || "")
    .replace(/^CHARACTER\./i, "")
    .replace(/^the\s+/i, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  return text || null;
}

function bareId(id, prefix) {
  return String(id || "").replace(new RegExp(`^${prefix}\\.`), "").trim().toUpperCase();
}

// Последний сегмент ключа варианта: "THIS_OR_THAT.pages.INITIAL.options.ORNATE" → "ORNATE".
// Codex хранит вариант именно так (проверено по декомпиляции v0.111.1: ключи вариантов
// собираются как "<EVENT>.pages.<PAGE>.options.<OPTION>").
function optionIdFromKey(key) {
  return String(key || "").split(".").pop().trim().toUpperCase() || null;
}

// Статистика события: { bracket, total, options: { OPTION: {chosen, share, winRate, lift} } }.
function getEventStats(eventId) {
  const snap = loadExtra();
  if (!snap) return null;
  const id = bareId(eventId, "EVENT");
  for (const bracket of ["a10", "all"]) {
    const rows = snap.events?.[bracket]?.[id];
    if (!rows) continue;
    const options = {};
    let total = 0;
    for (const [option, row] of Object.entries(rows)) {
      const stats = rowObject(snap.fields.events, row);
      if (!stats) continue;
      options[option] = stats;
      total += stats.chosen || 0;
    }
    if (total >= MIN_EVENT_CHOSEN) return { bracket, total, options };
  }
  return null;
}

// Действия у костра для среза: { HEAL: {chosen, share, winRate, lift, lowHpShare}, ... }.
function getCampfireStats(bracket = "a10") {
  const snap = loadExtra();
  if (!snap) return null;
  for (const b of [bracket, "all"]) {
    const rows = snap.campfires?.[b];
    if (!rows) continue;
    const out = {};
    for (const [choice, row] of Object.entries(rows)) out[choice] = rowObject(snap.fields.campfires, row);
    return { bracket: b, choices: out };
  }
  return null;
}

function sliceOrder(character) {
  const c = normalizeCharacter(character);
  return c ? [`a10:${c}`, `all:${c}`, "a10", "all"] : ["a10", "all"];
}

function sliceMedian(kind, key, fieldIndex) {
  const cacheKey = `${kind}|${key}|${fieldIndex}`;
  if (medianCache.has(cacheKey)) return medianCache.get(cacheKey);
  const rows = Object.values(loadExtra()?.[kind]?.[key] || {});
  const values = rows.map((row) => row?.[fieldIndex]).filter(Number.isFinite).sort((a, b) => a - b);
  const median = values.length ? values[Math.floor(values.length / 2)] : null;
  medianCache.set(cacheKey, median);
  return median;
}

// Upgrade Elo карты: { elo, picks, winRate, slice, median } — median — медиана Elo среза
// (центр для усадки при малой выборке).
function getUpgradeStats(cardId, character) {
  const snap = loadExtra();
  if (!snap) return null;
  const id = bareId(cardId, "CARD");
  for (const slice of sliceOrder(character)) {
    const stats = rowObject(snap.fields.upgrades, snap.upgrades?.[slice]?.[id]);
    if (stats && Number.isFinite(stats.elo) && (stats.picks || 0) >= MIN_UPGRADE_PICKS) {
      return { ...stats, slice, median: sliceMedian("upgrades", slice, 0) };
    }
  }
  return null;
}

// Медиана Upgrade Elo для персонажа (для карт без статистики).
function getUpgradeMedian(character) {
  const snap = loadExtra();
  if (!snap) return null;
  for (const slice of sliceOrder(character)) {
    if (snap.upgrades?.[slice]) return sliceMedian("upgrades", slice, 0);
  }
  return null;
}

// Зелье: { score, winRate, lift, liftN, picks, useRate, holdRate, slice, medianScore }.
function getPotionStats(potionId, character) {
  const snap = loadExtra();
  if (!snap) return null;
  const id = bareId(potionId, "POTION");
  for (const slice of sliceOrder(character)) {
    const stats = rowObject(snap.fields.potions, snap.potions?.[slice]?.[id]);
    if (stats && Number.isFinite(stats.score) && (stats.liftN || stats.picks || 0) >= MIN_POTION_SEATS) {
      return { ...stats, slice, medianScore: sliceMedian("potions", slice, 0) };
    }
  }
  return null;
}

function getExtraInfo() {
  const snap = loadExtra();
  return snap ? { fetchedAt: snap.fetchedAt, dataThrough: snap.dataThrough } : null;
}

module.exports = {
  getCampfireStats,
  getEventStats,
  getExtraInfo,
  getPotionStats,
  getUpgradeMedian,
  getUpgradeStats,
  invalidateCodexExtraCache,
  normalizeCharacter,
  optionIdFromKey
};
