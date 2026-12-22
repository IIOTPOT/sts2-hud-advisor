#!/usr/bin/env node
"use strict";

// Связки карт/реликвий по ВИНРЕЙТУ сильных игроков (A10+) → data/synergy.json.
// Читает компактный кэш scripts/extract-synergy-runs.js (обучающая часть
// выгрузки Spire Codex, без отложенных забегов). Сети не трогает.
//
// Метод (на персонажа):
// 1. Снимок колоды на старте акта 3 (только забеги, дошедшие до акта 3):
//    так не путаем «карта хорошая» с «длинный забег успел её набрать».
//    Исход — победа.
// 2. Логистическая модель победы с отдельными вкладами каждой карты/реликвии
//    (наличие) + контроль: возвышение, размер колоды, доля HP, число реликвий.
//    Ридж-усадка вкладов. Так «обе карты просто хорошие» уходит в отдельные
//    вклады.
// 3. Для каждой пары признаков, которые вместе встречаются ≥ PAIR_MIN раз:
//    наблюдаемые победы против ожидаемых моделью (без взаимодействий):
//    δ = (O − E) / (V + K) — шаг Ньютона в логитах с усадкой к нулю
//    (K — псевдо-точность априорного N(0, 1/K)), z = (O − E)/√V.
//    «Берут вместе, потому что так принято» на δ не влияет: совместная доля
//    взятия даёт много пар, но не лишние победы; её считаем отдельно (lift
//    совместной встречаемости) для объяснения.
// 4. Множественные сравнения: Бенджамини–Хохберг (FDR q) по всем парам
//    персонажа; плюс устойчивость: модель и пары заново на двух половинах
//    забегов, связка в файле — только если знак совпал в обеих половинах.
// 5. Пакеты: граф устойчивых положительных связок, кластеры жадной
//    модулярностью; имя — по ключевым словам описаний (ручной список
//    архетипов из гайдов), роли частей — включатель / выгода / масштаб.
//
// Запуск: node scripts/analyze-synergy.js [--q 0.1] [--report путь.md]

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { PACKAGES, packageMembers } = require("../src/advisor/synergy-packages");
const { titleFromGameId } = require("../src/advisor/game-save");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CACHE_PATH = path.join(PROJECT_ROOT, "data", "cache", "codex-runs", "synergy-runs-a10.jsonl.gz");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "data", "synergy.json");
const REPORT_PATH = path.join(PROJECT_ROOT, "calibration", "synergy-report.md");

const FEATURE_MIN = 150; // минимум забегов с признаком
const FEATURE_MAX_SHARE = 0.95; // стартовая реликвия и т.п. — не признак
const PAIR_MIN = 100; // минимум забегов с обоими признаками
const RIDGE = 4; // L2 для вкладов признаков
const PAIR_PRIOR_K = 25; // псевдо-точность: δ ~ N(0, 1/25) → σ 0.2 логита
const FDR_Q = 0.1;
const MAX_PAIRS_PER_CHARACTER = 60;
const MAX_ANTI_PER_CHARACTER = 40;
const EXTRA_RIDGE = 0.5; // слабая усадка термов пакетов
const DEFAULT_PACKAGE_SHARE = 0.9;

function readRuns() {
  const text = zlib.gunzipSync(fs.readFileSync(CACHE_PATH)).toString("utf8");
  const runs = [];
  for (const line of text.split("\n")) {
    if (line) runs.push(JSON.parse(line));
  }
  return runs;
}

function isBasic(key) {
  return /^(STRIKE|DEFEND)_/.test(key);
}

