#!/usr/bin/env node
"use strict";

// Проверка ручной поправки за риск по HP на выгрузке Spire Codex: зависит ли
// выбор карт со стоимостью в HP (и лечения) от HP в момент выбора. Для каждого
// показа такой карты сравниваем «взяли» с ожидаемой долей взятия по клетке
// «акт × размер колоды» из data/codex-context.json, по корзинам HP.
// Только обучающие забеги (отложенные пропускаются). Результат 2026-12-20 —
// в комментарии к поправке в src/advisor/reward-scorer.js.
//
// Запуск: node scripts/analyze-hp-risk.js [выгрузки.jsonl.gz ...] (~10 мин)

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");

const { cellIndex, deckBucket, eligibleRun, extractDecisions, isHoldout } = require("./build-codex-context");
const { getAllCards } = require("../src/advisor/card-db");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const CELL_PRIOR_OFFERS = 50;

function cardKey(card) {
  return String(card.id || "").replace(/^CARD\./, "");
}

function groups() {
  const all = getAllCards();
  const hasTag = (c, t) => (c.tags || []).includes(t);
  return {
    HP: new Set(all.filter((c) => hasTag(c, "hp-cost") || /lose .*hp/i.test(c.description || "")).map(cardKey)),
    HEAL: new Set(all.filter((c) => hasTag(c, "heal")).map(cardKey))
  };
}

function hpBand(ratio) {
  return ratio < 0.35 ? "<35%" : ratio < 0.55 ? "35–55%" : ratio < 0.65 ? "55–65%" : "65%+";
}

function logit(p) {
  const c = Math.min(0.995, Math.max(0.005, p));
  return Math.log(c / (1 - c));
}

async function main(argv) {
  const table = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "data", "codex-context.json"), "utf8"));
  const files = argv.length ? argv : fs.readdirSync(CACHE_DIR).filter((n) => /^runs-.*\.jsonl\.gz$/.test(n)).map((n) => path.join(CACHE_DIR, n));
  const { HP, HEAL } = groups();
  const acc = {};
  const add = (key, took, expected, win) => {
    const a = acc[key] || (acc[key] = { o: 0, p: 0, e: 0, wp: 0, n: 0, wn: 0 });
    a.o += 1; a.p += took; a.e += expected;
    if (took && win) a.wp += 1;
    if (!took) { a.n += 1; if (win) a.wn += 1; }
  };
  const expectedRate = (tier, character, key, act, size) => {
    const row = table.tiers[tier]?.[character]?.cards?.[key];
    if (!row) return null;
    const [o, p, , cells] = row;
    const i = cellIndex(act, deckBucket(size));
    return (cells[i * 2 + 1] + CELL_PRIOR_OFFERS * (p / o)) / (cells[i * 2] + CELL_PRIOR_OFFERS);
  };
  for (const file of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      let run;
      try { run = JSON.parse(line); } catch { continue; }
      if (!eligibleRun(run) || isHoldout(run)) continue;
      const character = run.players[0].character.replace(/^CHARACTER\./, "");
      const tiers = Number(run.ascension) >= 10 ? ["a10", "all"] : ["all"];
      for (const d of extractDecisions(run)) {
        if (!(d.maxHp > 0)) continue;
        const band = hpBand(d.hp / d.maxHp);
        for (const key of new Set(d.offered)) {
          const group = HP.has(key) ? "HP" : HEAL.has(key) ? "HEAL" : null;
          if (!group) continue;
          const took = d.pickedKey === key ? 1 : 0;
          for (const tier of tiers) {
            const expected = expectedRate(tier, character, key, d.act, d.deck.length);
            if (expected === null) continue;
            add(`${tier} ${group} HP${band}`, took, expected, run.win);
            if (group === "HP" && d.pointType === "boss") add(`${tier} HP-boss HP${band}`, took, expected, run.win);
            if (key === "OFFERING") add(`${tier} OFFERING HP${band}`, took, expected, run.win);
          }
        }
      }
    }
  }
  console.log("срез | показов | взяли | ожидалось | Δ логита | винрейт взявших | винрейт не взявших");
  for (const key of Object.keys(acc).sort()) {
    const a = acc[key];
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    console.log(`${key} | ${a.o} | ${pct(a.p / a.o)} | ${pct(a.e / a.o)} | ${(logit(a.p / a.o) - logit(a.e / a.o)).toFixed(2)} | ${a.p ? pct(a.wp / a.p) : "-"} | ${a.n ? pct(a.wn / a.n) : "-"}`);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`analyze-hp-risk: ${error.stack || error.message}`);
  process.exit(1);
});
