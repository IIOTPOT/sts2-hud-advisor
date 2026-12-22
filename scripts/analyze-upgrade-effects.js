#!/usr/bin/env node
"use strict";

// Насколько улучшение меняет конкретную карту. Общий бонус «карта уже улучшена»
// (data/deck-role-effects.json, правило upgraded) — среднее по всем картам. Здесь
// для каждой карты персонажа на обучающей части выгрузки Spire Codex (A10+)
// сравниваем, как часто её берут улучшенной и обычной, относительно ожидаемой
// доли взятия по клетке «акт × размер колоды» (data/codex-context.json):
//   подъём карты = Δ(улучшенная) − Δ(обычная), Δ = logit(взяли) − logit(ожидалось).
// Поправка карты = (подъём карты − общий подъём) с усадкой к 0 по числу показов;
// её читает deck-needs.js и прибавляет к общему бонусу улучшенной карты.
// Устойчивость проверяется на двух половинах забегов (чёт/нечет хэша).
// Заодно — зачарования предложенной карты (Nimble от Fresnel Lens и т.п.):
// взятие зачарованной карты против ожидаемого для этой же карты без зачарования
// (клетка акта × поправка карты по обычным показам той же степени улучшения).
//
// Запуск: node scripts/analyze-upgrade-effects.js [выгрузки.jsonl.gz ...] (~12 мин)

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");

const { cellIndex, deckBucket, eligibleRun, extractDecisions, fnv1a, isHoldout, runKey } = require("./build-codex-context");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT = path.join(PROJECT_ROOT, "data", "upgrade-effects.json");
const CELL_PRIOR_OFFERS = 50;
// Усадка поправки карты к общему подъёму: псевдо-показы улучшенной карты.
const OFFSET_PRIOR_OFFERS = 400;
// Минимум показов улучшенной карты, чтобы записать поправку.
const MIN_UPGRADED_OFFERS = 60;
const OFFSET_CAP = 0.6;
const TIER = "a10";

function logit(p) {
  const c = Math.min(0.995, Math.max(0.005, p));
  return Math.log(c / (1 - c));
}

function newCell() {
  return { uo: 0, up: 0, ue: 0, bo: 0, bp: 0, be: 0 };
}

function addTo(cell, upgraded, took, expected) {
  if (upgraded) { cell.uo += 1; cell.up += took; cell.ue += expected; } else { cell.bo += 1; cell.bp += took; cell.be += expected; }
}

// Подъём (logit) улучшенной против обычной относительно ожидаемого по клетке.
function lift(c) {
  if (!c.uo || !c.bo) return null;
  return (logit(c.up / c.uo) - logit(c.ue / c.uo)) - (logit(c.bp / c.bo) - logit(c.be / c.bo));
}

function round(v, d = 3) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0; let sxx = 0; let syy = 0;
  for (let i = 0; i < n; i += 1) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