function rowFeatures(snap) {
  const set = new Set();
  for (const key of snap.d) if (!isBasic(key)) set.add(`C:${key}`);
  for (const key of snap.r) set.add(`R:${key}`);
  return set;
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function logit(p) {
  const c = Math.min(0.999, Math.max(0.001, p));
  return Math.log(c / (1 - c));
}

// Контроль: возвышение (10, 11–14, 15+ → две индикаторных), размер колоды
// (стандартизованный + квадрат), доля HP, число реликвий (стандартизованное).
function controlsOf(run, snap, stats) {
  const asc = run.a;
  const size = (snap.d.length - stats.sizeMean) / stats.sizeSd;
  const relics = (snap.r.length - stats.relicMean) / stats.relicSd;
  const hp = snap.mh > 0 ? snap.hp / snap.mh : 0.6;
  return [1, asc >= 11 && asc <= 14 ? 1 : 0, asc >= 15 ? 1 : 0, size, size * size, hp - 0.6, relics];
}

function meanSd(values) {
  const mean = values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, values.length)) || 1;
  return { mean, sd };
}

// Cholesky-решение (A симметричная положительно определённая, плотная).
function solveSpd(a, b, n) {
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = a[i * n + j];
      for (let k = 0; k < j; k += 1) sum -= l[i * n + k] * l[j * n + k];
      if (i === j) l[i * n + i] = Math.sqrt(Math.max(sum, 1e-9));
      else l[i * n + j] = sum / l[j * n + j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = b[i];
    for (let k = 0; k < i; k += 1) sum -= l[i * n + k] * y[k];
    y[i] = sum / l[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = y[i];
    for (let k = i + 1; k < n; k += 1) sum -= l[k * n + i] * x[k];
    x[i] = sum / l[i * n + i];
  }
  return x;
}

// rows: { c: Float64Array контроля, f: Int32Array индексов признаков, y }.
// Параметры: [контроль..., признаки...]; ридж только на признаках.
// extra — дополнительные плотные столбцы (термы пакетов) в row.x, со слабой
// усадкой EXTRA_RIDGE. Возвращает { beta, hess } (гессиан со штрафом).
function fitLogistic(rows, nControls, nFeatures, nExtra = 0) {
  const n = nControls + nFeatures + nExtra;
  const extraStart = nControls + nFeatures;
  let beta = new Float64Array(n);
  let hess = null;
  for (let iter = 0; iter < 25; iter += 1) {
    const grad = new Float64Array(n);
    hess = new Float64Array(n * n);
    for (let i = nControls; i < extraStart; i += 1) {
      grad[i] -= RIDGE * beta[i];
      hess[i * n + i] += RIDGE;
    }
    for (let i = extraStart; i < n; i += 1) {
      grad[i] -= EXTRA_RIDGE * beta[i];
      hess[i * n + i] += EXTRA_RIDGE;
    }
    for (let i = 0; i < nControls; i += 1) hess[i * n + i] += 1e-6;
    for (const row of rows) {
      let eta = 0;
      for (let j = 0; j < nControls; j += 1) eta += beta[j] * row.c[j];
      for (const f of row.f) eta += beta[nControls + f];
      for (let j = 0; j < nExtra; j += 1) eta += beta[extraStart + j] * (row.x?.[j] || 0);
      const p = sigmoid(eta);
      const r = row.y - p;
      const w = p * (1 - p);
      const idx = [];
      const val = [];
      for (let j = 0; j < nControls; j += 1) { idx.push(j); val.push(row.c[j]); }
      for (const f of row.f) { idx.push(nControls + f); val.push(1); }
      for (let j = 0; j < nExtra; j += 1) {
        const x = row.x?.[j] || 0;
        if (x) { idx.push(extraStart + j); val.push(x); }
      }
      for (let a = 0; a < idx.length; a += 1) {
        grad[idx[a]] += r * val[a];
        const base = idx[a] * n;
        for (let b = 0; b <= a; b += 1) hess[base + idx[b]] += w * val[a] * val[b];
      }
    }
    // Достроить симметрию (заполняли нижний треугольник по порядку индексов).
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < i; j += 1) {
        const v = hess[i * n + j] + hess[j * n + i];
        hess[i * n + j] = v;
        hess[j * n + i] = v;
      }
    }
    const step = solveSpd(hess, grad, n);
    let maxStep = 0;
    const next = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      next[i] = beta[i] + step[i];
      maxStep = Math.max(maxStep, Math.abs(step[i]));
    }
    beta = next;
    if (maxStep < 1e-5) break;
  }
  return { beta, hess };
}

