#!/usr/bin/env node
"use strict";

// Строит data/route-stats.json — компактную таблицу «чего ждать от узла карты» по выгрузке
// забегов Spire Codex (уже скачанные .jsonl.gz в data/cache/codex-runs/, сеть не нужна).
//
// В выгрузке у каждого этажа есть player_stats: damage_taken (HP, потерянные на этом этаже),
// hp_healed, current_hp/max_hp после этажа, gold_gained, relic_choices, rest_site_choices.
// Поэтому потерю HP в бою считаем напрямую, без восстановления по разнице HP.
//
// Срезы: персонаж (и ALL) × полоса возвышения (low A0–4, mid A5–9, high A10+) × акт (1–3).
//   fights.{monster,elite,unknown_monster}[корзина этажа акта] — n, mean, p50, p80 потери HP;
//   boss — то же для босса акта;
//   death.{monster,elite,boss}[корзина HP до боя] — n и доля смертей в этом бою (HP до боя ≈
//     current_hp + damage_taken − hp_healed: лечение посреди боя размывает оценку);
//   rest — доля отдыха и среднее лечение (в HP и доле макс. HP);
//   unknown — исходы «?» (событие/бой/магазин/сундук), средняя потеря HP и золото;
//   gold — среднее золото за бой/элиту/сундук, реликвий с элиты.
// Корзина этажа — индекс точки в истории акта (Ancient = 0): 1–3, 4–6, 7–9, 10–12, 13+.
//
// Отбор: обычный режим, одиночный, без модификаторов, ванильный персонаж, не брошенный.
// Проигранные забеги оставляем: смерти — главный сигнал риска (потеря HP в смертельном бою
// обрезана текущим HP — это занижает хвост, а не среднее).
//
// Запуск: npm run build:route-stats [-- файлы.jsonl.gz ...] [--limit N]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "route-stats.json");

const VANILLA_CHARACTERS = new Set(["IRONCLAD", "SILENT", "DEFECT", "REGENT", "NECROBINDER"]);
const FLOOR_BUCKETS = [3, 6, 9, 12]; // верхние границы; дальше — 13+
const HP_BUCKETS = [15, 25, 35, 50]; // HP до боя: ≤15, 16–25, 26–35, 36–50, 51+
const MAX_HIST = 120;
const MIN_CELL = 30; // клетки с меньшей выборкой не пишем — советник возьмёт более общий срез

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function characterOf(run) {
  return String(asArray(run.players)[0]?.character || "").replace(/^CHARACTER\./, "");
}

function eligibleRun(run = {}) {
  if (run.game_mode !== "standard") return false;
  if (asArray(run.players).length !== 1) return false;
  if (asArray(run.modifiers).length) return false;
  if (run.was_abandoned) return false;
  if (!VANILLA_CHARACTERS.has(characterOf(run))) return false;
  return Array.isArray(run.map_point_history);
}

function band(ascension) {
  const a = num(ascension);
  return a >= 10 ? "high" : a >= 5 ? "mid" : "low";
}

function bucketOf(value, bounds) {
  let i = 0;
  while (i < bounds.length && value > bounds[i]) i += 1;
  return i;
}

function newDist() {
  return { n: 0, sum: 0, deaths: 0, hist: new Array(MAX_HIST + 1).fill(0) };
}

function addDist(dist, value, died) {
  dist.n += 1;
  dist.sum += value;
  if (died) dist.deaths += 1;
  dist.hist[Math.max(0, Math.min(MAX_HIST, Math.round(value)))] += 1;
}

function quantile(dist, q) {
  const target = dist.n * q;
  let acc = 0;
  for (let i = 0; i <= MAX_HIST; i += 1) {
    acc += dist.hist[i];
    if (acc >= target) return i;
  }
  return MAX_HIST;
}

function summarize(dist) {
  if (!dist || dist.n < MIN_CELL) return null;
  return {
    n: dist.n,
    mean: Math.round((dist.sum / dist.n) * 10) / 10,
    p50: quantile(dist, 0.5),
    p80: quantile(dist, 0.8),
    deathRate: Math.round((dist.deaths / dist.n) * 1000) / 1000
  };
}

function emptyActStats() {
  return {
    fights: { monster: [], elite: [], unknown_monster: [] },
    boss: newDist(),
    death: { monster: [], elite: [], boss: [] },
    rest: { n: 0, heal: 0, healed: 0, healedFrac: 0 },
    unknown: { n: 0, event: 0, monster: 0, shop: 0, treasure: 0, damage: 0, gold: 0 },
    gold: { monsterN: 0, monster: 0, eliteN: 0, elite: 0, eliteRelics: 0, treasureN: 0, treasure: 0, treasureRelics: 0 },
    shop: { n: 0, spent: 0, goldBefore: 0, spentAny: 0 }
  };
}

