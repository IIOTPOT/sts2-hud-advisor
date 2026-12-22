#!/usr/bin/env node
"use strict";

// Event and Ancient (Neow) options by win rate → data/event-options.json.
// Reads the compact cache of scripts/extract-event-runs.js. No network.
//
// Method:
// 1. A decision is one page of one event: options of the same page are compared with
//    each other only. An Ancient is one page (its offer is random, so the picks of all
//    its runs are compared together).
// 2. Expected win chance of every run at that page: logistic regression on what was true
//    BEFORE the pick — character, ascension, act, floor, HP share, Gold, deck size,
//    curses, starter cards. No option enters the model.
// 3. Option effect: score test of "picked this" against the rest of the page:
//    U = Σ(x − s)(y − p), V = Σw(x − s)², log-odds = U / V, z = U / √V. Shown as the
//    difference from the page's AVERAGE pick: log-odds × (1 − share), in win-rate points.
// 4. By character: same test inside the character, shrunk to the common effect.
//    By condition (HP share, Gold, act, curses): difference of the effect between the
//    condition and its complement.
// 5. Multiple comparisons: Benjamini–Hochberg over each family, plus the same sign on
//    both halves of the runs. Then a check on held-out runs that no estimate has seen.
// 6. Ancients: the offer is random, so it is an experiment free of "strong players pick
//    better options". Instrumental estimate: the outcome is regressed on the mix of picks
//    expected from the offered set. Slope of the experiment on the plain effects = the
//    selection discount; the final Ancient effect = discounted plain effect as a prior
//    + the experiment. Events have no random offer: they get the same discount.
//
// Usage: node scripts/analyze-event-options.js [--json]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_PATH = path.join(PROJECT_ROOT, "data", "cache", "codex-runs", "event-runs.jsonl.gz");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "event-options.json");

const CHARACTERS = ["IRONCLAD", "SILENT", "DEFECT", "REGENT", "NECROBINDER"];
const MIN_PICKED = 200; // fewer picks → "no data"
const MIN_PAGE = 400;
const POOL_PRIOR = 25; // effect ~ N(0, 0.2²) log-odds
const CHARACTER_PRIOR = 100; // character's deviation from the common effect ~ N(0, 0.1²)
const FDR_Q = 0.05;
const MIN_CONDITION = 300;
const EXPERIMENT_TAU = 1; // win-rate points the plain effect may miss per Ancient option

const CONDITIONS = {
  hpLow: (d) => d.hp / Math.max(1, d.mh) < 0.5,
  goldRich: (d) => d.g >= 150,
  act1: (d) => d.t === 1,
  act3: (d) => d.t === 3,
  cursed: (d) => d.k > 0,
  bigDeck: (d) => d.d >= 20
};

