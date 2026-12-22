#!/usr/bin/env node
"use strict";

// Независимая проверка контекстных таблиц (data/codex-context.json) на
// отложенных забегах сильных игроков: data/cache/codex-runs/holdout-a10.jsonl.gz
// (пишет scripts/build-codex-context.js; эти забеги в таблицы не входили).
//
// Для каждого экрана награды предсказываем выбор игрока (карта или пропуск)
// оценщиком reward-scorer дважды: без контекстных таблиц («до») и с ними
// («после»). Метрика — точность top-1 с учётом пропуска; плюс согласие по карте
// там, где игрок что-то взял, и доли пропуска. Разбивка по актам и персонажам.
//
// Запуск: npm run eval:codex-context [-- --limit N] [--file путь]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");

const { extractDecisions, fnv1a, runKey } = require("./build-codex-context");
const { scoreRewardCards } = require("../src/advisor/reward-scorer");
const { invalidateCodexContextCache } = require("../src/advisor/codex-context");
const { titleFromGameId } = require("../src/advisor/game-save");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const DEFAULT_HOLDOUT = path.join(PROJECT_ROOT, "data", "cache", "codex-runs", "holdout-a10.jsonl.gz");
const REPORT_DIR = path.join(PROJECT_ROOT, "calibration");
const SKIP = "__SKIP__";

function parseArgs(argv) {
  const opts = { limit: Infinity, file: DEFAULT_HOLDOUT };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--limit") opts.limit = Number(argv[++i]);
    else if (argv[i] === "--file") opts.file = path.resolve(argv[++i]);
    else if (argv[i] === "--compare") opts.compare = argv[++i];
    else if (argv[i] === "--half") opts.half = Number(argv[++i]);
  }
  return opts;
}

async function readDecisions(file, limit, half) {
  const out = [];
  const lines = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  let runs = 0;
  for await (const line of lines) {
    if (!line) continue;
    if (runs >= limit) break;
    const run = JSON.parse(line);
    // --half 0|1: половина отложенных (подбор параметра на одной, отчёт на другой).
    if (Number.isInteger(half) && fnv1a(`eval:${runKey(run)}`) % 2 !== half) continue;
    runs += 1;
    const character = run.players?.[0]?.character || null;
    for (const d of extractDecisions(run)) {
      out.push({ ...d, character, win: !!run.win });
    }
  }
  return { decisions: out, runs };
}

const nameCache = new Map();
function cardName(key) {
  if (!nameCache.has(key)) nameCache.set(key, titleFromGameId(`CARD.${key}`));
  return nameCache.get(key);
}
function relicName(key) {
  return titleFromGameId(`RELIC.${key}`);
}

function predict(decision) {
  const names = decision.offered.map(cardName);
  // Улучшенная предложенная карта передаётся с «+», как в живом состоянии.
  const inputs = names.map((n, i) => (decision.offeredUpgraded?.[i] ? `${n}+` : n));
  const state = {
    deck: decision.deck.map(cardName),
    relics: decision.relics.map(relicName),
    character: decision.character,
    characterId: decision.character,
    act: decision.act,
    floor: decision.floor,
    hp: decision.hp,
    maxHp: decision.maxHp
  };
  const result = scoreRewardCards(inputs, state) || {};
  const topName = result.ranked?.[0]?.card?.name || null;
  const topKey = topName ? decision.offered[names.indexOf(topName)] ?? null : null;
  const choice = result.pick ? (decision.offered[names.indexOf(result.pick)] ?? null) : SKIP;
  return { choice, topKey, source: result.skipModel?.source || null };
}

// Корзина HP в момент решения (для проверки поправки за риск по HP).
function hpBand(hp, maxHp) {
  if (!(Number(maxHp) > 0) || !Number.isFinite(Number(hp))) return "hp?";
  const ratio = Number(hp) / Number(maxHp);
  return ratio < 0.35 ? "hp<35%" : ratio < 0.55 ? "hp35–55%" : "hp55%+";
}

// Что сравниваем: context — без/с контекстными таблицами; deck-needs — поправка
// «чего не хватает колоде» выключена/включена (таблицы контекста включены);
// upgrade-cards — бонус улучшения общий / с поправкой конкретной карты.
let compareMode = "context";

function withEnv(name, value, fn) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  invalidateCodexContextCache();
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
    invalidateCodexContextCache();
  }
}

function withContext(enabled, fn) {
  if (compareMode === "deck-needs") return withEnv("STS2_DECK_NEEDS_SCORE", enabled ? "1" : "0", fn);
  if (compareMode === "upgrade-cards") return withEnv("STS2_UPGRADE_CARD_OFFSETS", enabled ? "1" : "0", fn);
  // synergy: подтверждённые эффекты связок/пакетов (винрейт) в балле выкл/вкл.
  if (compareMode === "synergy") return withEnv("STS2_SYNERGY_SCORE", enabled ? "1" : "0", fn);
  // packages: бонус за части пакета (STS2_SYNERGY_PIECE_BONUS из окружения) выкл/вкл.
  if (compareMode === "packages") return withEnv("STS2_SYNERGY_PIECE_BONUS", enabled ? process.env.STS2_SYNERGY_PIECE_BONUS || "0.15" : "0", fn);
  // pairs-vs-packages: «до» = парные поправки контекста, «после» = вместо них бонус за части пакета.
  if (compareMode === "pairs-vs-packages") {
    return withEnv("STS2_CONTEXT_PAIRS", enabled ? "0" : "1", () => withEnv("STS2_SYNERGY_PIECE_BONUS", enabled ? process.env.STS2_SYNERGY_PIECE_BONUS || "0.15" : "0", fn));
  }
  return withEnv("STS2_CODEX_CONTEXT_PATH", enabled ? process.env.STS2_CODEX_CONTEXT_PATH : path.join(PROJECT_ROOT, "data", "cache", "__no_context__.json"), fn);
}