// Стандартная ошибка параметра k: √(H⁻¹)ₖₖ.
function standardError(hess, n, k) {
  const e = new Float64Array(n);
  e[k] = 1;
  return Math.sqrt(Math.max(solveSpd(hess, e, n)[k], 0));
}

function predict(beta, row, nControls) {
  let eta = 0;
  for (let j = 0; j < nControls; j += 1) eta += beta[j] * row.c[j];
  for (const f of row.f) eta += beta[nControls + f];
  return sigmoid(eta);
}

// Пары: O, E, V по строкам с обоими признаками.
function pairStats(rows, beta, nControls, nFeatures) {
  const acc = new Map();
  for (const row of rows) {
    const p = predict(beta, row, nControls);
    const f = row.f;
    for (let a = 0; a < f.length; a += 1) {
      for (let b = a + 1; b < f.length; b += 1) {
        const lo = Math.min(f[a], f[b]);
        const hi = Math.max(f[a], f[b]);
        const key = lo * nFeatures + hi;
        let cell = acc.get(key);
        if (!cell) { cell = [0, 0, 0, 0]; acc.set(key, cell); }
        cell[0] += 1;
        cell[1] += row.y;
        cell[2] += p;
        cell[3] += p * (1 - p);
      }
    }
  }
  return acc;
}

function normalCdf(z) {
  // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

function benjaminiHochberg(items, q) {
  const sorted = items.slice().sort((a, b) => a.p - b.p);
  let cut = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i].p <= (q * (i + 1)) / sorted.length) cut = i;
  }
  const keep = new Set(sorted.slice(0, cut + 1));
  for (const item of items) item.fdr = keep.has(item);
}

function buildRows(runs, featureIndex, stats, snapIndex) {
  const rows = [];
  for (const run of runs) {
    const snap = run.s[snapIndex];
    if (!snap) continue;
    const f = [];
    for (const feature of rowFeatures(snap)) {
      const idx = featureIndex.get(feature);
      if (idx !== undefined) f.push(idx);
    }
    rows.push({ c: controlsOf(run, snap, stats), f: Int32Array.from(f), y: run.w, h: run.h });
  }
  return rows;
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return NaN;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxy / Math.sqrt(sxx * syy);
}

function prepareCharacter(character, allRuns, snapIndex) {
  const runs = allRuns.filter((r) => r.c === character && r.s[snapIndex]);
  const counts = new Map();
  for (const run of runs) {
    for (const feature of rowFeatures(run.s[snapIndex])) counts.set(feature, (counts.get(feature) || 0) + 1);
  }
  const features = [...counts.entries()]
    .filter(([, n]) => n >= FEATURE_MIN && n / runs.length <= FEATURE_MAX_SHARE)
    .map(([feature]) => feature)
    .sort();
  const featureIndex = new Map(features.map((f, i) => [f, i]));
  const size = meanSd(runs.map((r) => r.s[snapIndex].d.length));
  const relic = meanSd(runs.map((r) => r.s[snapIndex].r.length));
  const stats = { sizeMean: size.mean, sizeSd: size.sd, relicMean: relic.mean, relicSd: relic.sd };
  const rows = buildRows(runs, featureIndex, stats, snapIndex);
  runs.forEach((run, i) => { rows[i].set = rowFeatures(run.s[snapIndex]); });
  return { runs, counts, features, featureIndex, rows, nControls: rows[0]?.c.length || 7 };
}

// Части пакета в колоде: e включателей, ps выгод+масштаба.
// assembled ∈ [0,1] — «насколько собран» (3 включателя × 2 выгоды = 1);
// orphan — есть выгода/масштаб, но ни одного включателя; started — 2+ части.
function packageState(members, set) {
  let e = 0;
  let ps = 0;
  for (const { feature, role } of members) {
    if (!set.has(feature)) continue;
    if (role === "enabler") e += 1;
    else ps += 1;
  }
  return {
    e,
    ps,
    assembled: (Math.min(e, 3) / 3) * (Math.min(ps, 2) / 2),
    orphan: ps > 0 && e === 0 ? 1 : 0,
    started: e + ps >= 2 ? 1 : 0
  };
}

