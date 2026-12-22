"use strict";

// Скачивает дополнительную статистику сообщества Spire Codex
// (https://spire-codex.com/developers) и пишет офлайн-снимок data/codex-extra-metrics.json:
//   events    — варианты событий: сколько раз выбран, доля среди выборов в событии, винрейт, lift;
//   campfires — действия у костра: доля, винрейт, lift, доля выборов при низком HP;
//   upgrades  — какую карту улучшают у костра: Upgrade Elo, число улучшений, винрейт (по персонажам);
//   potions   — зелья: оценка, винрейт, lift, доля использования (по персонажам).
//
// Отдельный файл от data/codex-metrics.json намеренно: тот снимок задаёт базу оценок карт и
// golden-фикстуры, и перекачивать его ради событий/костров нельзя.
//
// Сеть нужна только здесь (скрипт сборки данных). HUD в рантайме читает готовый снимок.
// Правила API: только документированные эндпоинты /api/...; без ключа 15 запросов в минуту
// на эндпоинт — пауза между запросами (по умолчанию 4.5 с), при 429 ждём Retry-After;
// в запросах нет никаких данных пользователя, User-Agent нейтральный.
//
// Использование:
//   node scripts/fetch-codex-extra.js           # скачать и записать снимок
//   node scripts/fetch-codex-extra.js --report  # отчёт сопоставления по готовому снимку

const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "codex-extra-metrics.json");
const LOCAL_EVENTS_PATH = path.join(PROJECT_ROOT, "data", "generated-events-db.json");
const LOCAL_POTIONS_PATH = path.join(PROJECT_ROOT, "data", "generated-potions-db.json");
const LOCAL_CARDS_PATH = path.join(PROJECT_ROOT, "data", "generated-card-db.json");

