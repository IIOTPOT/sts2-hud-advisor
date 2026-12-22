// Статистика сообщества Spire Codex из офлайн-снимка data/codex-metrics.json.
//
// Снимок собирает scripts/fetch-codex-metrics.js. В рантайме сети нет: модуль
// только читает файл. Если файла нет или в нём нет карты, вызывающий код
// откатывается на прежние приоры (возвращаем null).
//
// Реликвии (getRelicCommunityStats) считаются отдельно: показов выбора у них
// мало (сундук и магазин в «offered» почти не попадают), зато прирост винрейта
// посчитан по сотням тысяч забегов. Поэтому база реликвии опирается в первую
// очередь на lift, а доля взятия добавляется, только когда показов достаточно.
// Для Ancient-реликвий (Neow, Tanx) у Codex ~20 показов и lift смещён (их берут
// на особых экранах): relic-scorer для них оставляет ручные приоры.
//
// Модель базовой силы карты (объяснимая, без подгонки под историю игрока):
// 1. Срез: сначала сильные игроки (a10) этого персонажа, затем все игроки
//    персонажа, затем общие срезы. Берём первый, где у карты достаточно показов.
// 2. Доля взятия усаживается к средней доле взятия в срезе псевдо-наблюдениями:
//    p = (picked + K * p0) / (offered + K). При малой выборке p → p0.
// 3. Прирост винрейта (lift, п.п., уже скорректирован на этаж и силу игрока)
//    центрируется на медиане среза (lift смещён между патчами: новые карты есть
//    только в свежих патчах), ограничивается ±LIFT_CAP и усаживается к нулю:
//    lift * n / (n + K_LIFT); при lift = null (n < 20) — 0.
// 4. База = центр + наклон * (logit(p) - logit(p0)) + вес * lift. Центр выбран
//    так, чтобы медиана совпадала с медианой прежних приоров (~5.8): тогда пороги
//    пропуска и контекстные бонусы сохраняют смысл. Разброс шире прежнего
//    (межквартильный размах ~2 против ~0.8): статистика различает карты лучше
//    эвристик, и это намеренно.

const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { tr } = require("./i18n");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_SNAPSHOT_PATH = path.join(PROJECT_ROOT, "data", "codex-metrics.json");

// Переопределение пути нужно только тестам отката (снимка нет → прежние приоры).
function snapshotPath() {
  return process.env.STS2_CODEX_METRICS_PATH || DEFAULT_SNAPSHOT_PATH;
}

// Минимум показов карты в срезе, чтобы срез считался пригодным.
const MIN_OFFERED_A10 = 300;
const MIN_OFFERED_ALL = 60;
// Псевдо-наблюдения усадки доли взятия к средней по срезу.
const PICK_PRIOR_OFFERS = 100;
// Псевдо-наблюдения усадки lift к нулю.
const LIFT_PRIOR_SEATS = 1000;
// Шкала базы (подобрана под распределение прежних приоров, см. шапку).
const BASE_CENTER = 5.8;
const PICK_SLOPE = 1.6;
const LIFT_WEIGHT = 0.08;
const LIFT_CAP = 10;
const BASE_MIN = 1;
const BASE_MAX = 9.8;
// Ниже этого числа показов в причине HUD помечаем «мало данных».
const LOW_DATA_OFFERED = 200;

let cachedSnapshot;
let cachedMtime = -1;
let cachedPath = null;
const sliceMeanCache = new Map();
const sliceLiftCache = new Map();

function snapshotMtime() {
  try { return fs.statSync(snapshotPath()).mtimeMs; } catch { return 0; }
}

function loadSnapshot() {
  const mtime = snapshotMtime();
  const currentPath = snapshotPath();
  if (cachedSnapshot === undefined || mtime !== cachedMtime || currentPath !== cachedPath) {
    cachedPath = currentPath;
    const raw = mtime ? readJsonSafe(currentPath, { fallback: null, label: "codex-metrics", once: true }) : null;
    cachedSnapshot = raw && Array.isArray(raw.rowFields) ? prepareSnapshot(raw) : null;
    cachedMtime = mtime;
    sliceMeanCache.clear();
    sliceLiftCache.clear();
  }
  return cachedSnapshot;
}