function fitTerms(prep, rows, xsOf) {
  for (const row of rows) row.x = xsOf(row);
  const nExtra = rows[0].x.length;
  const { beta, hess } = fitLogistic(rows, prep.nControls, prep.features.length, nExtra);
  const n = prep.nControls + prep.features.length + nExtra;
  const start = prep.nControls + prep.features.length;
  const out = [];
  for (let j = 0; j < nExtra; j += 1) out.push({ coef: beta[start + j], se: standardError(hess, n, start + j) });
  for (const row of rows) delete row.x;
  return out;
}

// Термы с проверкой на половинах: [{ coef, se, z, p, halves: [h0, h1] }].
function testTerms(prep, xsOf) {
  const full = fitTerms(prep, prep.rows, xsOf);
  const halves = [0, 1].map((h) => fitTerms(prep, prep.rows.filter((r) => r.h === h), xsOf));
  return full.map((t, j) => {
    const z = t.se > 0 ? t.coef / t.se : 0;
    return { coef: t.coef, se: t.se, z, p: 2 * (1 - normalCdf(Math.abs(z))), halves: [halves[0][j].coef, halves[1][j].coef] };
  });
}

// Пулированный эффект пар: Σ(O−E)/ΣV по набору пар (по всем данным и половинам).
function poolPairs(pairMaps, keys) {
  return pairMaps.map((map) => {
    let r = 0;
    let v = 0;
    let n = 0;
    for (const key of keys) {
      const c = map.get(key);
      if (!c) continue;
      r += c[1] - c[2];
      v += c[3];
      n += c[0];
    }
    return { delta: v > 0 ? r / v : 0, z: v > 0 ? r / Math.sqrt(v) : 0, n };
  });
}

function pairKey(prep, a, b) {
  const i = prep.featureIndex.get(a);
  const j = prep.featureIndex.get(b);
  if (i === undefined || j === undefined || i === j) return null;
  const nF = prep.features.length;
  return Math.min(i, j) * nF + Math.max(i, j);
}

