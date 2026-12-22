#!/usr/bin/env node
"use strict";

// One pass over the downloaded Spire Codex export → a compact cache of event and
// Ancient decisions (scripts/analyze-event-options.js). No network.
//
// Cache line: { c: character, a: ascension, w: 0|1, o: 1 = holdout (same split as
// build-codex-context.js), h: half 0|1, n: [decisions] }. A decision:
//   { e: event id, f: floor, t: act, hp, mh, g: gold, d: deck size, k: curses,
//     b: starter Strikes/Defends left, p: [option keys picked, in order],
//     s: [offered option keys] — Ancients only, x: [original cards transformed],
//     y: [cards gained], r: [relics gained], q: { curse gained: floor removed | 0 } }.
// State is the one BEFORE the event (previous map point + what was gained since).
// player_token, seed and run_hash are not copied.
//
// Usage: node scripts/extract-event-runs.js [files.jsonl.gz ...]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const readline = require("node:readline");
const { eligibleRun, isHoldout, runKey } = require("./build-codex-context");
const { halfOf } = require("./extract-synergy-runs");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(PROJECT_ROOT, "data", "cache", "codex-runs");
const OUTPUT_PATH = path.join(CACHE_DIR, "event-runs.jsonl.gz");

// Starter decks: [Strikes + Defends, all cards] (game code, Models.Characters).
const STARTERS = { IRONCLAD: [9, 10], SILENT: [10, 12], DEFECT: [8, 10], REGENT: [8, 10], NECROBINDER: [8, 10] };
const ASCENDERS_BANE = 5;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function strip(id) {
  return String(id || "").replace(/^(CARD|RELIC|CHARACTER|EVENT|POTION)\./, "");
}

const isBasic = (key) => /^(STRIKE|DEFEND)_/.test(key);

// "X.pages.INITIAL.options.Y.title" → "INITIAL.Y"; "NEW_LEAF.title" → "NEW_LEAF".
function choiceKey(title) {
  const key = String(title?.key || "");
  const m = key.match(/\.pages\.(.+)\.options\.(.+)\.title$/);
  return m ? `${m[1]}.${m[2]}` : key.replace(/\.title$/, "");
}

function compactRun(run, curses) {
  const player = asArray(run.players)[0] || {};
  const character = strip(player.character);
  const ascension = Number(run.ascension) || 0;
  const [basics, size] = STARTERS[character];
  const state = { hp: 0, mh: 0, g: 0, d: size, k: 0, b: basics };
  if (ascension >= ASCENDERS_BANE) { state.d += 1; state.k += 1; }
  const decisions = [];
  const pendingCurses = [];
  let floor = 0;
  asArray(run.map_point_history).forEach((points, actIndex) => {
    for (const point of asArray(points)) {
      floor += 1;
      const stat = asArray(point?.player_stats)[0];
      if (!stat) continue;
      const event = asArray(point.rooms).map((r) => String(r?.model_id || "")).find((id) => id.startsWith("EVENT."));
      const offered = asArray(stat.ancient_choice);
      const picked = asArray(stat.event_choices).map((c) => choiceKey(c.title));
      const transformed = asArray(stat.cards_transformed);
      if (event && (picked.length || offered.length)) {
        const row = { e: strip(event), f: floor, t: actIndex + 1, ...state, p: picked };
        if (offered.length) {
          row.s = offered.map((o) => String(o.TextKey || ""));
          row.p = offered.filter((o) => o.was_chosen).map((o) => String(o.TextKey || ""));
        }
        if (transformed.length) row.x = transformed.map((t) => strip(t.original_card?.id));
        const gained = asArray(stat.cards_gained).map((c) => strip(c.id));
        if (gained.length) row.y = gained;
        const relics = asArray(stat.relic_choices).filter((c) => c.was_picked).map((c) => strip(c.choice));
        if (relics.length) row.r = relics;
        for (const key of gained) {
          if (!curses.has(key)) continue;
          row.q = { ...row.q, [key]: 0 };
          pendingCurses.push({ row, key });
        }
        decisions.push(row);
      }
      for (const card of asArray(stat.cards_removed)) {
        const i = pendingCurses.findIndex((p) => p.key === strip(card.id) && p.row.f < floor);
        if (i >= 0) { pendingCurses[i].row.q[pendingCurses[i].key] = floor; pendingCurses.splice(i, 1); }
      }
      const add = (id, sign) => {
        const key = strip(id);
        state.d += sign;
        if (curses.has(key)) state.k += sign;
        if (isBasic(key)) state.b += sign;
      };
      asArray(stat.cards_gained).forEach((c) => add(c.id, 1));
      asArray(stat.cards_removed).forEach((c) => add(c.id, -1));
      transformed.forEach((t) => { add(t.original_card?.id, -1); add(t.final_card?.id, 1); });
      state.hp = Number(stat.current_hp) || 0;
      state.mh = Number(stat.max_hp) || 0;
      state.g = Number(stat.current_gold) || 0;
    }
  });
  return { c: character, a: ascension, w: run.win ? 1 : 0, o: isHoldout(run) ? 1 : 0, h: halfOf(run), n: decisions };
}

// Codex card index: { KEY: { type, ... } }.
function loadCurses() {
  const cards = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "data", "codex-metrics.json"), "utf8")).cards.index;
  return new Set(Object.keys(cards).filter((key) => cards[key].type === "Curse"));
}

async function main(argv) {
  const files = argv.length
    ? argv.map((f) => path.resolve(f))
    : fs.readdirSync(CACHE_DIR).filter((n) => /^runs-.*\.jsonl\.gz$/.test(n)).sort().map((n) => path.join(CACHE_DIR, n));
  const curses = loadCurses();
  const out = zlib.createGzip();
  const sink = fs.createWriteStream(OUTPUT_PATH);
  out.pipe(sink);
  const seen = new Set();
  const t0 = Date.now();
  for (const f of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line) continue;
      let run;
      try { run = JSON.parse(line); } catch { continue; }
      if (!eligibleRun(run)) continue;
      const key = runKey(run);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!out.write(`${JSON.stringify(compactRun(run, curses))}\n`)) await new Promise((r) => out.once("drain", r));
    }
  }
  await new Promise((resolve) => { sink.on("finish", resolve); out.end(); });
  console.log(`extract-event-runs: ${seen.size} runs → ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} in ${Math.round((Date.now() - t0) / 1000)}s`);
}

module.exports = { compactRun, choiceKey };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`extract-event-runs: ${error.stack || error.message}`);
    process.exit(1);
  });
}
