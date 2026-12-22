"use strict";

// Контекстная статистика выбора карт «что берут игроки с похожей колодой» из
// офлайн-таблиц data/codex-context.json (собирает scripts/build-codex-context.js
// по выгрузке забегов Spire Codex). В рантайме сети нет: модуль только читает
// файл. Нет файла, персонажа или карты в таблицах — возвращаем null, и
// reward-scorer откатывается на свои ручные правила.
//
// Модель (объяснимая, в единицах логита доли взятия):
// 1. Срез: сильные игроки (a10) персонажа, если карту там показывали достаточно,
//    иначе все игроки персонажа. Пары и клетки берутся из того же среза.
// 2. Поправка акта и размера колоды: logit(доля в клетке) − logit(общая доля
//    карты); доля в клетке уже усажена к общей при сборке-модели (CELL_PRIOR).
// 3. Поправка колоды: для каждого признака (карта/реликвия в колоде) из таблицы
//    пар — Δ = logit(взяли при признаке, усажено к ожидаемому) − logit(ожидаемое),
//    где ожидаемое учитывает акт и размер колоды. Признаки коррелируют (синергии
//    ходят пакетами), поэтому не суммируем всё: берём сильнейший плюс и
//    сильнейший минус.
// 4. Каждую часть и итог ограничиваем, чтобы один шумный признак не переворачивал
//    совет; в баллы оценщика переводим тем же наклоном, что codex-metrics
//    (1.6 балла = 1 логит).

const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { titleFromGameId } = require("./game-save");
const { tr } = require("./i18n");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_PATH = path.join(PROJECT_ROOT, "data", "codex-context.json");

function tablePath() {
  return process.env.STS2_CODEX_CONTEXT_PATH || DEFAULT_PATH;
}

// Минимум показов карты в срезе (a10 персонажа / все игроки персонажа).
const MIN_CARD_OFFERED = { a10: 300, all: 150 };
// Усадка клетки «акт × размер колоды» к общей доле карты (псевдо-показы).
const CELL_PRIOR_OFFERS = 50;
// Усадка пары к ожидаемой доле взятия (псевдо-показы).
const PAIR_PRIOR_OFFERS = 100;
// Ограничения поправок, логиты.
const ACT_CAP = 1.0;
const PAIR_CAP = 0.8;
const TOTAL_CAP = 1.2;
// Баллов оценщика на единицу логита (PICK_SLOPE в codex-metrics.js; держать равными).
const SCORE_PER_LOGIT = 1.6;
// Причина в HUD: только заметный эффект с разницей хотя бы в столько п.п.
const REASON_MIN_EFFECT = 0.35;
const REASON_MIN_GAP = 0.08;
const ACT_REASON_MIN_EFFECT = 0.5;

let cached;
let cachedMtime = -1;
let cachedPath = null;

function invalidateCodexContextCache() {
  cached = undefined;
  cachedMtime = -1;
  cachedPath = null;
  checkedAt = 0;
}