async function main(argv) {
  const table = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "data", "codex-context.json"), "utf8"));
  const files = argv.length ? argv : fs.readdirSync(CACHE_DIR).filter((n) => /^runs-.*\.jsonl\.gz$/.test(n)).sort().map((n) => path.join(CACHE_DIR, n));
  // acc[char][key] = { all, h0, h1 }; global[char] = { all, h0, h1 }
  const acc = {};
  const global = {};
  // ench[char][E][key][upgraded ? "u" : "b"] = { o, p, e }, e — ожидание клетки.
  const ench = {};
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
      const half = fnv1a(runKey(run)) % 2 ? "h1" : "h0";
      const g = global[character] || (global[character] = { all: newCell(), h0: newCell(), h1: newCell() });
      const byKey = acc[character] || (acc[character] = {});
      for (const d of extractDecisions(run)) {
        const cell = cellIndex(d.act, deckBucket(d.deck.length));
        d.offered.forEach((key, i) => {
          const row = stats.cards[key];
          if (!row) return;
          const [o, p, , cells] = row;
          const expected = (cells[cell * 2 + 1] + CELL_PRIOR_OFFERS * (p / o)) / (cells[cell * 2] + CELL_PRIOR_OFFERS);
          const took = d.pickedKey === key ? 1 : 0;
          const upgraded = Boolean(d.offeredUpgraded?.[i]);
          const c = byKey[key] || (byKey[key] = { all: newCell(), h0: newCell(), h1: newCell() });
          const enchantment = d.offeredEnchantment?.[i];
          if (enchantment) {
            const slot = (((ench[character] ||= {})[enchantment] ||= {})[key] ||= { u: { o: 0, p: 0, e: 0 }, b: { o: 0, p: 0, e: 0 } })[upgraded ? "u" : "b"];
            slot.o += 1; slot.p += took; slot.e += expected;
          }
          for (const part of ["all", half]) {
            addTo(c[part], upgraded, took, expected);
            addTo(g[part], upgraded, took, expected);
          }
        });
      }
    }
  }

  const out = {};
  const split = { x: [], y: [] };
  const offsets = [];
  for (const character of Object.keys(acc).sort()) {
    const gLift = lift(global[character].all) || 0;
    const gHalf = { h0: lift(global[character].h0) || 0, h1: lift(global[character].h1) || 0 };
    const cards = {};
    for (const [key, c] of Object.entries(acc[character])) {
      if (c.all.uo < MIN_UPGRADED_OFFERS || c.all.bo < MIN_UPGRADED_OFFERS) continue;
      const raw = lift(c.all);
      if (raw === null) continue;
      const shrink = c.all.uo / (c.all.uo + OFFSET_PRIOR_OFFERS);
      const offset = Math.max(-OFFSET_CAP, Math.min(OFFSET_CAP, (raw - gLift) * shrink));
      cards[key] = [c.all.uo, c.all.bo, round(raw), round(offset)];
      offsets.push({ character, key, uo: c.all.uo, raw, offset });
      const l0 = lift(c.h0);
      const l1 = lift(c.h1);
      if (l0 !== null && l1 !== null && c.h0.uo >= 100 && c.h1.uo >= 100) {
        split.x.push(l0 - gHalf.h0);
        split.y.push(l1 - gHalf.h1);
      }
    }
    out[character] = { globalLift: round(gLift), upgradedOffers: global[character].all.uo, cards };
    console.log(`${character}: общий подъём ${gLift.toFixed(3)} (показов улучшенных ${global[character].all.uo}), карт с поправкой ${Object.keys(cards).length}`);
  }
  // Зачарования: ожидание для зачарованного показа = клетка, сдвинутая на Δ
  // обычных показов этой карты той же степени улучшения.
  const enchantments = {};
  for (const [character, byE] of Object.entries(ench)) {
    for (const [enchantment, byKey] of Object.entries(byE)) {
      const t = (enchantments[enchantment] ||= { offered: 0, picked: 0, expected: 0, byCharacter: {} });
      const tc = (t.byCharacter[character] ||= { offered: 0, picked: 0, expected: 0 });
      for (const [key, slots] of Object.entries(byKey)) {
        const plain = acc[character][key].all;
        for (const kind of ["u", "b"]) {
          const s = slots[kind];
          if (!s.o) continue;
          const po = kind === "u" ? plain.uo : plain.bo;
          const pp = kind === "u" ? plain.up : plain.bp;
          const pe = kind === "u" ? plain.ue : plain.be;
          const shift = po >= 30 ? logit(pp / po) - logit(pe / po) : 0;
          const exp = 1 / (1 + Math.exp(-(logit(s.e / s.o) + shift))) * s.o;
          for (const target of [t, tc]) { target.offered += s.o; target.picked += s.p; target.expected += exp; }
        }
      }
    }
  }
  const enchantmentOut = {};
  console.log("зачарование | показов | взяли | ожидалось | Δ логита (сырой → с усадкой 2000)");
  for (const [id, t] of Object.entries(enchantments).sort((a, b) => b[1].offered - a[1].offered)) {
    const raw = logit(t.picked / t.offered) - logit(t.expected / t.offered);
    const shrunk = raw * t.offered / (t.offered + 2000);
    enchantmentOut[id] = { offered: t.offered, picked: t.picked, expected: round(t.expected, 1), rawDelta: round(raw), delta: round(shrunk) };
    console.log(`${id} | ${t.offered} | ${(t.picked / t.offered * 100).toFixed(1)}% | ${(t.expected / t.offered * 100).toFixed(1)}% | ${raw.toFixed(3)} → ${shrunk.toFixed(3)}`);
  }
  const r = pearson(split.x, split.y);
  console.log(`устойчивость: корреляция подъёма карты между половинами забегов r = ${r === null ? "—" : r.toFixed(3)} (n = ${split.x.length} карт с ≥100 показами улучшенной в каждой половине)`);
  offsets.sort((a, b) => b.offset - a.offset);
  const fmt = (o) => `${o.character}/${o.key} ${o.offset >= 0 ? "+" : ""}${o.offset.toFixed(2)} (сырой ${o.raw.toFixed(2)}, ${o.uo} показов)`;
  console.log("сильнее всего меняются от улучшения:\n  " + offsets.slice(0, 12).map(fmt).join("\n  "));
  console.log("почти не меняются:\n  " + offsets.slice(-12).map(fmt).join("\n  "));
  const doc = {
    generatedAt: new Date().toISOString(),
    tier: TIER,
    runs,
    offsetPriorOffers: OFFSET_PRIOR_OFFERS,
    offsetCap: OFFSET_CAP,
    splitHalfR: r === null ? null : round(r),
    fields: ["upgradedOffers", "baseOffers", "rawLift", "offset"],
    characters: out,
    enchantments: enchantmentOut
  };
  fs.writeFileSync(OUTPUT, `${JSON.stringify(doc)}\n`);
  console.log(`${runs} runs → ${path.relative(PROJECT_ROOT, OUTPUT)}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`analyze-upgrade-effects: ${error.stack || error.message}`);
  process.exit(1);
});