function slot(list, index) {
  if (!list[index]) list[index] = newDist();
  return list[index];
}

function createAccumulator() {
  return { cells: new Map(), counters: { lines: 0, parsed: 0, eligible: 0, wins: 0 } };
}

function cellFor(acc, character, bandKey, act) {
  const key = `${character}|${bandKey}|${act}`;
  if (!acc.cells.has(key)) acc.cells.set(key, emptyActStats());
  return acc.cells.get(key);
}

function pickedRelics(stats) {
  return asArray(stats.relic_choices).filter((r) => r && r.was_picked).length;
}

function addRun(acc, run) {
  if (!eligibleRun(run)) return;
  acc.counters.eligible += 1;
  if (run.win) acc.counters.wins += 1;
  const character = characterOf(run);
  const bandKey = band(run.ascension);
  const history = asArray(run.map_point_history);
  const killed = !run.win && run.killed_by_encounter && run.killed_by_encounter !== "NONE.NONE";
  const lastAct = history.length - 1;
  history.forEach((points, actIndex) => {
    if (actIndex > 2) return;
    const act = actIndex + 1;
    const list = asArray(points);
    const targets = [cellFor(acc, character, bandKey, act), cellFor(acc, "ALL", bandKey, act)];
    list.forEach((point, index) => {
      const stats = asArray(point?.player_stats)[0];
      if (!stats) return;
      const type = point.map_point_type;
      const roomType = asArray(point.rooms)[0]?.room_type || null;
      const dmg = Math.max(0, num(stats.damage_taken));
      const maxHp = num(stats.max_hp);
      const hpBefore = Math.max(0, num(stats.current_hp) + dmg - num(stats.hp_healed));
      const died = Boolean(killed && actIndex === lastAct && index === list.length - 1);
      const fb = bucketOf(index, FLOOR_BUCKETS);
      const hb = bucketOf(hpBefore, HP_BUCKETS);
      for (const cell of targets) {
        if (type === "monster") {
          addDist(slot(cell.fights.monster, fb), dmg, died);
          addDist(slot(cell.death.monster, hb), dmg, died);
          cell.gold.monsterN += 1;
          cell.gold.monster += num(stats.gold_gained);
        } else if (type === "elite") {
          addDist(slot(cell.fights.elite, fb), dmg, died);
          addDist(slot(cell.death.elite, hb), dmg, died);
          cell.gold.eliteN += 1;
          cell.gold.elite += num(stats.gold_gained);
          cell.gold.eliteRelics += pickedRelics(stats);
        } else if (type === "boss") {
          addDist(cell.boss, dmg, died);
          addDist(slot(cell.death.boss, hb), dmg, died);
        } else if (type === "rest_site") {
          cell.rest.n += 1;
          if (asArray(stats.rest_site_choices).includes("HEAL")) {
            cell.rest.heal += 1;
            cell.rest.healed += num(stats.hp_healed);
            if (maxHp > 0) cell.rest.healedFrac += num(stats.hp_healed) / maxHp;
          }
        } else if (type === "treasure") {
          cell.gold.treasureN += 1;
          cell.gold.treasure += num(stats.gold_gained);
          cell.gold.treasureRelics += pickedRelics(stats);
        } else if (type === "shop") {
          cell.shop.n += 1;
          cell.shop.spent += num(stats.gold_spent);
          cell.shop.goldBefore += num(stats.current_gold) + num(stats.gold_spent) - num(stats.gold_gained);
          if (num(stats.gold_spent) > 0) cell.shop.spentAny += 1;
        } else if (type === "unknown") {
          const u = cell.unknown;
          u.n += 1;
          u.damage += dmg;
          u.gold += num(stats.gold_gained);
          if (roomType === "monster") {
            u.monster += 1;
            addDist(slot(cell.fights.unknown_monster, fb), dmg, died);
            addDist(slot(cell.death.monster, hb), dmg, died);
          } else if (roomType === "shop") u.shop += 1;
          else if (roomType === "treasure") u.treasure += 1;
          else u.event += 1;
        }
      }
    });
  });
}

