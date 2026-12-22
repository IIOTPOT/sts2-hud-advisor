#!/usr/bin/env node
"use strict";

// Строит data/codex-context.json — компактные контекстные таблицы выбора карт
// по выгрузке забегов Spire Codex (https://spire-codex.com/developers,
// GET /api/exports/runs?version=…). Сеть скрипт не трогает: читает уже скачанные
// .jsonl.gz из data/cache/codex-runs/ (gitignored, см. docs/development.md).
//
// Что считаем (по персонажам, отдельно для сильных игроков a10 и для всех):
//   cards  — доля взятия карты в целом и по клеткам «акт × корзина размера колоды»;
//   screens — доля пропуска экранов награды по тем же клеткам;
//   pairs  — «карта-кандидат × признак колоды» (карта X в колоде, реликвия X):
//            сколько раз кандидата показывали при признаке, сколько взяли и
//            сколько взяли бы «в среднем» с учётом акта и размера колоды
//            (expected — сумма базовых долей взятия по клеткам), плюс победы
//            забегов, где кандидата взяли при этом признаке.
// Сравнение с ожидаемым, а не с общей долей взятия, убирает главный
// конфаундер: признаки колоды копятся к концу забега, а там берут реже.
//
// Отбор забегов: обычный режим (standard), одиночный, без модификаторов,
// ванильный персонаж, не брошенный. ~12% забегов отложены детерминированно
// (FNV-1a от run_hash) — в таблицы они не входят; сильных из них скрипт
// пишет в data/cache/codex-runs/holdout-a10.jsonl.gz для независимой проверки
// (scripts/eval-codex-context.js). Псевдонимный player_token никуда не переносим.
//
// Запуск: npm run build:codex-context [-- файлы.jsonl.gz ...]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "codex-context.json");
const HOLDOUT_PATH = path.join(CACHE_DIR, "holdout-a10.jsonl.gz");

const VANILLA_CHARACTERS = new Set(["IRONCLAD", "SILENT", "DEFECT", "REGENT", "NECROBINDER"]);
const STRONG_ASCENSION = 10;
// Отложенная доля: hash % HOLDOUT_MOD < HOLDOUT_CUT → в таблицы не входит.
const HOLDOUT_MOD = 1000;
const HOLDOUT_CUT = 120;
// Корзины размера колоды на момент решения: ≤13, 14–18, 19–24, 25+.
const DECK_BUCKETS = [13, 18, 24];
const ACTS = 3;
const NON_REWARD_POINTS = new Set(["shop", "ancient"]);
const MAX_REWARD_OPTIONS = 4;
// Усадка базовой доли взятия клетки к общей доле карты (псевдо-показы).
const CELL_PRIOR_OFFERS = 50;
// Отбор пар: минимум показов кандидата при признаке и заметный эффект.
const PAIR_MIN_OFFERED = { a10: 120, all: 250 };
const PAIR_PRIOR_OFFERS = 100;
const PAIR_MIN_EFFECT = 0.25; // |Δ логита| после усадки (≈ ×1.3 по шансам)
// Не больше стольких пар на кандидата (самые сильные по |Δ|·√n).
const PAIR_MAX_PER_CANDIDATE = 40;