function analyzeCharacter(character, allRuns, snapIndex) {
  const prep = prepareCharacter(character, allRuns, snapIndex);
  const { rows, nControls, features, counts } = prep;
  const nFeatures = features.length;
  const base = fitLogistic(rows, nControls, nFeatures).beta;
  const full = pairStats(rows, base, nControls, nFeatures);
  const halfMaps = [0, 1].map((h) => {
    const sub = rows.filter((r) => r.h === h);
    return pairStats(sub, fitLogistic(sub, nControls, nFeatures).beta, nControls, nFeatures);
  });
  const winRate = rows.reduce((s, r) => s + r.y, 0) / Math.max(1, rows.length);

  // 1. Каждая пара отдельно (поиск связок без гипотез).
  const pairs = [];
  for (const [key, [n, o, e, v]] of full) {
    if (n < PAIR_MIN) continue;
    const i = Math.floor(key / nFeatures);
    const j = key % nFeatures;
    const z = (o - e) / Math.sqrt(Math.max(v, 1e-9));
    const halfDelta = halfMaps.map((hm) => {
      const c = hm.get(key);
      return c ? (c[1] - c[2]) / (c[3] + PAIR_PRIOR_K) : 0;
    });
    pairs.push({
      key, a: features[i], b: features[j], n, z,
      raw: (o - e) / Math.max(v, 1e-9),
      delta: (o - e) / (v + PAIR_PRIOR_K),
      p: 2 * (1 - normalCdf(Math.abs(z))),
      halfDelta,
      lift: (n * prep.runs.length) / (counts.get(features[i]) * counts.get(features[j])),
      r: o - e,
      v
    });
  }
  benjaminiHochberg(pairs, FDR_Q);
  for (const pair of pairs) pair.stable = pair.halfDelta[0] * pair.delta > 0 && pair.halfDelta[1] * pair.delta > 0;
  const pairTest = {
    tested: pairs.length,
    fdr: pairs.filter((p) => p.fdr).length,
    stable: pairs.filter((p) => p.fdr && p.stable).length,
    halfR: pearson(pairs.map((p) => p.halfDelta[0]), pairs.map((p) => p.halfDelta[1])),
    varZ: pairs.reduce((s, p) => s + p.z * p.z, 0) / Math.max(1, pairs.length)
  };

  // 2. Пакеты: собранность и «выгода без включателей».
  // Части, которые есть почти в каждой колоде (стартовые карты), — не признак:
  // их нет среди вкладов модели, в счёт частей пакета не идут.
  const defs = (PACKAGES[character] || []).map((pkg) => ({
    pkg,
    members: packageMembers(pkg).filter((m) => prep.featureIndex.has(m.feature))
  }));
  const packages = defs.map(({ pkg, members }) => {
    const [assembled, orphan] = testTerms(prep, (row) => {
      const st = packageState(members, row.set);
      return [st.assembled, st.orphan];
    });
    const complementary = [];
    const roleOf = new Map(members.map((m) => [m.feature, m.role]));
    for (const x of members) {
      for (const y of members) {
        if (x.feature >= y.feature) continue;
        if (x.role === "enabler" && y.role === "enabler") continue;
        const key = pairKey(prep, x.feature, y.feature);
        if (key !== null) complementary.push(key);
      }
    }
    const pool = poolPairs([full, ...halfMaps], complementary);
    const share = rows.filter((r) => packageState(members, r.set).assembled > 0).length / Math.max(1, rows.length);
    return {
      id: pkg.id, name: pkg.name, members, roleOf, assembled, orphan, complementary,
      // Пакет «по умолчанию» (начат почти в каждой колоде персонажа): собранность
      // не отличает колоды, гипотезу не проверяем.
      isDefault: share > DEFAULT_PACKAGE_SHARE,
      pool: { delta: pool[0].delta, z: pool[0].z, n: pool[0].n, halves: [pool[1].delta, pool[2].delta] },
      share
    };
  });

  // 3. Смешение пакетов: начаты оба (2+ части каждого).
  const cross = [];
  for (let a = 0; a < defs.length; a += 1) {
    for (let b = a + 1; b < defs.length; b += 1) {
      const [term] = testTerms(prep, (row) => [
        packageState(defs[a].members, row.set).started * packageState(defs[b].members, row.set).started
      ]);
      const onlyA = defs[a].members.filter((m) => !defs[b].members.some((x) => x.feature === m.feature));
      const onlyB = defs[b].members.filter((m) => !defs[a].members.some((x) => x.feature === m.feature));
      const keys = [];
      for (const x of onlyA) for (const y of onlyB) {
        const key = pairKey(prep, x.feature, y.feature);
        if (key !== null) keys.push(key);
      }
      const pool = poolPairs([full, ...halfMaps], keys);
      cross.push({ a: defs[a].pkg.id, b: defs[b].pkg.id, term, keys, pool: { delta: pool[0].delta, z: pool[0].z, halves: [pool[1].delta, pool[2].delta] } });
    }
  }
  const main = {};
  features.forEach((f, idx) => { main[f] = { beta: base[nControls + idx], n: counts.get(f) }; });
  return { character, runs: prep.runs.length, counts, winRate, features: nFeatures, pairs, pairTest, packages, cross, main, full };
}

function displayName(feature) {
  return titleFromGameId(`${feature.startsWith("R:") ? "RELIC" : "CARD"}.${feature.slice(2)}`);
}

// --- итог ----------------------------------------------------------------------

function r2(v) {
  return Math.round(v * 100) / 100;
}

function toWinPoints(delta, base) {
  return Math.round((sigmoid(logit(base) + delta) - base) * 1000) / 10;
}

function sameSign(term) {
  return term.halves[0] * term.coef > 0 && term.halves[1] * term.coef > 0;
}