function round(value, digits = 2) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function finalizeCell(cell) {
  const fights = {};
  for (const [kind, list] of Object.entries(cell.fights)) {
    fights[kind] = Array.from({ length: FLOOR_BUCKETS.length + 1 }, (_, i) => summarize(list[i]));
  }
  const death = {};
  for (const [kind, list] of Object.entries(cell.death)) {
    death[kind] = Array.from({ length: HP_BUCKETS.length + 1 }, (_, i) => summarize(list[i]));
  }
  const r = cell.rest;
  const u = cell.unknown;
  const g = cell.gold;
  const s = cell.shop;
  return {
    fights,
    boss: summarize(cell.boss),
    death,
    rest: r.n >= MIN_CELL
      ? { n: r.n, healShare: round(r.heal / r.n), healMean: r.heal ? round(r.healed / r.heal, 1) : null, healFrac: r.heal ? round(r.healedFrac / r.heal, 3) : null }
      : null,
    unknown: u.n >= MIN_CELL
      ? {
        n: u.n,
        event: round(u.event / u.n),
        monster: round(u.monster / u.n),
        shop: round(u.shop / u.n),
        treasure: round(u.treasure / u.n),
        damageMean: round(u.damage / u.n, 1),
        goldMean: round(u.gold / u.n, 1)
      }
      : null,
    gold: {
      monster: g.monsterN >= MIN_CELL ? round(g.monster / g.monsterN, 1) : null,
      elite: g.eliteN >= MIN_CELL ? round(g.elite / g.eliteN, 1) : null,
      eliteRelics: g.eliteN >= MIN_CELL ? round(g.eliteRelics / g.eliteN) : null,
      treasure: g.treasureN >= MIN_CELL ? round(g.treasure / g.treasureN, 1) : null,
      treasureRelics: g.treasureN >= MIN_CELL ? round(g.treasureRelics / g.treasureN) : null
    },
    shop: s.n >= MIN_CELL
      ? { n: s.n, spentMean: round(s.spent / s.n, 1), spentShare: round(s.spentAny / s.n), goldBeforeMean: round(s.goldBefore / s.n, 1) }
      : null
  };
}

function buildTable(acc, sources) {
  const characters = {};
  for (const [key, cell] of acc.cells) {
    const [character, bandKey, act] = key.split("|");
    characters[character] ??= {};
    characters[character][bandKey] ??= {};
    characters[character][bandKey][act] = finalizeCell(cell);
  }
  return {
    generatedAt: new Date().toISOString(),
    source: "Spire Codex run export (local cache)",
    sources,
    runs: acc.counters,
    floorBuckets: FLOOR_BUCKETS,
    hpBuckets: HP_BUCKETS,
    bands: { low: "A0-4", mid: "A5-9", high: "A10+" },
    minCell: MIN_CELL,
    notes: [
      "fights: потеря HP за этаж (damage_taken) по корзинам индекса этажа в акте (Ancient = 0)",
      "death: доля смертей в бою по корзинам HP до боя (current_hp + damage_taken - hp_healed)",
      "unknown_monster: бой, выпавший на «?»"
    ],
    characters
  };
}

async function processFile(acc, file, limit) {
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (limit && acc.counters.lines >= limit) break;
    acc.counters.lines += 1;
    if (!line) continue;
    let run;
    try {
      run = JSON.parse(line);
      acc.counters.parsed += 1;
    } catch {
      continue;
    }
    addRun(acc, run);
    if (acc.counters.lines % 100000 === 0) {
      console.log(`  ${acc.counters.lines} lines, ${acc.counters.eligible} eligible`);
    }
  }
  input.destroy();
}

async function main() {
  const args = process.argv.slice(2);
  let limit = 0;
  const files = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--limit") limit = Number(args[++i]) || 0;
    else files.push(path.resolve(args[i]));
  }
  if (!files.length) {
    for (const name of fs.existsSync(CACHE_DIR) ? fs.readdirSync(CACHE_DIR) : []) {
      if (/^runs-.*\.jsonl\.gz$/.test(name)) files.push(path.join(CACHE_DIR, name));
    }
  }
  if (!files.length) {
    console.error(`build-route-stats: нет выгрузок в ${path.relative(PROJECT_ROOT, CACHE_DIR)} (см. docs/development.md)`);
    process.exit(1);
  }
  const t0 = Date.now();
  const acc = createAccumulator();
  for (const file of files) {
    console.log(`build-route-stats: ${path.basename(file)}`);
    await processFile(acc, file, limit);
  }
  const table = buildTable(acc, files.map((f) => path.basename(f)));
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(table)}\n`);
  const size = fs.statSync(OUTPUT_PATH).size;
  console.log(`build-route-stats: ${acc.counters.eligible} eligible runs in ${Math.round((Date.now() - t0) / 1000)}s → ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} (${(size / 1024).toFixed(0)} KiB)`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exit(1);
  });
}

module.exports = { addRun, buildTable, createAccumulator, eligibleRun, band, bucketOf };