function invalidateCodexCache() {
  cachedSnapshot = undefined;
  cachedMtime = -1;
  sliceMeanCache.clear();
  sliceLiftCache.clear();
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function prepareSnapshot(raw) {
  const fieldIndex = Object.fromEntries(raw.rowFields.map((field, i) => [field, i]));
  const nameToId = {};
  for (const kind of ["cards", "relics"]) {
    nameToId[kind] = new Map();
    for (const [id, info] of Object.entries(raw[kind]?.index || {})) {
      nameToId[kind].set(normalizeName(info?.name), id);
    }
  }
  return { raw, fieldIndex, nameToId };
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

function entityKey(snapshot, kind, input = {}) {
  const prefix = kind === "cards" ? "CARD." : "RELIC.";
  const id = String(input.id || "").replace(prefix, "").trim().toUpperCase();
  if (id && snapshot.raw[kind]?.index?.[id]) return id;
  const byName = snapshot.nameToId[kind].get(normalizeName(input.name));
  return byName || id || null;
}

function rowObject(snapshot, row) {
  const out = {};
  for (const [field, i] of Object.entries(snapshot.fieldIndex)) out[field] = row[i];
  return out;
}

// Средняя доля взятия по срезу, взвешенная показами.
function sliceMeanPickRate(snapshot, kind, sliceKey) {
  const cacheKey = `${kind}|${sliceKey}`;
  if (sliceMeanCache.has(cacheKey)) return sliceMeanCache.get(cacheKey);
  const rows = snapshot.raw[kind]?.slices?.[sliceKey]?.rows || {};
  const iOffered = snapshot.fieldIndex.offered;
  const iPicked = snapshot.fieldIndex.picked;
  let offered = 0;
  let picked = 0;
  for (const row of Object.values(rows)) {
    if (Number(row[iOffered]) > 0) {
      offered += Number(row[iOffered]);
      picked += Number(row[iPicked]) || 0;
    }
  }
  const mean = offered > 0 ? picked / offered : null;
  sliceMeanCache.set(cacheKey, mean);
  return mean;
}

// Медиана lift по срезу (карты с известным lift).
function sliceMedianLift(snapshot, kind, sliceKey) {
  const cacheKey = `${kind}|${sliceKey}`;
  if (sliceLiftCache.has(cacheKey)) return sliceLiftCache.get(cacheKey);
  const rows = snapshot.raw[kind]?.slices?.[sliceKey]?.rows || {};
  const iLift = snapshot.fieldIndex.lift;
  const lifts = Object.values(rows)
    .map((row) => row[iLift])
    .filter((value) => value !== null && Number.isFinite(Number(value)))
    .map(Number)
    .sort((a, b) => a - b);
  const median = lifts.length ? lifts[Math.floor(lifts.length / 2)] : 0;
  sliceLiftCache.set(cacheKey, median);
  return median;
}

function candidateSlices(character) {
  const slices = [];
  if (character) slices.push({ key: `a10:${character}`, min: MIN_OFFERED_A10 });
  if (character) slices.push({ key: `all:${character}`, min: MIN_OFFERED_ALL });
  slices.push({ key: "a10", min: MIN_OFFERED_A10 });
  slices.push({ key: "all", min: 1 });
  return slices;
}

function logit(p) {
  const clamped = Math.min(0.995, Math.max(0.005, p));
  return Math.log(clamped / (1 - clamped));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function lookup(kind, input, character, options) {
  const snapshot = loadSnapshot();
  if (!snapshot) return null;
  const key = entityKey(snapshot, kind, input);
  if (!key) return null;
  const slices = candidateSlices(character);

  for (const slice of slices) {
    const row = snapshot.raw[kind]?.slices?.[slice.key]?.rows?.[key];
    if (!row) continue;
    const stats = rowObject(snapshot, row);
    const offered = Number(stats.offered) || 0;
    if (offered < slice.min) continue;
    const p0 = sliceMeanPickRate(snapshot, kind, slice.key);
    if (p0 === null) continue;
    const liftCenter = sliceMedianLift(snapshot, kind, slice.key);
    return computeBase(stats, { ...options, key, slice: slice.key, p0, liftCenter });
  }
  return null;
}

function computeBase(stats, { key, slice, p0, liftCenter = 0, pickPriorOffers, liftPriorSeats }) {
  const offered = Number(stats.offered) || 0;
  const picked = Number(stats.picked) || 0;
  const shrunkPick = (picked + pickPriorOffers * p0) / (offered + pickPriorOffers);
  const liftN = Number(stats.liftN) || 0;
  const lift = Number.isFinite(Number(stats.lift)) && stats.lift !== null ? Number(stats.lift) : null;
  const relativeLift = lift === null ? 0 : Math.min(LIFT_CAP, Math.max(-LIFT_CAP, lift - liftCenter));
  const shrunkLift = relativeLift * liftN / (liftN + liftPriorSeats);
  const pickTerm = PICK_SLOPE * (logit(shrunkPick) - logit(p0));
  const liftTerm = LIFT_WEIGHT * shrunkLift;
  const base = Math.min(BASE_MAX, Math.max(BASE_MIN, BASE_CENTER + pickTerm + liftTerm));
  return {
    key,
    slice,
    base: round1(base),
    pickRate: stats.pickRate,
    lift,
    liftN,
    offered,
    winRate: stats.winRate,
    shrunkPickRate: round1(shrunkPick * 100),
    sliceMeanPickRate: round1(p0 * 100),
    pickTerm: round1(pickTerm),
    liftTerm: round1(liftTerm)
  };
}

// Сила карты по статистике сообщества для персонажа или null (→ откат на приоры).
function getCardCommunityStats(card = {}, characterInput = null) {
  return lookup("cards", card, normalizeCharacter(characterInput), {
    pickPriorOffers: PICK_PRIOR_OFFERS,
    liftPriorSeats: LIFT_PRIOR_SEATS
  });
}

function formatSignedPercent(value) {
  const rounded = Math.round(value);
  if (rounded === 0) return "±0%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}%`;
}

// Короткая причина для HUD: «берут в 68%, винрейт +3%».
function formatCommunityReason(stats) {
  if (!stats) return null;
  const parts = [];
  if (Number.isFinite(Number(stats.pickRate)) && stats.pickRate !== null) {
    parts.push(tr("community.picked2", { pickRate: Math.round(Number(stats.pickRate)) }));
  }
  if (stats.lift !== null && Number.isFinite(Number(stats.lift))) {
    parts.push(tr("community.winRate", { formatSignedPercent: formatSignedPercent(Number(stats.lift)) }));
  }
  if (!parts.length) return null;
  const lowData = Number(stats.offered) < LOW_DATA_OFFERED ? tr("community.lowData") : "";
  return `${parts.join(", ")}${lowData}`;
}

// --- Реликвии ---
// Срез пригоден, если lift посчитан хотя бы по стольким забегам.
const RELIC_MIN_LIFT_N_A10 = 3000;
const RELIC_MIN_LIFT_N_ALL = 1000;
// Долю взятия учитываем, только если реликвию предлагали на выбор хотя бы столько раз.
const RELIC_MIN_OFFERED = 40;
const RELIC_PICK_PRIOR_OFFERS = 60;
const RELIC_LIFT_PRIOR_SEATS = 2000;
// Шкала: медиана ≈ медиане ручных приоров реликвий (6). Межквартильный размах lift
// у реликвий ~4 п.п., вес 0.4 даёт ~1.5 балла; доля взятия добавляет ещё ~1.
const RELIC_BASE_CENTER = 6;
const RELIC_PICK_SLOPE = 1.2;
const RELIC_LIFT_WEIGHT = 0.4;
const RELIC_LIFT_CAP = 10;
// Ниже этого числа забегов с реликвией помечаем «мало данных».
const RELIC_LOW_DATA_LIFT_N = 5000;

function relicCandidateSlices(character) {
  const slices = [];
  if (character) slices.push({ key: `a10:${character}`, min: RELIC_MIN_LIFT_N_A10 });
  if (character) slices.push({ key: `all:${character}`, min: RELIC_MIN_LIFT_N_ALL });
  slices.push({ key: "a10", min: RELIC_MIN_LIFT_N_A10 });
  slices.push({ key: "all", min: RELIC_MIN_LIFT_N_ALL });
  return slices;
}

// Сила реликвии по статистике сообщества или null (→ ручные приоры / нейтрально).
// rarity — из индекса Codex: вызывающий код решает, доверять ли Ancient-реликвиям.
function getRelicCommunityStats(relic = {}, characterInput = null) {
  const snapshot = loadSnapshot();
  if (!snapshot) return null;
  const key = entityKey(snapshot, "relics", relic);
  if (!key) return null;
  const info = snapshot.raw.relics?.index?.[key] || {};
  for (const slice of relicCandidateSlices(normalizeCharacter(characterInput))) {
    const row = snapshot.raw.relics?.slices?.[slice.key]?.rows?.[key];
    if (!row) continue;
    const stats = rowObject(snapshot, row);
    const liftN = Number(stats.liftN) || 0;
    const lift = stats.lift !== null && Number.isFinite(Number(stats.lift)) ? Number(stats.lift) : null;
    if (lift === null || liftN < slice.min) continue;
    const offered = Number(stats.offered) || 0;
    const picked = Number(stats.picked) || 0;
    const liftCenter = sliceMedianLift(snapshot, "relics", slice.key);
    const relativeLift = Math.min(RELIC_LIFT_CAP, Math.max(-RELIC_LIFT_CAP, lift - liftCenter));
    const shrunkLift = relativeLift * liftN / (liftN + RELIC_LIFT_PRIOR_SEATS);
    let pickTerm = 0;
    let shrunkPick = null;
    const p0 = sliceMeanPickRate(snapshot, "relics", slice.key);
    if (offered >= RELIC_MIN_OFFERED && p0 !== null) {
      shrunkPick = (picked + RELIC_PICK_PRIOR_OFFERS * p0) / (offered + RELIC_PICK_PRIOR_OFFERS);
      pickTerm = RELIC_PICK_SLOPE * (logit(shrunkPick) - logit(p0));
    }
    const liftTerm = RELIC_LIFT_WEIGHT * shrunkLift;
    const base = Math.min(BASE_MAX, Math.max(BASE_MIN, RELIC_BASE_CENTER + pickTerm + liftTerm));
    return {
      key,
      slice: slice.key,
      rarity: info.rarity || null,
      base: round1(base),
      pickRate: offered >= RELIC_MIN_OFFERED ? stats.pickRate : null,
      offered,
      lift,
      liftN,
      relativeLift: round1(relativeLift),
      winRate: stats.winRate,
      shrunkPickRate: shrunkPick === null ? null : round1(shrunkPick * 100),
      pickTerm: round1(pickTerm),
      liftTerm: round1(liftTerm)
    };
  }
  return null;
}

// Причина для HUD: «берут в 45%, винрейт +2% к средней» (lift относительно медианы
// реликвий: сам факт владения любой реликвией коррелирует с победой).
function formatRelicCommunityReason(stats) {
  if (!stats) return null;
  const parts = [];
  if (stats.pickRate !== null && Number.isFinite(Number(stats.pickRate))) {
    parts.push(tr("community.picked2", { pickRate: Math.round(Number(stats.pickRate)) }));
  }
  if (Number.isFinite(Number(stats.relativeLift))) {
    parts.push(tr("community.winRateVsAverage", { formatSignedPercent: formatSignedPercent(Number(stats.relativeLift)) }));
  }
  if (!parts.length) return null;
  const lowData = Number(stats.liftN) < RELIC_LOW_DATA_LIFT_N ? tr("community.lowData") : "";
  return `${parts.join(", ")}${lowData}`;
}

function getSnapshotInfo() {
  const snapshot = loadSnapshot();
  if (!snapshot) return null;
  return { fetchedAt: snapshot.raw.fetchedAt, dataThrough: snapshot.raw.dataThrough };
}

module.exports = {
  formatCommunityReason,
  formatRelicCommunityReason,
  getCardCommunityStats,
  getRelicCommunityStats,
  getSnapshotInfo,
  computeCommunityBase: computeBase,
  invalidateCodexCache,
  normalizeCharacter
};