function main() {
  const runs = readRuns();
  const characters = [...new Set(runs.map((r) => r.c))].sort();
  const results = characters.map((c) => analyzeCharacter(c, runs, 1));
  const act2 = new Map(characters.map((c) => [c, analyzeCharacter(c, runs, 0)]));

  // Множественные сравнения: BH по каждому семейству гипотез (собранность,
  // выгода без включателей, смешение пакетов) по всем персонажам сразу.
  const families = { assembled: [], orphan: [], cross: [] };
  for (const res of results) {
    for (const pkg of res.packages) {
      if (pkg.isDefault) continue;
      families.assembled.push(pkg.assembled);
      families.orphan.push(pkg.orphan);
    }
    for (const c of res.cross) families.cross.push(c.term);
  }
  for (const tests of Object.values(families)) {
    benjaminiHochberg(tests, FDR_Q);
    for (const t of tests) t.verified = t.fdr && sameSign(t);
  }

  const out = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    source: "Spire Codex runs export (v0.111.0+v0.111.1), A10+, без отложенных забегов",
    method: "снимок колоды на старте акта 3 → победа; логит-модель с вкладами карт/реликвий и контролем (возвышение, размер колоды, HP, число реликвий); термы пакетов поверх вкладов; BH-FDR по семействам гипотез (собранность / выгода без включателей / смешение) + знак совпал на двух половинах забегов",
    params: { featureMin: FEATURE_MIN, pairMin: PAIR_MIN, ridge: RIDGE, extraRidge: EXTRA_RIDGE, pairPriorK: PAIR_PRIOR_K, fdrQ: FDR_Q },
    layout: {
      packages: "{ id, name, verified, assembled: [логит победы собранного пакета сверх вкладов карт, se, половина1, половина2], orphan: [то же для «выгода без включателей»], pool: [пулированный δ пар включатель×выгода, z], share: доля колод с начатым пакетом, members: [[признак, роль, забегов, вклад карты]] }",
      cross: "[пакет A, пакет B, логит победы, если начаты оба, se, половина1, половина2, подтверждено]",
      pairs: "[A, B, δ (логит, усажено к пулу пакета), забегов, δ без усадки] — только внутри подтверждённых пакетов",
      anti: "[A, B, δ (логит, усажено к пулу смешения), забегов, δ без усадки] — только для подтверждённого смешения пакетов"
    },
    characters: {}
  };

  const report = ["# Связки и пакеты по винрейту (A10+, колода на старте акта 3)", ""];
  for (const res of results) {
    const a2 = act2.get(res.character);
    const pkgOut = [];
    const pairsOut = [];
    const antiOut = [];
    for (const pkg of res.packages) {
      const verified = pkg.assembled.verified;
      const members = pkg.members
        .filter((m) => res.main[m.feature])
        .map((m) => [m.feature, m.role, res.main[m.feature].n, r2(res.main[m.feature].beta)]);
      pkgOut.push({
        id: pkg.id,
        name: pkg.name,
        default: pkg.isDefault,
        verified: Boolean(verified),
        orphanVerified: Boolean(pkg.orphan.verified),
        assembled: [r2(pkg.assembled.coef), r2(pkg.assembled.se), r2(pkg.assembled.halves[0]), r2(pkg.assembled.halves[1])],
        orphan: [r2(pkg.orphan.coef), r2(pkg.orphan.se), r2(pkg.orphan.halves[0]), r2(pkg.orphan.halves[1])],
        pool: [r2(pkg.pool.delta), r2(pkg.pool.z)],
        share: r2(pkg.share),
        members
      });
      if (!verified) continue;
      const mu = Math.max(0, pkg.pool.delta);
      for (const key of pkg.complementary) {
        const c = res.full.get(key);
        if (!c || c[0] < PAIR_MIN) continue;
        const nF = res.features;
        const fa = Object.keys(res.main)[Math.floor(key / nF)];
        const fb = Object.keys(res.main)[key % nF];
        const eb = (c[1] - c[2] + PAIR_PRIOR_K * mu) / (c[3] + PAIR_PRIOR_K);
        pairsOut.push([fa, fb, r2(eb), c[0], r2((c[1] - c[2]) / Math.max(c[3], 1e-9)), pkg.id]);
      }
    }
    for (const c of res.cross) {
      if (!c.term.verified || c.term.coef >= 0) continue;
      const mu = Math.min(0, c.pool.delta);
      for (const key of c.keys) {
        const cell = res.full.get(key);
        if (!cell || cell[0] < PAIR_MIN) continue;
        const nF = res.features;
        const fa = Object.keys(res.main)[Math.floor(key / nF)];
        const fb = Object.keys(res.main)[key % nF];
        const eb = (cell[1] - cell[2] + PAIR_PRIOR_K * mu) / (cell[3] + PAIR_PRIOR_K);
        antiOut.push([fa, fb, r2(eb), cell[0], r2((cell[1] - cell[2]) / Math.max(cell[3], 1e-9)), `${c.a}×${c.b}`]);
      }
    }
    pairsOut.sort((x, y) => y[2] - x[2]);
    antiOut.sort((x, y) => x[2] - y[2]);
    const usedCards = {};
    for (const row of [...pairsOut, ...antiOut]) {
      for (const f of [row[0], row[1]]) if (res.main[f]) usedCards[f] = [r2(res.main[f].beta), res.main[f].n];
    }
    const starters = [...new Set((PACKAGES[res.character] || []).flatMap((pkg) => packageMembers(pkg).map((m) => m.feature)))]
      .filter((f) => (res.counts.get(f) || 0) / res.runs > FEATURE_MAX_SHARE)
      .sort();
    out.characters[res.character] = {
      runs: res.runs,
      starters,
      winRate: Math.round(res.winRate * 1000) / 1000,
      pairTest: { tested: res.pairTest.tested, fdr: res.pairTest.fdr, stable: res.pairTest.stable, halfCorrelation: r2(res.pairTest.halfR) },
      packages: pkgOut,
      cross: res.cross.map((c) => [c.a, c.b, r2(c.term.coef), r2(c.term.se), r2(c.term.halves[0]), r2(c.term.halves[1]), Boolean(c.term.verified)]),
      pairs: pairsOut.slice(0, MAX_PAIRS_PER_CHARACTER),
      anti: antiOut.slice(0, MAX_ANTI_PER_CHARACTER),
      cards: usedCards
    };

    const wp = (d) => toWinPoints(d, res.winRate);
    report.push(`## ${res.character}`, "",
      `- дошли до акта 3: ${res.runs} забегов, винрейт ${(res.winRate * 100).toFixed(1)}%; признаков ${res.features}`,
      `- пары по отдельности: проверено ${res.pairTest.tested}, значимо при FDR ${FDR_Q}: ${res.pairTest.fdr}, из них устойчиво: ${res.pairTest.stable}; r(половина 1, половина 2) = ${res.pairTest.halfR.toFixed(2)}; var(z) = ${res.pairTest.varZ.toFixed(2)} (шум ≈ 1)`,
      "",
      "| пакет | колод с пакетом | собран: логит (se) | п.п. | половины | выгода без включателей: логит (se) | половины | пул пар δ (z) | акт 2: собран |",
      "|---|---:|---:|---:|---|---:|---|---:|---:|");
    for (const pkg of res.packages) {
      const o = a2.packages.find((x) => x.id === pkg.id);
      const mark = (t) => (t.verified ? " ✓" : "");
      report.push(`| ${pkg.name}${pkg.isDefault ? " (по умолчанию, не проверяем)" : ""} | ${(pkg.share * 100).toFixed(0)}% | ${pkg.assembled.coef.toFixed(2)} (${pkg.assembled.se.toFixed(2)})${mark(pkg.assembled)} | ${wp(pkg.assembled.coef)} | ${pkg.assembled.halves.map((h) => h.toFixed(2)).join(" / ")} | ${pkg.orphan.coef.toFixed(2)} (${pkg.orphan.se.toFixed(2)})${mark(pkg.orphan)} | ${pkg.orphan.halves.map((h) => h.toFixed(2)).join(" / ")} | ${pkg.pool.delta.toFixed(2)} (${pkg.pool.z.toFixed(1)}) | ${o ? `${o.assembled.coef.toFixed(2)} (${o.assembled.se.toFixed(2)})` : "—"} |`);
    }
    report.push("", "| смешение пакетов (начаты оба) | логит (se) | п.п. | половины | пул пар δ (z) |", "|---|---:|---:|---|---:|");
    for (const c of res.cross) {
      report.push(`| ${c.a} × ${c.b} | ${c.term.coef.toFixed(2)} (${c.term.se.toFixed(2)})${c.term.verified ? " ✓" : ""} | ${wp(c.term.coef)} | ${c.term.halves.map((h) => h.toFixed(2)).join(" / ")} | ${c.pool.delta.toFixed(2)} (${c.pool.z.toFixed(1)}) |`);
    }
    report.push("", "Связки (внутри подтверждённых пакетов, δ усажен к пулу пакета):", "", "| связка | δ | +п.п. | забегов | δ без усадки |", "|---|---:|---:|---:|---:|");
    for (const p of pairsOut.slice(0, 15)) report.push(`| ${displayName(p[0])} + ${displayName(p[1])} | ${p[2].toFixed(2)} | ${wp(p[2])} | ${p[3]} | ${p[4].toFixed(2)} |`);
    report.push("", "Антисвязки (подтверждённое смешение пакетов):", "", "| антисвязка | δ | п.п. | забегов | δ без усадки |", "|---|---:|---:|---:|---:|");
    for (const p of antiOut.slice(0, 15)) report.push(`| ${displayName(p[0])} + ${displayName(p[1])} | ${p[2].toFixed(2)} | ${wp(p[2])} | ${p[3]} | ${p[4].toFixed(2)} |`);
    const topRaw = res.pairs.slice().sort((x, y) => y.z - x.z);
    report.push("", `Сильнейшие пары по отдельности (без гипотез; ни одна не прошла FDR): плюс — ${topRaw.slice(0, 5).map((p) => `${displayName(p.a)} + ${displayName(p.b)} (z ${p.z.toFixed(1)}, половины ${p.halfDelta.map((h) => h.toFixed(2)).join("/")})`).join("; ")}; минус — ${topRaw.slice(-5).reverse().map((p) => `${displayName(p.a)} + ${displayName(p.b)} (z ${p.z.toFixed(1)})`).join("; ")}`);
    const convention = res.pairs.filter((p) => p.lift >= 2 && p.n >= 300 && Math.abs(p.z) < 1).sort((x, y) => y.lift - x.lift).slice(0, 6);
    if (convention.length) report.push("", `Берут вместе, но лишних побед нет (lift ≥ 2, |z| < 1): ${convention.map((p) => `${displayName(p.a)} + ${displayName(p.b)} (×${p.lift.toFixed(1)})`).join("; ")}`);
    report.push("");
    console.log(`${res.character}: runs ${res.runs}, pairs fdr ${res.pairTest.fdr}/${res.pairTest.tested}; packages ${res.packages.map((p) => `${p.id} ${p.assembled.coef.toFixed(2)}±${p.assembled.se.toFixed(2)}${p.assembled.verified ? "✓" : ""} orphan ${p.orphan.coef.toFixed(2)}${p.orphan.verified ? "✓" : ""}`).join(", ")}`);
  }
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(out)}\n`);
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, `${report.join("\n")}\n`);
  console.log(`→ ${path.relative(PROJECT_ROOT, OUTPUT_PATH)} (${(fs.statSync(OUTPUT_PATH).size / 1024).toFixed(1)} KiB), отчёт ${path.relative(PROJECT_ROOT, REPORT_PATH)}`);
}

module.exports = { benjaminiHochberg, fitLogistic, packageState, poolPairs };

if (require.main === module) main();