function fnv1a(text) {
  let hash = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function runKey(run = {}) {
  return run.run_hash || `${run.seed || ""}:${run.start_time || ""}:${run.build_id || ""}`;
}

function isHoldout(run) {
  return fnv1a(runKey(run)) % HOLDOUT_MOD < HOLDOUT_CUT;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function stripPrefix(id) {
  return String(id || "").replace(/^(CARD|RELIC|CHARACTER)\./, "");
}

function characterOf(run) {
  return stripPrefix(asArray(run.players)[0]?.character);
}

// eligibleRun — обычный одиночный ванильный забег, доведённый до конца.
function eligibleRun(run = {}) {
  if (run.game_mode !== "standard") return false;
  if (asArray(run.players).length !== 1) return false;
  if (asArray(run.modifiers).length) return false;
  if (run.was_abandoned) return false;
  if (!VANILLA_CHARACTERS.has(characterOf(run))) return false;
  return Array.isArray(run.map_point_history);
}

function isStrong(run) {
  return Number(run.ascension) >= STRONG_ASCENSION;
}

function deckBucket(size) {
  let i = 0;
  while (i < DECK_BUCKETS.length && size > DECK_BUCKETS[i]) i += 1;
  return i;
}

function cellIndex(act, bucket) {
  return (Math.min(ACTS, Math.max(1, act)) - 1) * (DECK_BUCKETS.length + 1) + bucket;
}

const CELL_COUNT = ACTS * (DECK_BUCKETS.length + 1);

// Стартовые Strike/Defend есть почти в каждой колоде: как признак не информативны.
function isBasicFiller(key) {
  return /^(STRIKE|DEFEND)_/.test(key);
}

// extractDecisions — экраны награды забега (2–4 карты, не магазин и не Ancient)
// с колодой и реликвиями на момент решения (по floor_added_to_deck финальных
// колоды и реликвий; как в review/run-replay, удалённые карты не видны).
function extractDecisions(run = {}) {
  const player = asArray(run.players)[0] || {};
  const finalDeck = asArray(player.deck);
  const finalRelics = asArray(player.relics);
  const decisions = [];
  let floor = 1;
  const history = asArray(run.map_point_history);
  for (let actIndex = 0; actIndex < history.length; actIndex += 1) {
    for (const point of asArray(history[actIndex])) {
      const type = String(point?.map_point_type || "").toLowerCase();
      for (const stat of asArray(point?.player_stats)) {
        const choices = asArray(stat?.card_choices);
        if (choices.length < 2 || choices.length > MAX_REWARD_OPTIONS || NON_REWARD_POINTS.has(type)) continue;
        const picked = choices.find((c) => c && c.was_picked) || null;
        const decisionFloor = picked && Number.isFinite(Number(picked.card?.floor_added_to_deck))
          ? Number(picked.card.floor_added_to_deck)
          : floor;
        const deck = finalDeck
          .filter((c) => Number(c.floor_added_to_deck) < decisionFloor)
          .map((c) => stripPrefix(c.id));
        const relics = finalRelics
          .filter((r) => Number(r.floor_added_to_deck ?? 0) < decisionFloor)
          .map((r) => stripPrefix(r.id));
        decisions.push({
          act: Math.min(ACTS, actIndex + 1),
          floor: decisionFloor,
          pointType: type,
          hp: Number(stat?.current_hp),
          maxHp: Number(stat?.max_hp),
          deck,
          relics,
          offered: choices.map((c) => stripPrefix(c.card?.id)),
          offeredUpgraded: choices.map((c) => Number(c.card?.current_upgrade_level || 0) > 0),
          offeredEnchantment: choices.map((c) => (c.card?.enchantment?.id ? stripPrefix(c.card.enchantment.id) : null)),
          pickedKey: picked ? stripPrefix(picked.card?.id) : null
        });
      }
      floor += 1;
    }
  }
  return decisions;
}

function featuresOf(decision) {
  const features = new Set();
  for (const key of decision.deck) if (!isBasicFiller(key)) features.add(`C:${key}`);
  for (const key of decision.relics) features.add(`R:${key}`);
  return features;
}

// --- накопители ---------------------------------------------------------------

function emptyCharacterStats() {
  return { runs: 0, wins: 0, decisions: 0, screens: new Array(CELL_COUNT * 2).fill(0), cards: new Map(), pairs: new Map() };
}

function createAccumulator() {
  return { tiers: { a10: new Map(), all: new Map() }, counters: { lines: 0, parsed: 0, eligible: 0, holdout: 0, holdoutStrong: 0, duplicates: 0 } };
}

function statsFor(acc, tier, character) {
  const map = acc.tiers[tier];
  if (!map.has(character)) map.set(character, emptyCharacterStats());
  return map.get(character);
}

function cardEntry(stats, key) {
  if (!stats.cards.has(key)) stats.cards.set(key, { o: 0, p: 0, w: 0, cells: new Array(CELL_COUNT * 2).fill(0) });
  return stats.cards.get(key);
}

function tiersForRun(run) {
  return isStrong(run) ? ["a10", "all"] : ["all"];
}

// Проход 1: базовые доли взятия (в целом и по клеткам) и доли пропуска.
function addRunBaseline(acc, run) {
  const character = characterOf(run);
  const decisions = extractDecisions(run);
  for (const tier of tiersForRun(run)) {
    const stats = statsFor(acc, tier, character);
    stats.runs += 1;
    if (run.win) stats.wins += 1;
    for (const d of decisions) {
      stats.decisions += 1;
      const cell = cellIndex(d.act, deckBucket(d.deck.length));
      stats.screens[cell * 2] += 1;
      if (!d.pickedKey) stats.screens[cell * 2 + 1] += 1;
      for (const key of new Set(d.offered)) {
        const entry = cardEntry(stats, key);
        const took = d.pickedKey === key ? 1 : 0;
        entry.o += 1;
        entry.p += took;
        if (took && run.win) entry.w += 1;
        entry.cells[cell * 2] += 1;
        entry.cells[cell * 2 + 1] += took;
      }
    }
  }
}

function cellRate(entry, cell) {
  const overall = entry.o > 0 ? entry.p / entry.o : 0;
  const o = entry.cells[cell * 2];
  const p = entry.cells[cell * 2 + 1];
  return (p + CELL_PRIOR_OFFERS * overall) / (o + CELL_PRIOR_OFFERS);
}

// Проход 2: условные пары «кандидат × признак» с ожидаемой долей взятия.
function addRunPairs(acc, run) {
  const character = characterOf(run);
  const decisions = extractDecisions(run);
  for (const tier of tiersForRun(run)) {
    const stats = statsFor(acc, tier, character);
    for (const d of decisions) {
      const cell = cellIndex(d.act, deckBucket(d.deck.length));
      const features = featuresOf(d);
      for (const key of new Set(d.offered)) {
        const entry = stats.cards.get(key);
        if (!entry) continue;
        const expected = cellRate(entry, cell);
        const took = d.pickedKey === key ? 1 : 0;
        const won = took && run.win ? 1 : 0;
        let pairs = stats.pairs.get(key);
        if (!pairs) { pairs = new Map(); stats.pairs.set(key, pairs); }
        for (const feature of features) {
          let cell4 = pairs.get(feature);
          if (!cell4) { cell4 = [0, 0, 0, 0]; pairs.set(feature, cell4); }
          cell4[0] += 1;
          cell4[1] += took;
          cell4[2] += expected;
          cell4[3] += won;
        }
      }
    }
  }
}

// --- итоговые таблицы ---------------------------------------------------------

function logit(p) {
  const c = Math.min(0.995, Math.max(0.005, p));
  return Math.log(c / (1 - c));
}

// pairEffect — Δ логита доли взятия при признаке против ожидаемой, с усадкой.
function pairEffect(o, p, expected, priorOffers = PAIR_PRIOR_OFFERS) {
  if (!(o > 0)) return 0;
  const pExp = expected / o;
  const pObs = (p + priorOffers * pExp) / (o + priorOffers);
  return logit(pObs) - logit(pExp);
}

function round(value, digits = 1) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function finalizeCharacter(stats, tier) {
  const cards = {};
  for (const [key, e] of [...stats.cards.entries()].sort()) {
    cards[key] = [e.o, e.p, e.w, e.cells];
  }
  const pairs = {};
  let kept = 0;
  let considered = 0;
  const minOffered = PAIR_MIN_OFFERED[tier];
  for (const [candidate, features] of [...stats.pairs.entries()].sort()) {
    const rows = [];
    for (const [feature, [o, p, expected, won]] of features) {
      if (o < minOffered) continue;
      considered += 1;
      const effect = pairEffect(o, p, expected);
      if (Math.abs(effect) < PAIR_MIN_EFFECT) continue;
      rows.push({ feature, row: [o, p, round(expected), won], rank: Math.abs(effect) * Math.sqrt(o) });
    }
    rows.sort((a, b) => b.rank - a.rank || (a.feature < b.feature ? -1 : 1));
    const top = rows.slice(0, PAIR_MAX_PER_CANDIDATE);
    if (!top.length) continue;
    top.sort((a, b) => (a.feature < b.feature ? -1 : 1));
    pairs[candidate] = Object.fromEntries(top.map((r) => [r.feature, r.row]));
    kept += top.length;
  }
  return { runs: stats.runs, wins: stats.wins, decisions: stats.decisions, screens: stats.screens, cards, pairs, pairStats: { considered, kept } };
}

function finalize(acc, meta = {}) {
  const tiers = {};
  for (const tier of ["a10", "all"]) {
    tiers[tier] = {};
    for (const character of [...acc.tiers[tier].keys()].sort()) {
      tiers[tier][character] = finalizeCharacter(acc.tiers[tier].get(character), tier);
    }
  }
  return {
    schema: 1,
    generatedAt: meta.generatedAt || null,
    source: meta.source || null,
    filters: {
      gameMode: "standard",
      players: 1,
      modifiers: 0,
      abandoned: false,
      characters: [...VANILLA_CHARACTERS].sort(),
      strongAscension: STRONG_ASCENSION
    },
    holdout: { hash: "fnv1a(run_hash)", mod: HOLDOUT_MOD, cut: HOLDOUT_CUT },
    counters: acc.counters,
    layout: {
      acts: ACTS,
      deckBuckets: DECK_BUCKETS,
      cell: "(act-1)*(deckBuckets.length+1)+bucket; pairs [offered, picked]",
      cards: "[offered, picked, winsWhenPicked, cells]",
      screens: "cells [screens, skipped]",
      pairs: "candidate → feature (C:card | R:relic) → [offered, picked, expectedPicked, winsWhenPicked]"
    },
    params: { cellPriorOffers: CELL_PRIOR_OFFERS, pairPriorOffers: PAIR_PRIOR_OFFERS, pairMinOffered: PAIR_MIN_OFFERED, pairMinEffect: PAIR_MIN_EFFECT },
    tiers
  };
}

// --- потоковое чтение ---------------------------------------------------------

async function forEachRun(files, onRun) {
  for (const file of files) {
    const input = fs.createReadStream(file).pipe(zlib.createGunzip());
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      let run;
      try { run = JSON.parse(line); } catch { continue; }
      onRun(run, line);
    }
  }
}

async function build(files, options = {}) {
  const acc = createAccumulator();
  const seen = new Set();
  const holdoutOut = options.holdoutPath ? zlib.createGzip() : null;
  let holdoutFile = null;
  if (holdoutOut) {
    holdoutFile = fs.createWriteStream(options.holdoutPath);
    holdoutOut.pipe(holdoutFile);
  }
  const log = options.log || (() => {});

  await forEachRun(files, (run, line) => {
    acc.counters.lines += 1;
    acc.counters.parsed += 1;
    if (!eligibleRun(run)) return;
    const key = runKey(run);
    if (seen.has(key)) { acc.counters.duplicates += 1; return; }
    seen.add(key);
    acc.counters.eligible += 1;
    if (isHoldout(run)) {
      acc.counters.holdout += 1;
      if (isStrong(run)) {
        acc.counters.holdoutStrong += 1;
        if (holdoutOut) {
          // В отложенный файл player_token не переносим.
          const { player_token: _token, ...rest } = run;
          holdoutOut.write(`${JSON.stringify(rest)}\n`);
        }
      }
      return;
    }
    addRunBaseline(acc, run);
    if (acc.counters.eligible % 50000 === 0) log(`pass 1: ${acc.counters.eligible} eligible runs`);
  });
  if (holdoutOut) {
    await new Promise((resolve) => { holdoutFile.on("finish", resolve); holdoutOut.end(); });
  }

  seen.clear();
  let pass2 = 0;
  await forEachRun(files, (run) => {
    if (!eligibleRun(run) || isHoldout(run)) return;
    const key = runKey(run);
    if (seen.has(key)) return;
    seen.add(key);
    addRunPairs(acc, run);
    pass2 += 1;
    if (pass2 % 50000 === 0) log(`pass 2: ${pass2} runs`);
  });
  return finalize(acc, options.meta);
}

function defaultFiles() {
  try {
    return fs.readdirSync(CACHE_DIR)
      .filter((name) => /^runs-.*\.jsonl\.gz$/.test(name))
      .sort()
      .map((name) => path.join(CACHE_DIR, name));
  } catch {
    return [];
  }
}

function readManifest() {
  try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, "manifest.json"), "utf8")); } catch { return null; }
}

