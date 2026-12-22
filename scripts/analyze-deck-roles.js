#!/usr/bin/env node
"use strict";

// Проверка правил «чего не хватает колоде» (гайды Jorbs, Baalorlord, Untapped)
// на обучающей части выгрузки Spire Codex. Для каждого показа карты с ролью R
// (src/advisor/deck-profile.js) сравниваем «взяли» с ожидаемой долей взятия по
// клетке «акт × размер колоды» (data/codex-context.json) в разрезе профиля
// колоды на момент выбора: число карт быстрого урона, доля блока, усиление,
// длина цикла, урон по группе, улучшенная ли предложенная карта.
// Результат пишется в data/deck-role-effects.json (Δ логита с усадкой) — его
// читает reward-scorer; правило без устойчивого эффекта получает 0.
//
// Запуск: node scripts/analyze-deck-roles.js [выгрузки.jsonl.gz ...] (~12 мин)

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");

const { cellIndex, deckBucket, eligibleRun, extractDecisions, isHoldout } = require("./build-codex-context");
const { classifyCard } = require("../src/advisor/deck-profile");
const { getAllCards } = require("../src/advisor/card-db");
const { BAND_RULES, bandFor } = require("../src/advisor/deck-needs");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT = path.join(PROJECT_ROOT, "data", "deck-role-effects.json");
const CELL_PRIOR_OFFERS = 50;
// Усадка эффекта корзины к нулю (псевдо-показы с Δ = 0).
const EFFECT_PRIOR_OFFERS = 2000;
const TIER = "a10";

function logit(p) {
  const c = Math.min(0.995, Math.max(0.005, p));
  return Math.log(c / (1 - c));
}

async function main(argv) {
  const table = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "data", "codex-context.json"), "utf8"));
  const files = argv.length ? argv : fs.readdirSync(CACHE_DIR).filter((n) => /^runs-.*\.jsonl\.gz$/.test(n)).sort().map((n) => path.join(CACHE_DIR, n));
  const info = new Map();
  for (const card of getAllCards()) {
    const c = classifyCard(card);
    info.set(c.key, c);
  }
  const roleInfo = (key) => info.get(key) || { roles: [], basic: /^(STRIKE|DEFEND)_/.test(key), draw: 0 };
  const acc = {};
  const add = (rule, band, act, took, expected) => {
    for (const a of [`act${act}`, "all"]) {
      const k = `${rule}|${band}|${a}`;
      const e = acc[k] || (acc[k] = { o: 0, p: 0, e: 0 });
      e.o += 1; e.p += took; e.e += expected;
    }
  };
  let runs = 0;
  for (const file of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      let run;
      try { run = JSON.parse(line); } catch { continue; }
      if (!eligibleRun(run) || isHoldout(run) || Number(run.ascension) < 10) continue;
      runs += 1;
      const character = run.players[0].character.replace(/^CHARACTER\./, "");
      const stats = table.tiers[TIER][character];
      if (!stats) continue;
      for (const d of extractDecisions(run)) {
        const profile = { size: d.deck.length, damage: 0, aoe: 0, block: 0, scaling: 0, drawCards: 0 };
        for (const key of d.deck) {
          const c = roleInfo(key);
          if (c.draw > 0) profile.drawCards += 1;
          for (const role of c.roles) {
            if (role === "damage" && c.basic) continue;
            if (role === "draw") continue;
            profile[role] += 1;
          }
        }
        profile.blockShare = profile.size ? profile.block / profile.size : 0;
        profile.cycleLength = Math.max(0, profile.size - profile.drawCards) / 5;
        const cell = cellIndex(d.act, deckBucket(d.deck.length));
        d.offered.forEach((key, i) => {
          const row = stats.cards[key];
          if (!row) return;
          const [o, p, , cells] = row;
          const expected = (cells[cell * 2 + 1] + CELL_PRIOR_OFFERS * (p / o)) / (cells[cell * 2] + CELL_PRIOR_OFFERS);
          const took = d.pickedKey === key ? 1 : 0;
          const candidate = { ...roleInfo(key), upgraded: !!d.offeredUpgraded?.[i] };
          for (const rule of Object.keys(BAND_RULES)) {
            const band = bandFor(rule, candidate, profile);
            if (band !== null) add(rule, band, d.act, took, expected);
          }
        });
      }
    }
  }
  const effects = {};
  console.log("правило | корзина | акт | показов | взяли | ожидалось | Δ логита (сырой → с усадкой)");
  for (const key of Object.keys(acc).sort()) {
    const [rule, band, act] = key.split("|");
    const a = acc[key];
    const raw = logit(a.p / a.o) - logit(a.e / a.o);
    const shrunk = raw * a.o / (a.o + EFFECT_PRIOR_OFFERS);
    console.log(`${rule} | ${band} | ${act} | ${a.o} | ${(a.p / a.o * 100).toFixed(1)}% | ${(a.e / a.o * 100).toFixed(1)}% | ${raw.toFixed(3)} → ${shrunk.toFixed(3)}`);
    ((effects[rule] ||= {})[band] ||= {})[act] = { offered: a.o, picked: a.p, expected: Math.round(a.e * 10) / 10, delta: Math.round(shrunk * 1000) / 1000 };
  }
  fs.writeFileSync(OUTPUT, `${JSON.stringify({ generatedAt: new Date().toISOString(), tier: TIER, runs, effectPriorOffers: EFFECT_PRIOR_OFFERS, effects }, null, 1)}\n`);
  console.log(`${runs} runs → ${path.relative(PROJECT_ROOT, OUTPUT)}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`analyze-deck-roles: ${error.stack || error.message}`);
  process.exit(1);
});