function readRuns() {
  return zlib.gunzipSync(fs.readFileSync(CACHE_PATH), { maxOutputLength: 2 ** 31 }).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

// "INITIAL.PICK" → page "INITIAL"; Ancients have no page.
function pageOf(key) {
  const i = key.lastIndexOf(".");
  return i < 0 ? "" : key.slice(0, i);
}

// Decisions touched by other mods: foreign options, or a Neow offer that is not 3 relics.
function modded(d) {
  if (d.e === "NEOW" && d.s?.length !== 3) return true;
  if (d.s && d.s.length > 3) return true;
  return [...d.p, ...(d.s || [])].some((key) => key.includes("-"));
}

// The menu a pick was made from. Usually the page of its key; in chains the way out is
// recorded under another page than the way on.
function menuOf(d, i) {
  const key = d.p[i];
  const page = pageOf(key);
  if (d.e === "ENDLESS_CONVEYOR" && page === "INITIAL") return "ALL";
  if (i === 0) return page;
  const before = d.p[i - 1];
  const last = before.slice(before.lastIndexOf(".") + 1);
  if (d.e === "SLIPPERY_BRIDGE" && key.endsWith(".OVERCOME")) return last;
  if (d.e === "TABLET_OF_TRUTH" && key.endsWith(".GIVE_UP")) return last === "DECIPHER_1" ? last : `DECIPHER_${Number(pageOf(before).slice(9)) + 1}`;
  return page;
}

// → Map "EVENT|PAGE" → [{ run, d, key }]
function decisionsByPage(runs) {
  const pages = new Map();
  for (const run of runs) {
    const seen = new Set();
    for (const d of run.n) {
      if (/-/.test(d.e) || modded(d)) continue; // other mods
      for (let i = 0; i < d.p.length; i += 1) {
        const key = d.p[i];
        const id = `${d.e}|${d.s ? "" : menuOf(d, i)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!pages.has(id)) pages.set(id, []);
        pages.get(id).push({ run, d, key: d.s ? key : key.slice(key.lastIndexOf(".") + 1) });
      }
    }
  }
  // Ancient rows without the offered set (a few broken records) cannot be used.
  for (const [id, rows] of pages) if (rows.filter((r) => r.d.s).length > rows.length / 2) pages.set(id, rows.filter((r) => r.d.s));
  return pages;
}

const clip = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function controls({ run, d }) {
  const start = d.e === "NEOW"; // Neow: the state is the same for everyone, HP is not set yet
  const x = [1];
  for (const c of CHARACTERS.slice(1)) x.push(run.c === c ? 1 : 0);
  for (const c of CHARACTERS) x.push(run.c === c ? run.a / 10 : 0);
  x.push(run.a === 0 ? 1 : 0, run.a >= 10 ? 1 : 0);
  if (!start) {
    const hp = clip(d.hp / Math.max(1, d.mh), 0, 1) - 0.7;
    const size = (clip(d.d, 5, 50) - 16) / 6;
    x.push(d.t === 2 ? 1 : 0, d.t >= 3 ? 1 : 0, (clip(d.f, 1, 55) - 15) / 10, hp, hp * hp, (clip(d.g, 0, 500) - 150) / 100,
      (clip(d.mh, 30, 150) - 75) / 15, size, size * size, clip(d.k, 0, 4), clip(d.b, 0, 12) / 5);
  }
  return x;
}

function solve(a, b) {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i += 1) {
    let p = i;
    for (let r = i + 1; r < n; r += 1) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r;
    [m[i], m[p]] = [m[p], m[i]];
    for (let r = 0; r < n; r += 1) {
      if (r === i) continue;
      const f = m[r][i] / m[i][i];
      for (let c = i; c <= n; c += 1) m[r][c] -= f * m[i][c];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

function fitControls(rows) {
  const n = rows[0].x.length;
  let beta = new Array(n).fill(0);
  for (let iter = 0; iter < 12; iter += 1) {
    const g = beta.map((b) => -b);
    const h = beta.map((_, i) => beta.map((__, j) => (i === j ? 1 : 0)));
    for (const r of rows) {
      let eta = 0;
      for (let i = 0; i < n; i += 1) eta += beta[i] * r.x[i];
      const p = 1 / (1 + Math.exp(-eta));
      const w = p * (1 - p);
      for (let i = 0; i < n; i += 1) {
        if (!r.x[i]) continue;
        g[i] += r.x[i] * (r.y - p);
        for (let j = 0; j <= i; j += 1) h[i][j] += w * r.x[i] * r.x[j];
      }
    }
    for (let i = 0; i < n; i += 1) for (let j = 0; j < i; j += 1) h[j][i] = h[i][j];
    const step = solve(h, g);
    beta = beta.map((b, i) => b + step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-5) break;
  }
  return beta;
}

function applyModel(rows, beta) {
  for (const r of rows) {
    let eta = 0;
    for (let i = 0; i < beta.length; i += 1) eta += beta[i] * r.x[i];
    r.p = 1 / (1 + Math.exp(-eta));
    r.w = r.p * (1 - r.p);
  }
}

// Score test of "picked key" inside rows.
function effect(rows, key) {
  let w = 0; let wx = 0; let n = 0; let ux = 0; let u = 0;
  for (const r of rows) {
    const x = r.key === key ? 1 : 0;
    w += r.w; u += r.y - r.p;
    if (x) { wx += r.w; n += 1; ux += r.y - r.p; }
  }
  const s = w ? wx / w : 0;
  const v = wx * (1 - s);
  return { n, s, U: ux - s * u, V: v, b: v > 0 ? (ux - s * u) / v : 0, z: v > 0 ? (ux - s * u) / Math.sqrt(v) : 0 };
}

function pValue(z) {
  const a = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * a);
  return ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
}

function markFdr(items, q = FDR_Q) {
  const sorted = items.slice().sort((a, b) => a.pv - b.pv);
  let cut = -1;
  sorted.forEach((item, i) => { if (item.pv <= (q * (i + 1)) / sorted.length) cut = i; });
  sorted.forEach((item, i) => { item.fdr = i <= cut; });
}

// Luce choice weights: P(pick k | offer S) = v_k / Σ v_S. Fitted per character.
function luceWeights(rows) {
  const v = new Map();
  const picks = new Map();
  for (const r of rows) { for (const k of r.d.s) v.set(k, 1); picks.set(r.key, (picks.get(r.key) || 0) + 1); }
  for (let iter = 0; iter < 25; iter += 1) {
    const den = new Map();
    for (const r of rows) {
      const inv = 1 / r.d.s.reduce((s, k) => s + v.get(k), 0);
      for (const k of r.d.s) den.set(k, (den.get(k) || 0) + inv);
    }
    for (const k of v.keys()) v.set(k, ((picks.get(k) || 0) + 0.5) / den.get(k));
  }
  return v;
}

// Experiment on random offers. plain: { key: pp from the plain effects }.
// → { slope, slopeSe, effects: { key: { pp, half } } } in win-rate points.
function offerExperiment(rows, plain, keys) {
  const index = new Map(keys.map((k, i) => [k, i]));
  const n = keys.length;
  const h = keys.map(() => new Array(n).fill(0));
  const g = new Array(n).fill(0);
  const mean = new Array(n).fill(0);
  const mixes = [];
  for (const c of CHARACTERS) {
    const own = rows.filter((r) => r.run.c === c);
    const v = luceWeights(own);
    for (const r of own) {
      const sum = r.d.s.reduce((s, k) => s + v.get(k), 0);
      const mix = r.d.s.filter((k) => index.has(k)).map((k) => [index.get(k), v.get(k) / sum]);
      mixes.push([r, mix]);
      for (const [i, m] of mix) mean[i] += m / rows.length;
    }
  }
  // Slope of the outcome on the plain effect of the expected mix.
  const b = keys.map((k) => plain[k] || 0);
  const center = mean.reduce((s, m, i) => s + m * b[i], 0);
  let sxy = 0; let sxx = 0; let wAll = 0;
  for (const [r, mix] of mixes) {
    const x = mix.reduce((s, [i, m]) => s + m * b[i], 0) - center;
    sxy += x * (r.y - r.p) * 100; sxx += x * x; wAll += r.w;
  }
  const varY = (1e4 * wAll) / rows.length;
  const slope = sxy / sxx;
  const slopeSe = Math.sqrt(varY / sxx);
  // Ridge toward slope × plain: prior sd TAU points for what the plain effect misses.
  const resid = mixes.map(([r, mix]) => (r.y - r.p) * 100 - slope * (mix.reduce((s, [i, m]) => s + m * b[i], 0) - center));
  mixes.forEach(([, mix], q) => {
    for (const [i, m] of mix) { g[i] += m * resid[q]; for (const [j, l] of mix) h[i][j] += m * l; }
  });
  const a = h.map((row, i) => row.map((x, j) => (x - rows.length * mean[i] * mean[j]) / varY + (i === j ? 1 / EXPERIMENT_TAU ** 2 : 0)));
  const total = resid.reduce((s, x) => s + x, 0);
  const d = solve(a, g.map((x, i) => (x - mean[i] * total) / varY));
  const effects = {};
  keys.forEach((k, i) => {
    const e = keys.map((_, j) => (i === j ? 1 : 0));
    effects[k] = { pp: slope * b[i] + d[i], half: 1.96 * Math.sqrt(solve(a, e)[i]) };
  });
  return { slope, slopeSe, effects };
}

const round = (v, k = 10) => Math.round(v * k) / k;

function analyze(runs) {
  const train = decisionsByPage(runs.filter((r) => !r.o));
  const test = decisionsByPage(runs.filter((r) => r.o));
  const pages = [];
  for (const [id, raw] of train) {
    if (raw.length < MIN_PAGE) { pages.push({ id, n: raw.length, rows: [], options: [], thin: true, raw }); continue; }
    const prep = (list) => list.map((r) => ({ ...r, x: controls(r), y: r.run.w }));
    const rows = prep(raw);
    const beta = fitControls(rows);
    applyModel(rows, beta);
    const held = prep(test.get(id) || []);
    applyModel(held, beta);
    const base = rows.reduce((s, r) => s + r.y, 0) / rows.length;
    const toPp = 100 * base * (1 - base);
    const keys = [...new Set(rows.map((r) => r.key))];
    const options = keys.map((key) => {
      const e = effect(rows, key);
      const o = { page: id, key, n: e.n, share: e.s, ...e, base, pv: pValue(e.z) };
      if (e.n < MIN_PICKED || e.s > 0.98) return { ...o, thin: true };
      const k = (1 - e.s) * toPp;
      const shrunk = e.U / (e.V + POOL_PRIOR);
      o.pp = shrunk * k;
      o.half = 1.96 * Math.sqrt(1 / (e.V + POOL_PRIOR)) * k;
      o.stable = [0, 1].every((h) => Math.sign(effect(rows.filter((r) => r.run.h === h), key).b) === Math.sign(e.b));
      o.held = effect(held, key);
      o.a10 = effect(rows.filter((r) => r.run.a >= 10), key);
      o.chars = {};
      for (const c of CHARACTERS) {
        const ec = effect(rows.filter((r) => r.run.c === c), key);
        if (ec.n < 50) continue;
        o.chars[c] = { n: ec.n, pp: ((ec.U + CHARACTER_PRIOR * shrunk) / (ec.V + CHARACTER_PRIOR)) * (1 - ec.s) * toPp, raw: ec };
      }
      o.conds = [];
      if (!id.startsWith("NEOW|")) {
        for (const [name, test1] of Object.entries(CONDITIONS)) {
          const a = effect(rows.filter((r) => test1(r.d)), key);
          const b = effect(rows.filter((r) => !test1(r.d)), key);
          if (a.n < MIN_CONDITION || b.n < MIN_CONDITION || a.s > 0.97 || b.s > 0.97) continue;
          const z = (a.b - b.b) / Math.sqrt(1 / a.V + 1 / b.V);
          const halves = [0, 1].map((h) => {
            const q = rows.filter((r) => r.run.h === h);
            return Math.sign(effect(q.filter((r) => test1(r.d)), key).b - effect(q.filter((r) => !test1(r.d)), key).b);
          });
          o.conds.push({ page: id, key, name, z, pv: pValue(z), a, b, toPp, stable: halves[0] === halves[1] });
        }
      }
      return o;
    });
    const page = { id, n: rows.length, base, options, rows };
    if (raw[0].d.s) {
      const known = options.filter((o) => !o.thin);
      page.experiment = offerExperiment(rows, Object.fromEntries(known.map((o) => [o.key, o.pp])), known.map((o) => o.key));
    }
    pages.push(page);
  }
  const tested = pages.flatMap((p) => p.options).filter((o) => !o.thin);
  markFdr(tested);
  const conds = tested.flatMap((o) => o.conds);
  markFdr(conds);
  return { pages, tested, conds };
}

module.exports = { modded, CHARACTERS, analyze, effect, readRuns, applyModel, fitControls, controls, decisionsByPage, pValue, round, OUTPUT_PATH, PROJECT_ROOT };

// Pooled selection discount from the mid-run Ancients: their controls (HP, Gold, deck) are
// the same as for events, so the slope transfers better than the one of Neow.
function eventDiscount(pages) {
  let num = 0; let den = 0;
  for (const p of pages) {
    if (!p.experiment || p.id === "NEOW|") continue;
    const w = 1 / p.experiment.slopeSe ** 2;
    num += w * p.experiment.slope; den += w;
  }
  return { value: num / den, se: 1 / Math.sqrt(den) };
}

// Held-out check of the final Ancient effects: outcome on the final effect of the expected mix.
function heldExperiment(rows, held, final) {
  let sxy = 0; let sxx = 0; let w = 0;
  const xs = [];
  for (const c of CHARACTERS) {
    const v = luceWeights(rows.filter((r) => r.run.c === c));
    for (const r of held.filter((q) => q.run.c === c)) {
      const sum = r.d.s.reduce((s, k) => s + (v.get(k) || 0), 0) || 1;
      xs.push([r, r.d.s.reduce((s, k) => s + ((v.get(k) || 0) / sum) * (final[k] || 0), 0)]);
    }
  }
  const mean = xs.reduce((s, [, x]) => s + x, 0) / xs.length;
  for (const [r, x] of xs) { sxy += (x - mean) * (r.y - r.p) * 100; sxx += (x - mean) ** 2; w += r.w; }
  return { sxy, sxx, varY: (1e4 * w) / xs.length };
}

// Neow's Bones gives a RANDOM curse: a clean experiment on curse prices. Guilty leaves the
// deck by itself after 5 combats, so it is the zero of the scale.
function cursePrices(rows) {
  const own = rows.filter((r) => r.key === "NEOWS_BONES" && r.d.q);
  const cell = {};
  for (const r of own) for (const k of Object.keys(r.d.q)) { const c = (cell[k] ??= { n: 0, d: 0, w: 0 }); c.n += 1; c.d += r.y - r.p; c.w += r.w; }
  const base = (100 * cell.GUILTY.d) / cell.GUILTY.n;
  const keys = Object.keys(cell).filter((k) => cell[k].n >= MIN_PICKED);
  const raw = Object.fromEntries(keys.map((k) => [k, base - (100 * cell[k].d) / cell[k].n]));
  const heavy = keys.filter((k) => k !== "GUILTY");
  const mean = heavy.reduce((s, k) => s + raw[k], 0) / heavy.length;
  // Types differ less than their noise: pull each to the common price.
  const price = Object.fromEntries(keys.map((k) => {
    const v = (1e4 * cell[k].w) / cell[k].n ** 2;
    return [k, k === "GUILTY" ? 0 : round(mean + (raw[k] - mean) * (1 / (1 + v)))];
  }));
  const floors = own.flatMap((r) => Object.values(r.d.q));
  const removed = floors.filter(Boolean).sort((a, b) => a - b);
  return {
    price,
    mean: round(keys.reduce((s, k) => s + price[k], 0) / keys.length),
    n: own.length,
    removedShare: round(removed.length / floors.length, 100),
    removedFloor: removed[removed.length >> 1]
  };
}

// Common and Uncommon cards of each class (what a Scroll Boxes pack is made of).
function cardPools() {
  const index = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "data", "codex-metrics.json"), "utf8")).cards.index;
  const of = (c, rarity) => Object.keys(index).filter((k) => index[k].color === c.toLowerCase() && index[k].rarity === rarity).sort();
  return Object.fromEntries(CHARACTERS.map((c) => [c, { Common: of(c, "Common"), Uncommon: of(c, "Uncommon") }]));
}

// New Leaf: win rate by the card transformed (the player's pick, not an experiment).
function transformTargets(rows) {
  const out = {};
  for (const kind of ["STRIKE", "DEFEND"]) {
    const own = rows.filter((r) => r.key === "NEW_LEAF" && r.d.x?.length === 1 && r.d.x[0].startsWith(`${kind}_`));
    out[kind] = { n: own.length, pp: round((100 * own.reduce((s, r) => s + r.y - r.p, 0)) / own.length) };
  }
  return out;
}

function buildData(result, runs) {
  const { pages, tested, conds } = result;
  const discount = eventDiscount(pages);
  const significant = new Set(tested.filter((o) => o.fdr && o.stable));
  const goodConds = new Set(conds.filter((c) => c.fdr && c.stable));
  const out = {};
  for (const p of pages) {
    const known = p.options.filter((o) => !o.thin);
    const k = p.experiment ? p.experiment.slope : discount.value;
    const options = {};
    const offered = new Map();
    if (p.experiment) for (const r of p.rows) for (const key of r.d.s) offered.set(key, (offered.get(key) || 0) + 1);
    for (const o of p.options) {
      const share = round(p.experiment ? o.n / offered.get(o.key) : o.share, 1000);
      // Relic Trader: the options are slots, what matters is the relic in the slot.
      if (p.id.startsWith("RELIC_TRADER|")) { options[o.key] = { n: o.n, share, none: "positional" }; continue; }
      if (o.thin) { options[o.key] = { n: o.n, share, none: o.n < MIN_PICKED ? "few" : "single" }; continue; }
      const pp = p.experiment ? p.experiment.effects[o.key].pp : k * o.pp;
      const half = p.experiment ? p.experiment.effects[o.key].half : Math.hypot(k * o.half, 1.96 * discount.se * o.pp);
      const row = { n: o.n, share, pp: round(pp), ci: round(half) };
      row.c = CHARACTERS.map((c) => (o.chars[c] ? round(pp + k * (o.chars[c].pp - o.pp)) : null));
      if (significant.has(o)) row.sig = 1;
      const when = {};
      for (const c of o.conds) {
        if (!goodConds.has(c)) continue;
        const f = (e) => round(k * ((e.U + CHARACTER_PRIOR * (o.U / o.V)) / (e.V + CHARACTER_PRIOR)) * (1 - e.s) * c.toPp);
        when[c.name] = [f(c.a), f(c.b)];
      }
      if (Object.keys(when).length) row.when = when;
      options[o.key] = row;
    }
    // Pages of broken or foreign runs: a handful of records, no vanilla page is that rare.
    if (p.n >= MIN_CONDITION) out[p.id] = { n: p.n, base: round(100 * (p.base ?? 0)), ...(p.experiment ? { ancient: 1 } : {}), options: prune(options, p.n) };
  }
  const neow = pages.find((p) => p.id === "NEOW|");
  return {
    schema: 1,
    source: "https://spire-codex.com (community run export, /api/exports/runs), v0.111.0 and v0.111.1",
    dataThrough: "2026-12-18",
    runs: runs.length,
    unit: "win-rate points against the average pick of the same page",
    discount: { value: round(discount.value, 100), se: round(discount.se, 100), neow: round(neow.experiment.slope, 100) },
    characters: CHARACTERS,
    curses: cursePrices(neow.rows),
    transform: transformTargets(neow.rows),
    pools: cardPools(),
    pages: Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
  };
}

// Options seen a few times in tens of thousands of visits belong to other mods.
function prune(options, n) {
  return Object.fromEntries(Object.entries(options).filter(([, o]) => o.n >= Math.max(20, n / 2000)).sort((a, b) => (b[1].pp ?? -99) - (a[1].pp ?? -99)));
}

if (require.main === module) {
  const t0 = Date.now();
  const runs = readRuns();
  const result = analyze(runs);
  const { pages, tested, conds } = result;
  const good = tested.filter((o) => o.fdr && o.stable);
  const agree = good.filter((o) => Math.sign(o.held.b) === Math.sign(o.b)).length;
  let num = 0; let den = 0;
  for (const o of tested) { const b = o.pp / ((1 - o.s) * 100 * o.base * (1 - o.base)); num += o.held.U * b; den += o.held.V * b * b; }
  const data = buildData(result, runs);
  let hx = 0; let hd = 0; let hv = 0;
  const heldPages = decisionsByPage(runs.filter((r) => r.o));
  for (const p of pages.filter((x) => x.experiment)) {
    const held = heldPages.get(p.id).map((r) => ({ ...r, x: controls(r), y: r.run.w }));
    applyModel(held, fitControls(p.rows));
    const h = heldExperiment(p.rows, held, Object.fromEntries(Object.entries(data.pages[p.id].options).map(([k, o]) => [k, o.pp || 0])));
    hx += h.sxy / h.varY; hd += h.sxx / h.varY; hv += 1;
  }
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(data)}\n`);
  console.log(`pages ${Object.keys(data.pages).length}, tested ${tested.length}, FDR+stable ${good.length}, conditions ${conds.filter((c) => c.fdr && c.stable).length}/${conds.length}`);
  console.log(`held-out: sign ${agree}/${good.length}, calibration slope ${(num / den).toFixed(2)} ± ${(1 / Math.sqrt(den)).toFixed(2)}`);
  for (const p of pages.filter((x) => x.experiment)) console.log(`experiment ${p.id} n=${p.n} slope ${p.experiment.slope.toFixed(2)} ± ${p.experiment.slopeSe.toFixed(2)}`);
  console.log(`held-out experiment on final effects (${hv} Ancients): slope ${(hx / hd).toFixed(2)} ± ${(1 / Math.sqrt(hd)).toFixed(2)}`);
  console.log(`discount for events ${data.discount.value} ± ${data.discount.se}; curses ${JSON.stringify(data.curses)}; transform ${JSON.stringify(data.transform)}`);
  console.log(`→ ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} ${fs.statSync(OUTPUT_PATH).size} bytes in ${Math.round((Date.now() - t0) / 1000)}s`);
}
