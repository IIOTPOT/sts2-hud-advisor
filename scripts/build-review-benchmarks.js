#!/usr/bin/env node
"use strict";

// Строит data/review-benchmarks.json — фактические значения метрик хода забега у сильных
// игроков по выгрузке Spire Codex (уже скачанные .jsonl.gz в data/cache/codex-runs/, сеть
// не нужна). Тренер (npm run review) сравнивает с ними забеги игрока вместо чисел из гайдов.
//
// Метрики считает тот же модуль, что и для игрока (src/advisor/review/run-metrics.js),
// так что сравнение честное: одинаковые формулы, одинаковая реконструкция колоды.
//
// Группы: a10win — A10+, победа (сильные игроки); a10 — все A10+ (не брошенные).
// Срезы: персонаж и ALL. По каждому акту — квантили p25/p50/p75 и n:
//   deckSize, upgradedPct, blockShare, cycleLength, removals (накопленно к концу акта),
//   elites, eliteHpPct, bossHpPct, goldEnd, fullSlotShare; для акта 1 — fastDamageMid.
// По забегу: restHighHpShare (доля отдыхов при HP ≥ 80% среди всех отдыхов), potionsPerCombat,
// diedWithPotions (только проигрыши группы a10).
//
// Запуск: npm run build:review-benchmarks [-- файлы.jsonl.gz ...] [--limit N]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");
const { computeRunMetrics, makeDeckProfiler, REST_HIGH_HP } = require("../src/advisor/review/run-metrics");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "review-benchmarks.json");
const VANILLA = new Set(["IRONCLAD", "SILENT", "DEFECT", "REGENT", "NECROBINDER"]);
const MIN_N = 30;
const MAX_SAMPLES = 20000; // на метрику и срез: квантилей хватает, память ограничена

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function characterOf(run) {
  return String(asArray(run.players)[0]?.character || "").replace(/^CHARACTER\./, "");
}

function eligibleRun(run = {}) {
  if (run.game_mode !== "standard") return false;
  if (asArray(run.players).length !== 1) return false;
  if (asArray(run.modifiers).length) return false;
  if (run.was_abandoned) return false;
  if (!VANILLA.has(characterOf(run))) return false;
  return asArray(run.map_point_history).length > 0;
}

function parseArgs(argv) {
  const out = { files: [], limit: Infinity };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--limit") out.limit = Number(argv[++i]) || Infinity;
    else out.files.push(argv[i]);
  }
  if (!out.files.length) {
    out.files = fs.readdirSync(CACHE_DIR)
      .filter((f) => /^runs-v.*\.jsonl\.gz$/.test(f))
      .map((f) => path.join(CACHE_DIR, f));
  }
  return out;
}

// Резервуарная выборка с фиксированным зерном: результат воспроизводим.
let seed = 12345;
function nextRandom() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}

function pushSample(store, key, value) {
  if (!Number.isFinite(value)) return;
  let s = store.get(key);
  if (!s) store.set(key, (s = { values: [], seen: 0 }));
  s.seen += 1;
  if (s.values.length < MAX_SAMPLES) {
    s.values.push(value);
    return;
  }
  const j = Math.floor(nextRandom() * s.seen);
  if (j < MAX_SAMPLES) s.values[j] = value;
}

function quantiles(values) {
  const v = values.slice().sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1) + 0.5))];
  const round = (x) => Math.round(x * 1000) / 1000;
  return { n: v.length, p25: round(q(0.25)), p50: round(q(0.5)), p75: round(q(0.75)) };
}

