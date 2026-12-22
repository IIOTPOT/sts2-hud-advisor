#!/usr/bin/env node
"use strict";

// Один проход по скачанной выгрузке Spire Codex → компактный кэш обучающих
// забегов сильных игроков (A10+) для поиска связок карт по винрейту
// (scripts/analyze-synergy.js). Отложенные забеги (holdout, как в
// build-codex-context.js) сюда не попадают. Сеть не трогает.
//
// Строка кэша: { c: персонаж, a: возвышение, w: 0|1, h: половина 0|1 для
// проверки устойчивости, r: сколько актов начато, s: [снимок на старте акта 2,
// снимок на старте акта 3] }, снимок = { d: карты колоды, r: реликвии,
// hp, mh } (удалённые позже карты не видны — как в build-codex-context).
// Псевдонимный player_token, seed и run_hash в кэш не переносим.
//
// Запуск: node scripts/extract-synergy-runs.js [файлы.jsonl.gz ...]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");
const { eligibleRun, isHoldout, runKey, fnv1a } = require("./build-codex-context");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT_PATH = path.join(CACHE_DIR, "synergy-runs-a10.jsonl.gz");

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function strip(id) {
  return String(id || "").replace(/^(CARD|RELIC|CHARACTER)\./, "");
}

// Половина для split-half: другой участок хэша, чем у отбора holdout.
function halfOf(run) {
  return (fnv1a(`half:${runKey(run)}`) >>> 7) & 1;
}

function snapshot(player, floor, lastStat) {
  return {
    d: asArray(player.deck).filter((c) => Number(c.floor_added_to_deck) < floor).map((c) => strip(c.id)),
    r: asArray(player.relics).filter((r) => Number(r.floor_added_to_deck ?? 0) < floor).map((r) => strip(r.id)),
    hp: Number(lastStat?.current_hp) || 0,
    mh: Number(lastStat?.max_hp) || 0
  };
}

function compactRun(run) {
  const player = asArray(run.players)[0] || {};
  const history = asArray(run.map_point_history);
  const snaps = [];
  let floor = 1;
  for (let act = 0; act < history.length; act += 1) {
    const points = asArray(history[act]);
    if (act >= 1 && act <= 2 && points.length) {
      const prev = asArray(history[act - 1]);
      const lastPoint = prev[prev.length - 1];
      snaps[act - 1] = snapshot(player, floor, asArray(lastPoint?.player_stats)[0]);
    }
    floor += points.length;
  }
  return {
    c: strip(player.character),
    a: Number(run.ascension) || 0,
    w: run.win ? 1 : 0,
    h: halfOf(run),
    r: history.length,
    s: snaps
  };
}

async function main(argv) {
  const files = argv.length
    ? argv.map((f) => path.resolve(f))
    : fs.readdirSync(CACHE_DIR).filter((n) => /^runs-.*\.jsonl\.gz$/.test(n)).sort().map((n) => path.join(CACHE_DIR, n));
  const out = zlib.createGzip();
  const file = fs.createWriteStream(OUTPUT_PATH);
  out.pipe(file);
  const seen = new Set();
  let kept = 0;
  const t0 = Date.now();
  for (const f of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      let run;
      try { run = JSON.parse(line); } catch { continue; }
      if (!eligibleRun(run) || Number(run.ascension) < 10 || isHoldout(run)) continue;
      const key = runKey(run);
      if (seen.has(key)) continue;
      seen.add(key);
      out.write(`${JSON.stringify(compactRun(run))}\n`);
      kept += 1;
      if (kept % 20000 === 0) console.log(`${kept} runs (${Math.round((Date.now() - t0) / 1000)}s)`);
    }
  }
  await new Promise((resolve) => { file.on("finish", resolve); out.end(); });
  console.log(`extract-synergy-runs: ${kept} runs → ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} in ${Math.round((Date.now() - t0) / 1000)}s`);
}

module.exports = { compactRun, halfOf };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`extract-synergy-runs: ${error.stack || error.message}`);
    process.exit(1);
  });
}
