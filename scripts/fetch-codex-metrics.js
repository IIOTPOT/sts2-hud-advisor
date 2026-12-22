"use strict";

// Скачивает статистику сообщества Spire Codex (https://spire-codex.com/developers)
// и пишет компактный офлайн-снимок data/codex-metrics.json.
//
// Это скрипт сборки данных: сеть нужна только здесь. HUD в рантайме читает
// готовый снимок и в сеть не ходит.
//
// Правила обращения к API:
// - только документированные эндпоинты /api/..., HTML не разбираем;
// - без ключа лимит 15 запросов в минуту на эндпоинт, поэтому между запросами
//   пауза (по умолчанию 4.5 с), при 429 ждём Retry-After и повторяем;
// - в запросы не кладём никаких данных пользователя, User-Agent нейтральный.
//
// Использование:
//   node scripts/fetch-codex-metrics.js            # скачать и записать снимок
//   node scripts/fetch-codex-metrics.js --map-only # только отчёт сопоставления по готовому снимку

const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "codex-metrics.json");
const LOCAL_CARD_DB_PATH = path.join(PROJECT_ROOT, "data", "generated-card-db.json");
const LOCAL_RELIC_DB_PATH = path.join(PROJECT_ROOT, "data", "generated-relics-db.json");

const BASE_URL = "https://spire-codex.com";
const USER_AGENT = "sts2-hud-advisor-data-build/0.1";
const REQUEST_GAP_MS = Number(process.env.CODEX_REQUEST_GAP_MS || 4500);
const MAX_RETRIES = 4;
const BRACKETS = ["all", "a10"];
const FALLBACK_CHARACTERS = ["IRONCLAD", "SILENT", "DEFECT", "NECROBINDER", "REGENT"];

// Порядок полей в компактной строке снимка.
const ROW_FIELDS = ["pickRate", "winRate", "ciLo", "ciHi", "lift", "liftN", "picks", "offered", "picked", "elo"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastRequestAt = 0;

async function getJson(pathname, params = {}) {
  const url = new URL(pathname, BASE_URL);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const wait = lastRequestAt + REQUEST_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" }
    });

    if (response.status === 429 || response.status === 503) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60000;
      console.warn(`  ${response.status} on ${url.pathname}${url.search}; waiting ${Math.round(delayMs / 1000)}s`);
      await sleep(delayMs);
      continue;
    }
    if (!response.ok) {
      throw new Error(`${response.status} ${response.statusText} for ${url.pathname}${url.search}`);
    }

    const remaining = Number(response.headers.get("x-ratelimit-remaining"));
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(remaining) && remaining <= 0 && Number.isFinite(reset)) {
      // Reset бывает либо в секундах до сброса, либо unix-временем.
      const resetMs = reset > 1e9 ? reset * 1000 - Date.now() : reset * 1000;
      if (resetMs > 0) await sleep(Math.min(resetMs, 120000));
    }
    return response.json();
  }
  throw new Error(`rate limited too many times for ${url.pathname}${url.search}`);
}

function compactRow(row = {}) {
  const ci = Array.isArray(row.win_rate_ci) ? row.win_rate_ci : [null, null];
  const values = {
    pickRate: row.pick_rate,
    winRate: row.win_rate,
    ciLo: ci[0],
    ciHi: ci[1],
    lift: row.lift,
    liftN: row.lift_n,
    picks: row.picks,
    offered: row.offered,
    picked: row.picked,
    elo: row.elo
  };
  return ROW_FIELDS.map((field) => (values[field] === undefined ? null : values[field]));
}

function compactSlice(payload = {}) {
  const rows = {};
  for (const row of payload.rows || []) {
    if (!row?.id || row.upgraded) continue; // в награде предлагают базовую версию карты
    if (!row.picks && !row.offered) continue;
    rows[row.id] = compactRow(row);
  }
  return {
    totalRuns: payload.total_runs ?? null,
    totalWins: payload.total_wins ?? null,
    characterRuns: payload.character_runs ?? null,
    characterWins: payload.character_wins ?? null,
    baselineWinRate: payload.baseline_win_rate ?? null,
    dataThrough: payload.data_through ?? null,
    rows
  };
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function readJson(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return null; }
}

// Сопоставляет id Codex с локальной базой: сначала по ключу id, затем по имени.
function mapEntities(codexIndex = {}, localList = [], prefix = "CARD.") {
  const localByKey = new Map();
  const localByName = new Map();
  for (const entry of localList) {
    const key = String(entry.id || "").replace(prefix, "");
    if (key) localByKey.set(key, entry);
    localByName.set(normalizeName(entry.name), entry);
  }
  const matchedLocal = new Set();
  const byName = [];
  const unmatchedCodex = [];
  for (const [id, info] of Object.entries(codexIndex)) {
    const local = localByKey.get(id) || localByName.get(normalizeName(info.name));
    if (!local) { unmatchedCodex.push(`${info.name || id} [${id}]`); continue; }
    if (!localByKey.has(id)) byName.push(`${id} → ${local.id}`);
    matchedLocal.add(local.id);
  }
  const unmatchedLocal = localList
    .filter((entry) => !matchedLocal.has(entry.id))
    .map((entry) => `${entry.name} [${entry.id}]`);
  return { unmatchedCodex, unmatchedLocal, byName };
}