function emptyBucket() {
  return { n: 0, before: 0, after: 0, picks: 0, pickBefore: 0, pickAfter: 0, playerSkip: 0, skipBefore: 0, skipAfter: 0 };
}

function aggregate(rows, keyFn) {
  const out = {};
  for (const r of rows) {
    for (const key of [keyFn(r), "all"]) {
      const b = out[key] || (out[key] = emptyBucket());
      b.n += 1;
      if (r.before.choice === r.truth) b.before += 1;
      if (r.after.choice === r.truth) b.after += 1;
      if (r.truth !== SKIP) {
        b.picks += 1;
        if (r.before.topKey === r.truth) b.pickBefore += 1;
        if (r.after.topKey === r.truth) b.pickAfter += 1;
      } else {
        b.playerSkip += 1;
      }
      if (r.before.choice === SKIP) b.skipBefore += 1;
      if (r.after.choice === SKIP) b.skipAfter += 1;
    }
  }
  return out;
}

function pct(num, den) {
  return den ? `${(num / den * 100).toFixed(1)}%` : "n/a";
}

function renderTable(title, agg) {
  const keys = Object.keys(agg).sort((a, b) => (a === "all") - (b === "all") || (a < b ? -1 : 1));
  const lines = [
    `### ${title}`,
    "",
    "| срез | экранов | top-1 до | top-1 после | Δ п.п. | карта до | карта после | пропуск игрока | пропуск до | пропуск после |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"
  ];
  for (const key of keys) {
    const b = agg[key];
    const delta = b.n ? ((b.after - b.before) / b.n * 100).toFixed(1) : "n/a";
    lines.push(`| ${key} | ${b.n} | ${pct(b.before, b.n)} | ${pct(b.after, b.n)} | ${delta} | ${pct(b.pickBefore, b.picks)} | ${pct(b.pickAfter, b.picks)} | ${pct(b.playerSkip, b.n)} | ${pct(b.skipBefore, b.n)} | ${pct(b.skipAfter, b.n)} |`);
  }
  return lines.join("\n");
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.compare) compareMode = opts.compare;
  if (!fs.existsSync(opts.file)) {
    console.error(`eval-codex-context: нет ${opts.file}; сначала npm run build:codex-context`);
    process.exit(1);
  }
  const t0 = Date.now();
  const { decisions, runs } = await readDecisions(opts.file, opts.limit, opts.half);
  const before = withContext(false, () => decisions.map(predict));
  const after = withContext(true, () => decisions.map(predict));
  const rows = decisions.map((d, i) => ({
    act: `act${d.act}`,
    character: String(d.character || "").replace(/^CHARACTER\./, ""),
    hpBand: hpBand(d.hp, d.maxHp),
    upgradedOffer: Array.isArray(d.offeredUpgraded) && d.offeredUpgraded.some(Boolean) ? "есть улучшенная карта" : "все обычные",
    truth: d.pickedKey || SKIP,
    before: before[i],
    after: after[i]
  }));
  const contextShare = after.filter((p) => p.source === "context").length / Math.max(1, after.length);
  const md = [
    `# Проверка на отложенных забегах (a10)${Number.isInteger(opts.half) ? `, половина ${opts.half}` : ""}: ${compareMode === "synergy" ? "«до» = связки только в объяснении, «после» = подтверждённые связки/смешение пакетов в балле" : compareMode === "packages" ? "«до» = без бонуса за части пакета, «после» = с ним" : compareMode === "pairs-vs-packages" ? "«до» = парные поправки контекста, «после» = вместо них бонус за части пакета" : compareMode === "upgrade-cards" ? "«до» = общий бонус улучшенной карты, «после» = с поправкой конкретной карты" : compareMode === "deck-needs" ? "«до» = без поправки «чего не хватает колоде», «после» = с ней" : "«до» = без контекстных таблиц, «после» = с ними"}`,
    "",
    `- забегов: ${runs}, экранов награды: ${rows.length}; источник: ${path.relative(PROJECT_ROOT, opts.file)}`,
    `- top-1 = совпадение рекомендации (карта или пропуск) с выбором игрока; «карта» = верхняя карта рейтинга совпала со взятой (только экраны, где игрок взял карту)`,
    `- модель пропуска по клеткам «акт × размер колоды» сработала на ${(contextShare * 100).toFixed(1)}% экранов`,
    "",
    renderTable("По актам", aggregate(rows, (r) => r.act)),
    "",
    renderTable("По персонажам", aggregate(rows, (r) => r.character)),
    "",
    renderTable("По HP в момент выбора", aggregate(rows, (r) => r.hpBand)),
    "",
    renderTable("Есть ли в предложении улучшенная карта", aggregate(rows, (r) => r.upgradedOffer)),
    ""
  ].join("\n");
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  fs.writeFileSync(path.join(REPORT_DIR, "codex-context-eval.md"), md);
  console.log(md);
  console.log(`(${Math.round((Date.now() - t0) / 1000)}s)`);
}

module.exports = { aggregate, SKIP };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`eval-codex-context: ${error.stack || error.message}`);
    process.exit(1);
  });
}