async function main(argv) {
  const files = argv.length ? argv.map((f) => path.resolve(f)) : defaultFiles();
  if (!files.length) {
    console.error(`build-codex-context: нет выгрузок в ${CACHE_DIR}. Скачайте: curl -L -C - -o ${CACHE_DIR}/runs-v0.111.1.jsonl.gz "https://spire-codex.com/api/exports/runs?version=v0.111.1"`);
    process.exit(1);
  }
  const manifest = readManifest();
  const versions = files.map((f) => path.basename(f).replace(/^runs-|\.jsonl\.gz$/g, ""));
  const source = {
    api: "https://spire-codex.com/api/exports/runs",
    versions,
    manifestGeneratedAt: manifest?.generated_at || null,
    dataThrough: versions.map((v) => manifest?.versions?.[v]?.data_through).filter(Boolean).sort().pop() || null,
    exportRuns: versions.reduce((sum, v) => sum + (manifest?.versions?.[v]?.runs || 0), 0) || null
  };
  const t0 = Date.now();
  const table = await build(files, {
    holdoutPath: HOLDOUT_PATH,
    meta: { generatedAt: new Date().toISOString(), source },
    log: (msg) => console.log(msg)
  });
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(table)}\n`);
  const size = fs.statSync(OUTPUT_PATH).size;
  console.log(`build-codex-context: ${table.counters.eligible} eligible runs (holdout ${table.counters.holdout}, strong holdout ${table.counters.holdoutStrong}) in ${Math.round((Date.now() - t0) / 1000)}s`);
  for (const tier of Object.keys(table.tiers)) {
    for (const [character, s] of Object.entries(table.tiers[tier])) {
      console.log(`  ${tier}:${character} runs=${s.runs} decisions=${s.decisions} cards=${Object.keys(s.cards).length} pairs=${s.pairStats.kept}/${s.pairStats.considered}`);
    }
  }
  console.log(`  → ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} (${(size / 1024 / 1024).toFixed(2)} MiB), holdout → ${path.relative(PROJECT_ROOT, HOLDOUT_PATH)}`);
}

module.exports = {
  addRunBaseline,
  addRunPairs,
  build,
  cellIndex,
  createAccumulator,
  deckBucket,
  eligibleRun,
  extractDecisions,
  finalize,
  fnv1a,
  isHoldout,
  pairEffect,
  runKey,
  CELL_COUNT,
  DECK_BUCKETS,
  HOLDOUT_CUT,
  HOLDOUT_MOD
};

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`build-codex-context: ${error.stack || error.message}`);
    process.exit(1);
  });
}