function mappingReport(snapshot) {
  const localCards = readJson(LOCAL_CARD_DB_PATH)?.cards || [];
  const localRelics = readJson(LOCAL_RELIC_DB_PATH)?.relics || [];
  const cards = mapEntities(snapshot.cards.index, localCards, "CARD.");
  const relics = mapEntities(snapshot.relics.index, localRelics, "RELIC.");

  // Какие из несопоставленных локальных карт вообще встречаются как награда.
  const rewardIds = new Set(Object.keys(snapshot.cards.slices.all?.rows || {}));
  const withoutStats = localCards
    .filter((card) => !rewardIds.has(String(card.id).replace("CARD.", "")))
    .map((card) => card.name);

  return {
    cards: { ...cards, localWithoutRewardStats: withoutStats.length },
    relics
  };
}

function printMapping(report) {
  for (const kind of ["cards", "relics"]) {
    const r = report[kind];
    console.log(`\n${kind}: unmatched Codex ${r.unmatchedCodex.length}, unmatched local ${r.unmatchedLocal.length}, matched by name ${r.byName.length}`);
    if (r.unmatchedCodex.length) console.log(`  Codex without local: ${r.unmatchedCodex.join(", ")}`);
    if (r.unmatchedLocal.length) console.log(`  local without Codex: ${r.unmatchedLocal.join(", ")}`);
    if (r.byName.length) console.log(`  by name: ${r.byName.join(", ")}`);
    if (kind === "cards") console.log(`  local cards with no reward stats in Codex (starters, tokens, curses, statuses, new): ${r.localWithoutRewardStats}`);
  }
}

async function fetchSnapshot() {
  const charactersPayload = await getJson("/api/characters");
  const characters = (Array.isArray(charactersPayload) ? charactersPayload : charactersPayload?.characters || [])
    .map((c) => String(c.id || "").toUpperCase())
    .filter(Boolean);
  const characterIds = characters.length ? characters : FALLBACK_CHARACTERS;
  console.log(`characters: ${characterIds.join(", ")}`);

  const cardsPayload = await getJson("/api/cards");
  const relicsPayload = await getJson("/api/relics");
  const cardIndex = {};
  for (const card of Array.isArray(cardsPayload) ? cardsPayload : cardsPayload?.cards || []) {
    cardIndex[card.id] = { name: card.name, color: card.color || null, rarity: card.rarity_key || card.rarity || null, type: card.type_key || card.type || null };
  }
  const relicIndex = {};
  for (const relic of Array.isArray(relicsPayload) ? relicsPayload : relicsPayload?.relics || []) {
    relicIndex[relic.id] = { name: relic.name, rarity: relic.rarity_key || relic.rarity || null, pool: relic.pool || null };
  }

  const snapshot = {
    schema: 1,
    source: `${BASE_URL} (community run statistics, /api/runs/metrics)`,
    fetchedAt: new Date().toISOString(),
    dataThrough: null,
    brackets: BRACKETS,
    characters: characterIds,
    rowFields: ROW_FIELDS,
    cards: { index: cardIndex, slices: {} },
    relics: { index: relicIndex, slices: {} },
    skip: null
  };

  for (const entityType of ["cards", "relics"]) {
    for (const bracket of BRACKETS) {
      for (const character of [null, ...characterIds]) {
        const sliceKey = character ? `${bracket}:${character}` : bracket;
        const payload = await getJson(`/api/runs/metrics/${entityType}`, { bracket, character });
        const slice = compactSlice(payload);
        snapshot[entityType].slices[sliceKey] = slice;
        if (!snapshot.dataThrough && slice.dataThrough) snapshot.dataThrough = slice.dataThrough;
        console.log(`  ${entityType} ${sliceKey}: ${Object.keys(slice.rows).length} rows, runs ${slice.characterRuns ?? slice.totalRuns}`);
      }
    }
  }

  // Псевдо-карта SKIP: доля экранов наград, где сообщество ничего не взяло.
  const scores = await getJson("/api/runs/scores/cards", { include_skip: true });
  const skipEntry = scores?.SKIP || scores?.scores?.SKIP || null;
  if (skipEntry) {
    snapshot.skip = {
      pickRate: skipEntry.pick_rate ?? null,
      offered: skipEntry.offered ?? null,
      picked: skipEntry.picked ?? null,
      elo: skipEntry.elo ?? null
    };
  }

  return snapshot;
}

async function main() {
  if (process.argv.includes("--map-only")) {
    const snapshot = readJson(OUTPUT_PATH);
    if (!snapshot) throw new Error(`no snapshot at ${OUTPUT_PATH}`);
    printMapping(mappingReport(snapshot));
    return;
  }

  const snapshot = await fetchSnapshot();
  const report = mappingReport(snapshot);
  snapshot.mapping = {
    cardsUnmatchedCodex: report.cards.unmatchedCodex,
    cardsUnmatchedLocal: report.cards.unmatchedLocal,
    relicsUnmatchedCodex: report.relics.unmatchedCodex,
    relicsUnmatchedLocal: report.relics.unmatchedLocal
  };
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(snapshot)}\n`);
  const size = fs.statSync(OUTPUT_PATH).size;
  console.log(`\nWrote ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} (${Math.round(size / 1024)} KiB), data through ${snapshot.dataThrough}`);
  printMapping(report);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`fetch-codex-metrics failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { compactRow, compactSlice, mapEntities, ROW_FIELDS };