function normalizeName(name) {
  return String(name || "").replace(/\++$/, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeCharacter(value) {
  const text = String(value || "")
    .replace(/^CHARACTER\./i, "")
    .replace(/^the\s+/i, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  return text || null;
}

function prepare(raw) {
  // Индекс «отображаемое имя → ключ» для колоды и реликвий из состояния забега.
  const cardKeys = new Set();
  const relicKeys = new Set();
  for (const tier of Object.values(raw.tiers || {})) {
    for (const stats of Object.values(tier || {})) {
      for (const key of Object.keys(stats.cards || {})) cardKeys.add(key);
      for (const features of Object.values(stats.pairs || {})) {
        for (const feature of Object.keys(features)) {
          if (feature.startsWith("C:")) cardKeys.add(feature.slice(2));
          else if (feature.startsWith("R:")) relicKeys.add(feature.slice(2));
        }
      }
    }
  }
  const index = (keys, prefix) => {
    const map = new Map();
    for (const key of keys) {
      map.set(normalizeName(key.replace(/_/g, " ")), key);
      const title = normalizeName(titleFromGameId(`${prefix}.${key}`));
      if (title && !map.has(title)) map.set(title, key);
    }
    return map;
  };
  const buckets = Array.isArray(raw.layout?.deckBuckets) ? raw.layout.deckBuckets : [13, 18, 24];
  return { raw, buckets, acts: Number(raw.layout?.acts) || 3, cardIndex: index(cardKeys, "CARD"), relicIndex: index(relicKeys, "RELIC") };
}

// Файл проверяем на изменение не чаще раза в секунду: оценщик зовёт модуль на
// каждую карту, а stat на каждый вызов заметен при пакетной калибровке.
const RECHECK_MS = 1000;
let checkedAt = 0;

function loadTables() {
  const currentPath = tablePath();
  const now = Date.now();
  if (cached !== undefined && currentPath === cachedPath && now - checkedAt < RECHECK_MS) return cached;
  checkedAt = now;
  let mtime = 0;
  try { mtime = fs.statSync(currentPath).mtimeMs; } catch { mtime = 0; }
  if (cached === undefined || mtime !== cachedMtime || currentPath !== cachedPath) {
    cachedPath = currentPath;
    cachedMtime = mtime;
    const raw = mtime ? readJsonSafe(currentPath, { fallback: null, label: "codex-context", once: true }) : null;
    cached = raw && raw.tiers ? prepare(raw) : null;
  }
  return cached;
}

function logit(p) {
  const c = Math.min(0.995, Math.max(0.005, p));
  return Math.log(c / (1 - c));
}

function clamp(value, cap) {
  return Math.min(cap, Math.max(-cap, value));
}

function round(value, digits = 3) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function deckBucket(size, buckets) {
  let i = 0;
  while (i < buckets.length && size > buckets[i]) i += 1;
  return i;
}

const BUCKET_LABELS = ["community.upTo13Cards", "community.n1418Cards", "community.n1924Cards", "community.n25Cards"];

function bucketLabel(bucket) {
  const key = BUCKET_LABELS[bucket];
  return key ? tr(key) : "";
}

function resolveCardKey(tables, card = {}) {
  const fromId = String(card.id || "").replace(/^CARD\./, "").trim().toUpperCase();
  if (fromId && /^[A-Z0-9_]+$/.test(fromId)) return fromId;
  return tables.cardIndex.get(normalizeName(card.name)) || null;
}

function stateFeatures(tables, state = {}) {
  const features = new Set();
  for (const name of Array.isArray(state.deck) ? state.deck : []) {
    const key = tables.cardIndex.get(normalizeName(name));
    if (key && !/^(STRIKE|DEFEND)_/.test(key)) features.add(`C:${key}`);
  }
  for (const name of Array.isArray(state.relics) ? state.relics : []) {
    const key = tables.relicIndex.get(normalizeName(name));
    if (key) features.add(`R:${key}`);
  }
  return features;
}

function actOf(state = {}) {
  const act = Number(state.act);
  if (Number.isFinite(act) && act > 0) return act;
  const floor = Number(state.floor);
  return Number.isFinite(floor) && floor > 0 ? Math.max(1, Math.ceil(floor / 16)) : 1;
}

function pickSlice(tables, character, key) {
  for (const tier of ["a10", "all"]) {
    const stats = tables.raw.tiers?.[tier]?.[character];
    const row = stats?.cards?.[key];
    if (row && Number(row[0]) >= MIN_CARD_OFFERED[tier]) return { tier, stats, row };
  }
  return null;
}

// getCardContext — контекстная поправка карты для текущего забега или null.
function getCardContext(card = {}, state = {}) {
  const tables = loadTables();
  if (!tables) return null;
  const character = normalizeCharacter(state.character || state.characterId);
  if (!character) return null;
  const key = resolveCardKey(tables, card);
  if (!key) return null;
  const slice = pickSlice(tables, character, key);
  if (!slice) return null;

  const [offered, picked, , cells] = slice.row;
  const overall = picked / offered;
  const act = Math.min(tables.acts, actOf(state));
  const deckSize = Array.isArray(state.deck) ? state.deck.length : 0;
  const bucket = deckBucket(deckSize, tables.buckets);
  const cell = (act - 1) * (tables.buckets.length + 1) + bucket;
  const cellOffered = Number(cells?.[cell * 2]) || 0;
  const cellPicked = Number(cells?.[cell * 2 + 1]) || 0;
  const cellRate = (cellPicked + CELL_PRIOR_OFFERS * overall) / (cellOffered + CELL_PRIOR_OFFERS);
  const actDelta = clamp(logit(cellRate) - logit(overall), ACT_CAP);

  const features = [];
  // STS2_CONTEXT_PAIRS=0 — без парных поправок (только для проверок).
  const pairs = process.env.STS2_CONTEXT_PAIRS === "0" ? {} : slice.stats.pairs?.[key] || {};
  for (const feature of stateFeatures(tables, state)) {
    const row = pairs[feature];
    if (!row) continue;
    const [o, p, expected, won] = row;
    if (!(o > 0)) continue;
    const pExp = expected / o;
    const pObs = (p + PAIR_PRIOR_OFFERS * pExp) / (o + PAIR_PRIOR_OFFERS);
    features.push({
      feature,
      kind: feature.startsWith("R:") ? "relic" : "card",
      key: feature.slice(2),
      offered: o,
      picked: p,
      pickRate: round(pObs),
      expectedRate: round(pExp),
      winRateWhenPicked: p > 0 ? round(won / p) : null,
      delta: round(logit(pObs) - logit(pExp))
    });
  }
  features.sort((a, b) => b.delta - a.delta || (a.feature < b.feature ? -1 : 1));
  const strongestPlus = features.length && features[0].delta > 0 ? features[0] : null;
  const strongestMinus = features.length && features[features.length - 1].delta < 0 ? features[features.length - 1] : null;
  const pairDelta = clamp((strongestPlus?.delta || 0) + (strongestMinus?.delta || 0), PAIR_CAP);
  const totalDelta = clamp(actDelta + pairDelta, TOTAL_CAP);
  // Доля акта в итоге (после общего ограничения) — модель пропуска вычитает её,
  // потому что доля взятия клетки уже учитывает акт и размер колоды.
  const rawSum = actDelta + pairDelta;
  const actShare = actDelta * (rawSum === 0 ? 1 : totalDelta / rawSum);

  return {
    key,
    character,
    tier: slice.tier,
    act,
    bucket,
    offered,
    overallRate: round(overall),
    cellOffered,
    cellRate: round(cellRate),
    actDelta: round(actDelta),
    pairDelta: round(pairDelta),
    totalDelta: round(totalDelta),
    scoreAdjust: Math.round(totalDelta * SCORE_PER_LOGIT * 10) / 10,
    actScore: Math.round(actShare * SCORE_PER_LOGIT * 10) / 10,
    strongestPlus,
    strongestMinus,
    featureCount: features.length
  };
}

function pct(rate) {
  return `${Math.round(rate * 100)}%`;
}

function featureName(feature) {
  return titleFromGameId(`${feature.kind === "relic" ? "RELIC" : "CARD"}.${feature.key}`);
}

function featureReason(feature) {
  if (!feature || Math.abs(feature.delta) < REASON_MIN_EFFECT) return null;
  if (Math.abs(feature.pickRate - feature.expectedRate) < REASON_MIN_GAP) return null;
  const name = featureName(feature);
  const lead = feature.kind === "relic" ? tr("community.withRelic", { name }) : tr("community.withInTheDeck", { name });
  return feature.delta > 0
    ? tr("community.pickedOfTheTimeUsually", { lead, pct: pct(feature.pickRate), pct2: pct(feature.expectedRate) })
    : tr("community.pickedLessOftenUsually", { lead, pct: pct(feature.pickRate), pct2: pct(feature.expectedRate) });
}

// formatContextReasons — короткие русские причины для HUD (0–2 строки).
function formatContextReasons(context) {
  if (!context) return [];
  const reasons = [];
  const plus = featureReason(context.strongestPlus);
  const minus = featureReason(context.strongestMinus);
  if (plus) reasons.push(plus);
  if (minus) reasons.push(minus);
  if (!reasons.length && Math.abs(context.actDelta) >= ACT_REASON_MIN_EFFECT
    && Math.abs(context.cellRate - context.overallRate) >= REASON_MIN_GAP) {
    reasons.push(tr("community.inActWithADeck", { act: context.act, BUCKETLABELS: bucketLabel(context.bucket), pct: pct(context.cellRate), pct2: pct(context.overallRate) }));
  }
  return reasons;
}

// contextParts — из чего сложилась поправка контекста, в баллах оценщика:
// клетка «акт × размер колоды» и сильнейшие пары «+»/«−» (после тех же
// ограничений, что в getCardContext). Для «решающей причины»: подписать ту
// составляющую, которая дала знак итога, а не первую попавшуюся.
function contextParts(context) {
  if (!context) return [];
  const plus = context.strongestPlus?.delta || 0;
  const minus = context.strongestMinus?.delta || 0;
  const rawPair = plus + minus;
  const pairScale = rawPair !== 0 && Math.abs(rawPair) > PAIR_CAP ? context.pairDelta / rawPair : 1;
  const rawSum = context.actDelta + context.pairDelta;
  const totalScale = rawSum !== 0 ? context.totalDelta / rawSum : 1;
  const toScore = (delta) => Math.round(delta * totalScale * SCORE_PER_LOGIT * 10) / 10;
  const parts = [];
  if (context.actDelta) {
    parts.push({
      part: "act",
      score: toScore(context.actDelta),
      text: tr("community.inActWithADeck", { act: context.act, BUCKETLABELS: bucketLabel(context.bucket), pct: pct(context.cellRate), pct2: pct(context.overallRate) })
    });
  }
  for (const [part, feature] of [["plus", context.strongestPlus], ["minus", context.strongestMinus]]) {
    if (!feature) continue;
    const text = featureReason({ ...feature, delta: feature.delta || 0 })
      || tr("community.picked", { extra: feature.kind === "relic" ? tr("community.withRelic2", { featureName: featureName(feature) }) : tr("community.withInTheDeck2", { featureName: featureName(feature) }), extra2: feature.delta > 0 ? tr("community.moreOften") : tr("community.lessOften") });
    parts.push({ part, feature: feature.feature, score: toScore(feature.delta * pairScale), text });
  }
  return parts;
}

// getScreenSkipShare — доля пропущенных экранов награды в клетке «акт × размер
// колоды» для персонажа (справочно для HUD и калибровки).
function getScreenSkipShare(state = {}) {
  const tables = loadTables();
  if (!tables) return null;
  const character = normalizeCharacter(state.character || state.characterId);
  for (const tier of ["a10", "all"]) {
    const stats = tables.raw.tiers?.[tier]?.[character];
    if (!stats) continue;
    const act = Math.min(tables.acts, actOf(state));
    const bucket = deckBucket(Array.isArray(state.deck) ? state.deck.length : 0, tables.buckets);
    const cell = (act - 1) * (tables.buckets.length + 1) + bucket;
    const screens = Number(stats.screens?.[cell * 2]) || 0;
    const skipped = Number(stats.screens?.[cell * 2 + 1]) || 0;
    if (screens < 100) continue;
    return { tier, act, bucket, screens, skipped, share: round(skipped / screens) };
  }
  return null;
}

function getContextInfo() {
  const tables = loadTables();
  if (!tables) return null;
  return { generatedAt: tables.raw.generatedAt, source: tables.raw.source };
}

module.exports = {
  contextParts,
  formatContextReasons,
  getCardContext,
  getContextInfo,
  getScreenSkipShare,
  invalidateCodexContextCache,
  CONTEXT_SCORE_PER_LOGIT: SCORE_PER_LOGIT
};