function addRun(store, run, metrics) {
  const character = characterOf(run);
  const groups = [];
  if (Number(run.ascension) >= 10) {
    groups.push("a10");
    if (run.win) groups.push("a10win");
  }
  if (!groups.length) return;
  for (const group of groups) {
    for (const slice of [character, "ALL"]) {
      const base = `${group}|${slice}`;
      for (const act of metrics.acts) {
        if (!act.completed) continue;
        const k = `${base}|${act.act}`;
        pushSample(store, `${k}|deckSize`, act.deckSize);
        pushSample(store, `${k}|upgradedPct`, act.upgradedPct);
        pushSample(store, `${k}|elites`, act.elites);
        pushSample(store, `${k}|goldEnd`, act.goldEnd);
        pushSample(store, `${k}|removals`, metrics.acts.filter((a) => a.act <= act.act).reduce((s, a) => s + a.removals, 0));
        if (act.combats) pushSample(store, `${k}|fullSlotShare`, act.fullSlotCombats / act.combats);
        for (const e of act.eliteEntries) pushSample(store, `${k}|eliteHpPct`, e.hpPct);
        if (act.boss) pushSample(store, `${k}|bossHpPct`, act.boss.hpPct);
        if (act.profileEnd) {
          pushSample(store, `${k}|blockShare`, act.profileEnd.blockShare);
          pushSample(store, `${k}|cycleLength`, act.profileEnd.cycleLength);
        }
        if (act.midAct?.profile) pushSample(store, `${k}|fastDamageMid`, act.midAct.profile.damage);
      }
      const heals = metrics.restHealHpPcts;
      const rests = metrics.floors.filter((f) => f.type === "rest_site").length;
      if (rests) pushSample(store, `${base}|run|restHighHpShare`, heals.filter((h) => h >= REST_HIGH_HP).length / rests);
      if (metrics.combatsTotal) pushSample(store, `${base}|run|potionsPerCombat`, metrics.potionsUsedTotal / metrics.combatsTotal);
      if (metrics.diedWithPotions !== null) pushSample(store, `${base}|run|diedWithPotions`, metrics.diedWithPotions);
    }
  }
}

async function readFile(file, onRun, state) {
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (state.lines >= state.limit) { rl.close(); input.destroy(); break; }
    state.lines += 1;
    if (!line) continue;
    let run;
    try { run = JSON.parse(line); } catch { continue; }
    onRun(run);
    if (state.lines % 50000 === 0) process.stderr.write(`  ${path.basename(file)}: ${state.lines} строк, A10+ ${state.a10}\n`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const profile = makeDeckProfiler();
  const store = new Map();
  const state = { lines: 0, limit: args.limit, eligible: 0, a10: 0, a10win: 0 };
  for (const file of args.files) {
    process.stderr.write(`Читаю ${path.basename(file)}\n`);
    await readFile(file, (run) => {
      if (!eligibleRun(run) || Number(run.ascension) < 10) return;
      state.eligible += 1;
      state.a10 += 1;
      if (run.win) state.a10win += 1;
      let metrics;
      try { metrics = computeRunMetrics(run, { profile }); } catch { return; }
      addRun(store, run, metrics);
    }, state);
  }
  const groups = {};
  for (const [key, sample] of store) {
    if (sample.values.length < MIN_N) continue;
    const [group, slice, scope, metric] = key.split("|");
    groups[group] ??= {};
    groups[group][slice] ??= {};
    groups[group][slice][scope] ??= {};
    groups[group][slice][scope][metric] = quantiles(sample.values);
  }
  const out = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    source: "Spire Codex run export (local cache)",
    sources: args.files.map((f) => path.basename(f)),
    runs: { lines: state.lines, a10: state.a10, a10win: state.a10win },
    groups: { a10win: "A10+, победа", a10: "A10+, все не брошенные" },
    notes: [
      "Метрики — run-metrics.js, профиль колоды — deck-profile.js (те же формулы, что для игрока)",
      "Акт учитывается, только если он пройден; removals — накопленно к концу акта",
      "eliteHpPct/bossHpPct — доля HP перед боем (current_hp предыдущего этажа)",
      "restHighHpShare — доля отдыхов (HEAL) при HP ≥ 80% среди всех посещений костра",
      "fastDamageMid — карты урона без стартовых Strike к 8-й точке акта 1"
    ],
    data: groups
  };
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(out)}\n`);
  process.stderr.write(`Готово: ${OUTPUT_PATH} (A10+ ${state.a10}, побед ${state.a10win})\n`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { eligibleRun, addRun, quantiles, pushSample };