const BASE_URL = "https://spire-codex.com";
const USER_AGENT = "sts2-hud-advisor-data-build/0.1";
const REQUEST_GAP_MS = Number(process.env.CODEX_REQUEST_GAP_MS || 4500);
const MAX_RETRIES = 4;
const BRACKETS = ["all", "a10"];
const FALLBACK_CHARACTERS = ["IRONCLAD", "SILENT", "DEFECT", "NECROBINDER", "REGENT"];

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
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
    if (response.status === 429 || response.status === 503) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60000;
      console.warn(`  ${response.status} on ${url.pathname}${url.search}; waiting ${Math.round(delayMs / 1000)}s`);
      await sleep(delayMs);
      continue;
    }
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url.pathname}${url.search}`);
    return response.json();
  }
  throw new Error(`rate limited too many times for ${url.pathname}${url.search}`);
}

const num = (value) => (Number.isFinite(value) ? value : null);

// Компактные строки: массивы в порядке *_FIELDS (снимок меньше в ~3 раза).
const EVENT_FIELDS = ["chosen", "share", "winRate", "lift"];
const CAMPFIRE_FIELDS = ["chosen", "share", "winRate", "lift", "lowHpShare"];
const UPGRADE_FIELDS = ["elo", "picks", "winRate"];
const POTION_FIELDS = ["score", "winRate", "lift", "liftN", "picks", "useRate", "holdRate"];

function compactEvents(payload) {
  const out = {};
  for (const row of payload?.rows || []) {
    if (!row?.event || !row?.option) continue;
    (out[row.event] ||= {})[row.option] = [num(row.chosen), num(row.share), num(row.win_rate), num(row.lift)];
  }
  return out;
}

function compactCampfires(payload) {
  const out = {};
  for (const row of payload?.rows || []) {
    if (!row?.choice) continue;
    out[row.choice] = [num(row.chosen), num(row.share), num(row.win_rate), num(row.lift), num(row.low_hp_share)];
  }
  return out;
}

function compactUpgrades(payload) {
  const out = {};
  for (const row of payload?.rows || []) {
    if (!row?.id) continue;
    out[row.id] = [num(row.elo), num(row.picks), num(row.win_rate)];
  }
  return out;
}

function compactPotions(payload) {
  const out = {};
  for (const row of payload?.rows || []) {
    if (!row?.id || row.upgraded) continue;
    out[row.id] = [num(row.score), num(row.win_rate), num(row.lift), num(row.lift_n), num(row.picks), num(row.use_rate), num(row.hold_rate)];
  }
  return out;
}

function sliceMeta(payload) {
  return {
    totalRuns: num(payload?.total_runs) ?? num(payload?.character_runs),
    totalSmiths: num(payload?.total_smiths),
    baselineWinRate: num(payload?.baseline_win_rate)
  };
}

async function fetchSnapshot() {
  const charactersPayload = await getJson("/api/characters");
  const characters = (Array.isArray(charactersPayload) ? charactersPayload : charactersPayload?.characters || [])
    .map((c) => String(c.id || "").toUpperCase())
    .filter(Boolean);
  const characterIds = characters.length ? characters : FALLBACK_CHARACTERS;
  console.log(`characters: ${characterIds.join(", ")}`);

  const snapshot = {
    schema: 1,
    source: `${BASE_URL} (community run statistics, /api/runs/metrics/{events,campfires,upgrades,potions})`,
    fetchedAt: new Date().toISOString(),
    dataThrough: null,
    brackets: BRACKETS,
    characters: characterIds,
    fields: { events: EVENT_FIELDS, campfires: CAMPFIRE_FIELDS, upgrades: UPGRADE_FIELDS, potions: POTION_FIELDS },
    events: {},
    campfires: {},
    upgrades: {},
    potions: {},
    meta: {}
  };

  for (const bracket of BRACKETS) {
    const events = await getJson("/api/runs/metrics/events", { bracket });
    snapshot.events[bracket] = compactEvents(events);
    snapshot.meta[`events:${bracket}`] = sliceMeta(events);
    snapshot.dataThrough ||= events?.data_through || null;
    console.log(`  events ${bracket}: ${Object.keys(snapshot.events[bracket]).length} events`);

    const campfires = await getJson("/api/runs/metrics/campfires", { bracket });
    snapshot.campfires[bracket] = compactCampfires(campfires);
    snapshot.meta[`campfires:${bracket}`] = sliceMeta(campfires);
    console.log(`  campfires ${bracket}: ${Object.keys(snapshot.campfires[bracket]).join(", ")}`);
  }

  for (const kind of ["upgrades", "potions"]) {
    for (const bracket of BRACKETS) {
      for (const character of [null, ...characterIds]) {
        const key = character ? `${bracket}:${character}` : bracket;
        const payload = await getJson(`/api/runs/metrics/${kind}`, { bracket, character });
        snapshot[kind][key] = kind === "upgrades" ? compactUpgrades(payload) : compactPotions(payload);
        snapshot.meta[`${kind}:${key}`] = sliceMeta(payload);
        console.log(`  ${kind} ${key}: ${Object.keys(snapshot[kind][key]).length} rows`);
      }
    }
  }
  return snapshot;
}

function readJson(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return null; }
}

// Сколько локальных событий/зелий/карт имеют строку в снимке (по точному id).
function mappingReport(snapshot) {
  const localEvents = (readJson(LOCAL_EVENTS_PATH)?.events || []).map((e) => String(e.id).replace(/^EVENT\./, ""));
  const localPotions = (readJson(LOCAL_POTIONS_PATH)?.potions || []).map((p) => String(p.id).replace(/^POTION\./, ""));
  const localCards = (readJson(LOCAL_CARDS_PATH)?.cards || []).map((c) => String(c.id || "").replace(/^CARD\./, "")).filter(Boolean);
  const events = snapshot.events?.all || {};
  const potions = snapshot.potions?.all || {};
  const upgrades = snapshot.upgrades?.all || {};
  return {
    events: { local: localEvents.length, matched: localEvents.filter((id) => events[id]).length, missing: localEvents.filter((id) => !events[id]) },
    potions: { local: localPotions.length, matched: localPotions.filter((id) => potions[id]).length, missing: localPotions.filter((id) => !potions[id]) },
    upgrades: { local: localCards.length, matched: localCards.filter((id) => upgrades[id]).length }
  };
}

function printReport(report) {
  for (const [kind, r] of Object.entries(report)) {
    console.log(`${kind}: ${r.matched}/${r.local} local ids have Codex rows`);
    if (r.missing?.length) console.log(`  missing: ${r.missing.join(", ")}`);
  }
}

async function main() {
  if (process.argv.includes("--report")) {
    const snapshot = readJson(OUTPUT_PATH);
    if (!snapshot) throw new Error(`no snapshot at ${OUTPUT_PATH}`);
    printReport(mappingReport(snapshot));
    return;
  }
  const snapshot = await fetchSnapshot();
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(snapshot)}\n`);
  console.log(`\nWrote ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} (${Math.round(fs.statSync(OUTPUT_PATH).size / 1024)} KiB), data through ${snapshot.dataThrough}`);
  printReport(mappingReport(snapshot));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`fetch-codex-extra failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { compactEvents, compactCampfires, compactUpgrades, compactPotions, mappingReport };
