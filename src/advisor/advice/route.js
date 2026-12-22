// Совет по маршруту на экране карты — по графу акта из снимка мода (блок map, схема 0.3.4).
//
// Ищем лучший путь от каждого доступного узла до босса лучевым поиском по рядам карты (на узле
// держим лучшие частичные пути; на плотной карте полный перебор — тысячи путей). Каждый путь
// проигрываем «в среднем»:
//   бой/элита/босс — HP −= средняя потеря HP этого типа боя в этом акте и на этом этаже
//     (data/route-stats.json, выгрузка забегов Spire Codex) × сила колоды;
//   «?» — средняя потеря HP и золото на «?» (смесь событий, боёв, магазинов, сундуков);
//   костёр — отдых или улучшение (обе ветки, выбирается лучшая по тому же правилу); магазин полезен, если к нему приходишь с ≥ 150 золота;
//   риск — доля игроков, погибших в таком бою при таком HP до боя (та же выгрузка),
//     по «эффективному HP» = HP / сила колоды; шанс дойти = Π(1 − риск).
// Сила колоды — отношение HP, потерянных в боях этого забега (история сейва), к ожидаемым
// по таблице, с усадкой к 1. Это грубое приближение: таблица — смесь сильных и слабых игроков.
//
// Путь опасен, если перед элитой или боссом ожидаемое HP такое, что риск смерти в этом бою
// ≥ max(25% для элиты / 35% для босса, 1,8 × риск при полном HP; на A5+ — 1,6×, на A9+ — 1,4×), или HP по пути падает до нуля. Опасные пути
// отбрасываем (если безопасных нет — берём самый живучий и говорим об этом). Среди остальных
// правило очков: элита +4, сундук +1,5, улучшение на костре +1, полезный магазин +1, «?» +0,6,
// бой +0,5, плюс 6 × (HP у босса / макс. HP), минус 25 × риск не дойти. Формулировки — ожидания.
//
// Цена HP (hp-cost.js): HP у босса ценится полностью до «нужного на босса» (по доле смертей при
// таком HP, запас растёт с возвышением), сверх — с малым весом: после босса Древний вернёт
// 80–100% недостающего (код игры). Вес элиты падает с возвышением (на A9+ враги бьют сильнее,
// к элите идут почти с полным HP); элита прямо перед боссом без костра между ними — штраф.
// С Ectoplasm золото не копится — магазины на пути бесполезны.

const fs = require("node:fs");
const path = require("node:path");
const { ancientRefund, needHp } = require("./hp-cost");
const { capitalize, tr } = require("../i18n");

const STATS_PATH = path.resolve(__dirname, "..", "..", "..", "data", "route-stats.json");

const TYPE_CODES = {
  Monster: "M",
  Elite: "E",
  RestSite: "R",
  Shop: "S",
  Treasure: "T",
  Unknown: "U",
  Boss: "B",
  Ancient: "A"
};
const CODE_LABELS = { get M() { return tr("route.combat"); }, get E() { return tr("route.elite"); }, get R() { return tr("route.rest"); }, get S() { return tr("route.shop"); }, get T() { return tr("route.treasure"); }, get U() { return tr("route.unknown"); }, get B() { return tr("route.boss"); }, get A() { return tr("route.ancient"); } };

const WEIGHTS = { elite: 4, treasure: 1.5, upgrade: 1, shop: 1, unknown: 0.6, monster: 0.5, hp: 6, risk: 25, eliteBeforeBoss: 2 };
// Вес элиты по возвышению: [с какого возвышения, вес].
const ELITE_WEIGHT_BY_ASC = [[9, 3], [5, 3.5], [0, 4]];
const NO_GOLD_RELICS = new Set(["RELIC.ECTOPLASM"]);
const SHOP_USEFUL_GOLD = 150;
const HEAL_FRACTION = 0.3;
const REST_LOW = 0.5;
const REST_BEFORE_FIGHT = 0.7;
const DECK_PRIOR_HP = 40; // усадка силы колоды: псевдо-HP ожидаемых потерь
const DECK_MIN = 0.6;
const DECK_MAX = 1.6;
const DANGER_MIN = { elite: 0.25, boss: 0.35 };
const DANGER_REL = 1.8;
// Чем выше возвышение, тем меньше допустимый рост риска против полного HP (запас растёт).
const DANGER_REL_BY_ASC = [[9, 1.4], [5, 1.6], [0, DANGER_REL]];
const MAX_SEQUENCES = 4000;
const MAX_PLANNED_RESTS = 4;
const BEAM = 40;

// Откат, если таблицы нет: порядок величин из выгрузки (A0–4, все персонажи).
const FALLBACK = {
  monster: { 1: 7, 2: 12, 3: 11 },
  elite: { 1: 22, 2: 22, 3: 22 },
  boss: { 1: 33, 2: 38, 3: 48 },
  unknownDamage: 3,
  gold: { monster: 15, elite: 38, treasure: 45, unknown: 12 }
};
const HP_MIDPOINTS = [8, 20.5, 30.5, 43, 60];

let statsCache;

function loadRouteStats() {
  if (statsCache !== undefined) return statsCache;
  try {
    statsCache = JSON.parse(fs.readFileSync(STATS_PATH, "utf8"));
  } catch {
    statsCache = null;
  }
  return statsCache;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function characterKey(id) {
  return String(id || "").replace(/^CHARACTER\./, "").toUpperCase() || "ALL";
}

function bandOf(ascension) {
  const a = Number(ascension);
  if (!Number.isFinite(a)) return "low";
  return a >= 10 ? "high" : a >= 5 ? "mid" : "low";
}

function bucketOf(value, bounds) {
  let i = 0;
  while (i < bounds.length && value > bounds[i]) i += 1;
  return i;
}

// Таблица для персонажа/полосы/акта с откатами: персонаж → ALL той же полосы → ALL low.
function createLookup(stats, state = {}) {
  const chars = stats?.characters || {};
  const ch = characterKey(state.characterId);
  const band = bandOf(state.ascension);
  const floorBounds = asArray(stats?.floorBuckets).length ? stats.floorBuckets : [3, 6, 9, 12];
  const hpBounds = asArray(stats?.hpBuckets).length ? stats.hpBuckets : [15, 25, 35, 50];
  const cells = (act) => [chars[ch]?.[band]?.[act], chars.ALL?.[band]?.[act], chars.ALL?.low?.[act]].filter(Boolean);

  function fight(kind, act, index) {
    const fb = bucketOf(index, floorBounds);
    for (const cell of cells(act)) {
      if (kind === "boss") {
        if (cell.boss) return cell.boss;
        continue;
      }
      const list = asArray(cell.fights?.[kind]);
      if (list[fb]) return list[fb];
      // ближайшая заполненная корзина того же среза
      for (let d = 1; d < list.length; d += 1) {
        if (list[fb - d]) return list[fb - d];
        if (list[fb + d]) return list[fb + d];
      }
    }
    if (kind === "unknown_monster") return fight("monster", act, index);
    const mean = FALLBACK[kind]?.[act] ?? FALLBACK.monster[act] ?? 10;
    return { mean, p80: Math.round(mean * 1.6), fallback: true };
  }

  // Доля смертей в бою при HP до боя hp — линейно между серединами корзин HP.
  function death(kind, act, hp) {
    const k = kind === "unknown_monster" ? "monster" : kind;
    for (const cell of cells(act)) {
      const list = asArray(cell.death?.[k]);
      if (!list.some(Boolean)) continue;
      const points = list
        .map((entry, i) => (entry ? { x: HP_MIDPOINTS[i] ?? HP_MIDPOINTS[HP_MIDPOINTS.length - 1], y: entry.deathRate } : null))
        .filter(Boolean);
      if (hp <= points[0].x) return points[0].y;
      const last = points[points.length - 1];
      if (hp >= last.x) return last.y;
      for (let i = 1; i < points.length; i += 1) {
        if (hp <= points[i].x) {
          const a = points[i - 1];
          const b = points[i];
          return a.y + ((b.y - a.y) * (hp - a.x)) / (b.x - a.x);
        }
      }
      return last.y;
    }
    // Нет таблицы: грубая кривая — риск растёт, когда HP меньше средней потери.
    const mean = fight(kind, act, 8).mean;
    return Math.max(0.01, Math.min(0.9, (mean / Math.max(1, hp)) ** 2 * 0.15));
  }

  function rest(act) {
    for (const cell of cells(act)) if (cell.rest?.healFrac) return cell.rest;
    return null;
  }

  function unknown(act) {
    for (const cell of cells(act)) if (cell.unknown) return cell.unknown;
    return null;
  }

  function gold(kind, act) {
    for (const cell of cells(act)) {
      const value = cell.gold?.[kind];
      if (Number.isFinite(value)) return value;
    }
    return FALLBACK.gold[kind] ?? 0;
  }

  return { fight, death, rest, unknown, gold, character: ch, band, hpBounds };
}

// Сила колоды: потеря HP в боях забега против ожидания по таблице (≤ 1 — колода сильнее среднего).
function deckFactor(history, lookup) {
  let actual = 0;
  let expected = 0;
  let fights = 0;
  for (const fight of asArray(history)) {
    if (!fight || !Number.isFinite(fight.damage) || !Number.isFinite(fight.act)) continue;
    const act = Math.min(3, Math.max(1, fight.act));
    const ref = lookup.fight(fight.type, act, Number(fight.index) || 0);
    if (!ref || !Number.isFinite(ref.mean)) continue;
    actual += fight.damage;
    expected += ref.mean;
    fights += 1;
  }
  const raw = (actual + DECK_PRIOR_HP) / (expected + DECK_PRIOR_HP);
  return { factor: Math.min(DECK_MAX, Math.max(DECK_MIN, raw)), fights, actual, expected };
}

function keyOf(col, row) {
  return `${col},${row}`;
}

function coordOf(value) {
  if (Array.isArray(value) && value.length >= 2) return { col: Number(value[0]), row: Number(value[1]) };
  if (value && typeof value === "object") return { col: Number(value.col), row: Number(value.row) };
  return null;
}

function buildGraph(map) {
  const nodes = new Map();
  for (const raw of asArray(map.nodes)) {
    if (!raw || !Number.isFinite(raw.col) || !Number.isFinite(raw.row)) continue;
    nodes.set(keyOf(raw.col, raw.row), {
      key: keyOf(raw.col, raw.row),
      col: raw.col,
      row: raw.row,
      type: raw.type,
      code: TYPE_CODES[raw.type] || "U",
      visited: raw.visited === true,
      children: asArray(raw.children).map(coordOf).filter(Boolean).map((c) => keyOf(c.col, c.row))
    });
  }
  const second = coordOf(map.secondBossPoint);
  const bossPoint = coordOf(map.bossPoint);
  // Двойной босс (A10): второй идёт сразу после первого, даже если связи нет в Children.
  if (second && bossPoint) {
    const boss = nodes.get(keyOf(bossPoint.col, bossPoint.row));
    const secondKey = keyOf(second.col, second.row);
    if (boss && nodes.has(secondKey) && !boss.children.includes(secondKey)) boss.children.push(secondKey);
  }
  return nodes;
}

// Уникальные последовательности кодов узлов от node до конца акта (memo по узлу).
function sequencesFrom(nodes, startKey) {
  const memo = new Map();
  let truncated = false;
  function walk(key, depth) {
    if (memo.has(key)) return memo.get(key);
    const node = nodes.get(key);
    if (!node || depth > 40) return [""];
    const kids = node.children.filter((k) => nodes.has(k));
    let result;
    if (!kids.length || node.code === "B" && !kids.some((k) => nodes.get(k).code === "B")) {
      result = [node.code];
    } else {
      const set = new Set();
      for (const kid of kids) {
        for (const tail of walk(kid, depth + 1)) {
          if (set.size >= MAX_SEQUENCES) {
            truncated = true;
            break;
          }
          set.add(node.code + tail);
        }
      }
      result = [...set];
    }
    memo.set(key, result);
    return result;
  }
  return { sequences: walk(startKey, 0), truncated };
}

function initState(ctx) {
  return {
    seq: "",
    hp: ctx.hp,
    gold: ctx.gold,
    elites: 0,
    rests: 0,
    heals: 0,
    upgrades: 0,
    shops: 0,
    usefulShops: 0,
    treasures: 0,
    unknowns: 0,
    monsters: 0,
    survival: 1,
    maxElitesWithoutRest: 0,
    elitesSinceRest: 0,
    hpAtBoss: null,
    eliteBeforeBoss: false,
    minHp: ctx.hp,
    dangerous: false,
    danger: null
  };
}

function healAmount(ctx) {
  return Math.floor(ctx.maxHp * (ctx.lookup.rest(ctx.act)?.healFrac || HEAL_FRACTION));
}

// Варианты на костре: отдых имеет смысл, только если вылечит хотя бы половину отдыха.
function restChoices(state, ctx) {
  return ctx.maxHp - state.hp >= healAmount(ctx) * 0.5 ? [true, false] : [false];
}

// Один узел пути «в среднем». heal — решение на костре (true — отдых, false — улучшение).
function applyNode(prev, code, index, ctx, heal) {
  const { lookup, act, maxHp, factor } = ctx;
  const s = { ...prev, seq: prev.seq + code };
  if (code === "M" || code === "E" || code === "B") {
    const kind = code === "M" ? "monster" : code === "E" ? "elite" : "boss";
    const hpBefore = s.hp;
    if (code === "B" && s.hpAtBoss === null) {
      s.hpAtBoss = hpBefore;
      s.eliteBeforeBoss = s.elitesSinceRest > 0;
    }
    const ref = lookup.fight(kind, act, index);
    const risk = lookup.death(kind, act, hpBefore / factor);
    const fullRisk = lookup.death(kind, act, maxHp / factor);
    const rel = DANGER_REL_BY_ASC.find(([from]) => (Number(ctx.ascension) || 0) >= from)[1];
    const dangerous = kind !== "monster" && risk >= Math.max(DANGER_MIN[kind], fullRisk * rel);
    s.survival *= 1 - risk;
    s.hp = Math.max(0, s.hp - ref.mean * factor);
    if (!noGold(ctx)) s.gold += lookup.gold(kind, act);
    if (dangerous && !s.dangerous) {
      s.dangerous = true;
      s.danger = { kind, index, step: s.seq.length - 1, hpBefore: Math.round(hpBefore), risk, elitesSinceRest: s.elitesSinceRest };
    }
    if (kind === "elite") {
      s.elites += 1;
      s.elitesSinceRest += 1;
      s.maxElitesWithoutRest = Math.max(s.maxElitesWithoutRest, s.elitesSinceRest);
    } else if (kind === "monster") s.monsters += 1;
  } else if (code === "U") {
    // «?»: средняя потеря HP и золото по всем исходам; риск — как у боя, с долей боёв на «?».
    const u = lookup.unknown(act);
    const share = u ? u.monster : 0.18;
    s.survival *= 1 - share * lookup.death("monster", act, s.hp / factor);
    s.hp = Math.max(0, s.hp - (u ? u.damageMean : FALLBACK.unknownDamage) * factor);
    if (!noGold(ctx)) s.gold += u ? u.goldMean : FALLBACK.gold.unknown;
    s.unknowns += 1;
  } else if (code === "R") {
    s.rests += 1;
    if (heal && maxHp - s.hp >= healAmount(ctx) * 0.5) {
      s.hp = Math.min(maxHp, s.hp + healAmount(ctx));
      s.heals += 1;
    } else s.upgrades += 1;
    s.elitesSinceRest = 0;
  } else if (code === "S") {
    s.shops += 1;
    if (!noGold(ctx) && s.gold >= SHOP_USEFUL_GOLD) {
      s.usefulShops += 1;
      s.gold -= Math.min(s.gold, Math.max(75, s.gold * 0.7));
    }
  } else if (code === "T") {
    s.treasures += 1;
    if (!noGold(ctx)) s.gold += lookup.gold("treasure", act);
  }
  s.minHp = Math.min(s.minHp, s.hp);
  if (s.hp <= 0 && !s.dangerous) {
    s.dangerous = true;
    s.danger = { kind: "zero", step: s.seq.length - 1, hpBefore: 0 };
  }
  return s;
}

function noGold(ctx) {
  return asArray(ctx.relicIds).some((id) => NO_GOLD_RELICS.has(id));
}

function eliteWeight(ascension) {
  const a = Number(ascension) || 0;
  for (const [from, weight] of ELITE_WEIGHT_BY_ASC) if (a >= from) return weight;
  return WEIGHTS.elite;
}

// HP у босса в очках: до нужного на босса — полностью, сверх — с весом, который тем меньше,
// чем больше вернёт Древний в начале следующего акта.
function hpValue(hp, ctx) {
  if (ctx.needBoss === undefined) {
    ctx.needBoss = needHp("boss", { act: ctx.act, maxHp: ctx.maxHp, ascension: ctx.ascension, deckFactor: ctx.factor, lookup: ctx.lookup });
  }
  const need = Math.min(ctx.maxHp, ctx.needBoss);
  const excessWeight = Math.max(0.25, 1 - ancientRefund(ctx.ascension) + 0.15);
  return (Math.min(hp, need) + excessWeight * Math.max(0, hp - need)) / ctx.maxHp;
}

function scoreOf(s, hp, ctx) {
  return eliteWeight(ctx.ascension) * s.elites +
    WEIGHTS.treasure * s.treasures +
    WEIGHTS.upgrade * s.upgrades +
    WEIGHTS.shop * s.usefulShops +
    WEIGHTS.unknown * s.unknowns +
    WEIGHTS.monster * s.monsters +
    WEIGHTS.hp * hpValue(hp, ctx) -
    (s.eliteBeforeBoss ? WEIGHTS.eliteBeforeBoss : 0) -
    WEIGHTS.risk * (1 - s.survival);
}

function finalize(state, ctx) {
  const out = { ...state };
  out.hpAtBoss = Math.max(0, Math.round(out.hpAtBoss === null ? out.hp : out.hpAtBoss));
  out.risk = 1 - out.survival;
  out.score = scoreOf(out, out.hpAtBoss, ctx);
  return out;
}

// Проиграть последовательность кодов. Без ctx.restPlan на костре — правило по HP: отдых, если
// HP < 50% (или < 70%, когда через ≤ 3 узла элита/босс).
function simulate(seq, ctx) {
  let state = initState(ctx);
  for (let i = 0; i < seq.length; i += 1) {
    const code = seq[i];
    let heal;
    if (code === "R") {
      const planned = Array.isArray(ctx.restPlan) ? ctx.restPlan[state.rests] : undefined;
      const target = /[EB]/.test(seq.slice(i + 1, i + 4)) ? REST_BEFORE_FIGHT : REST_LOW;
      heal = planned === undefined ? state.hp < ctx.maxHp * target : planned;
    }
    state = applyNode(state, code, ctx.startIndex + i, ctx, heal);
  }
  return finalize(state, ctx);
}

// Лучевой поиск по графу от узла start до босса: узлы в топологическом порядке, на каждом
// держим до BEAM частичных путей (половина — лучшие по очкам, половина — самые живучие;
// одинаковые состояния сливаются). На костре — обе ветки (отдых и улучшение).
function beamRoutes(nodes, start, ctx) {
  const order = [];
  const seen = new Set();
  (function visit(key) {
    if (seen.has(key) || !nodes.has(key)) return;
    seen.add(key);
    for (const kid of nodes.get(key).children) visit(kid);
    order.push(key);
  })(start.key);
  order.reverse();

  const pending = new Map([[start.key, [initState(ctx)]]]);
  const finals = [];
  for (const key of order) {
    const incoming = pending.get(key);
    if (!incoming) continue;
    pending.delete(key);
    const node = nodes.get(key);
    const index = Math.max(0, node.row - ctx.startRow);
    const states = [];
    for (const state of prune(incoming, ctx)) {
      const choices = node.code === "R" ? restChoices(state, ctx) : [undefined];
      for (const heal of choices) states.push(applyNode(state, node.code, index, ctx, heal));
    }
    const kids = node.children.filter((k) => nodes.has(k));
    const end = !kids.length || (node.code === "B" && !kids.some((k) => nodes.get(k).code === "B"));
    if (end) {
      for (const state of states) finals.push(finalize(state, ctx));
      continue;
    }
    for (const kid of kids) {
      if (!pending.has(kid)) pending.set(kid, []);
      pending.get(kid).push(...states);
    }
  }
  return finals;
}

function prune(states, ctx) {
  const unique = new Map();
  for (const s of states) {
    const key = [Math.round(s.hp), Math.round(s.gold / 25), s.elites, s.upgrades, s.usefulShops, s.treasures,
      s.unknowns, s.monsters, s.elitesSinceRest, s.dangerous].join("|");
    const prev = unique.get(key);
    if (!prev || s.survival > prev.survival) unique.set(key, s);
  }
  const list = [...unique.values()];
  if (list.length <= BEAM) return list;
  const partial = (s) => scoreOf(s, s.hp, ctx) - (s.dangerous ? 100 : 0);
  const byScore = [...list].sort((a, b) => partial(b) - partial(a)).slice(0, BEAM / 2);
  const bySurvival = [...list].sort((a, b) => b.survival - a.survival).slice(0, BEAM / 2);
  return [...new Set([...byScore, ...bySurvival])];
}

// Отдых или улучшение на каждом костре пути: перебираем все сочетания (до 2^4) и берём лучшее
// по тому же правилу, что и пути, — так ранний костёр не «сгорает» из-за жадного решения.
function simulateBestRests(seq, ctx) {
  const rests = Math.min(MAX_PLANNED_RESTS, (seq.match(/R/g) || []).length);
  if (!rests) return simulate(seq, ctx);
  const sims = [];
  for (let mask = 0; mask < 1 << rests; mask += 1) {
    const restPlan = Array.from({ length: rests }, (_, k) => Boolean(mask & (1 << k)));
    sims.push(simulate(seq, { ...ctx, restPlan }));
  }
  return bestOf(sims);
}

// Лучший путь из набора: безопасные по очкам; если безопасных нет — самый живучий.
function bestOf(sims) {
  const safe = sims.filter((s) => !s.dangerous);
  const pool = safe.length ? safe : sims;
  return [...pool].sort((a, b) => (safe.length ? b.score - a.score : b.survival - a.survival || b.score - a.score))[0] || null;
}

function directionOf(node, current, available) {
  if (current) {
    if (node.col < current.col) return { word: tr("route.left"), arrow: "←" };
    if (node.col > current.col) return { word: tr("route.right"), arrow: "→" };
    return { word: tr("route.straight"), arrow: "↑" };
  }
  const cols = [...new Set(available.map((n) => n.col))].sort((a, b) => a - b);
  if (cols.length <= 1) return { word: "", arrow: "↑" };
  const i = cols.indexOf(node.col);
  if (i === 0) return { word: tr("route.furtherLeft"), arrow: "←" };
  if (i === cols.length - 1) return { word: tr("route.furtherRight"), arrow: "→" };
  return { word: tr("route.toTheMiddle"), arrow: "↑" };
}

function pct(value) {
  return `${Math.round(value * 100)}%`;
}

function pathLabel(seq, max = 5) {
  const codes = seq.split("").filter((c) => c !== "A");
  const shown = codes.slice(0, max).map((c) => CODE_LABELS[c] || c);
  return shown.join(" → ") + (codes.length > max ? " → …" : "");
}

// Почему путь опасен — одной фразой с цифрами.
function dangerText(sim, hp, act) {
  const d = sim.danger;
  if (!d) return "";
  if (d.kind === "elite" && d.elitesSinceRest >= 1) {
    const count = d.elitesSinceRest + 1;
    return tr("route.withNoRestSiteBetween", { count, hp, hpBefore: d.hpBefore });
  }
  if (d.kind === "elite") return tr("route.expectHpBeforeTheElite", { hpBefore: d.hpBefore, act, pct: pct(d.risk) });
  if (d.kind === "boss") return tr("route.youReachTheBossWith", { hpBefore: d.hpBefore, pct: pct(d.risk) });
  if (sim.maxElitesWithoutRest >= 2) {
    const n = sim.maxElitesWithoutRest;
    return tr("route.withNoRestSiteBetween2", { n, hp });
  }
  return tr("route.hpMayNotLastUntil", { hp });
}

function adviseRoute(map, state = {}, options = {}) {
  if (!map || !asArray(map.nodes).length) return null;
  const stats = options.stats !== undefined ? options.stats : loadRouteStats();
  const lookup = createLookup(stats, state);
  const nodes = buildGraph(map);
  const available = asArray(map.available).map(coordOf).filter(Boolean)
    .map((c) => nodes.get(keyOf(c.col, c.row))).filter(Boolean);
  if (!available.length) return null;

  const act = Math.min(3, Math.max(1, Number(map.act) || Number(state.act) || 1));
  const maxHp = Number(state.maxHp) > 0 ? Number(state.maxHp) : 80;
  const hp = Number.isFinite(Number(state.hp)) ? Number(state.hp) : maxHp;
  const gold = Number.isFinite(Number(state.gold)) ? Number(state.gold) : 0;
  const deck = options.deckFactor !== undefined
    ? { factor: options.deckFactor, fights: 0 }
    : deckFactor(state.fightHistory, lookup);
  const factor = deck.factor;
  const start = coordOf(map.start);
  const startRow = start ? start.row : 0;
  const current = coordOf(map.current);

  const routes = available.map((node) => {
    const ctx = { lookup, act, maxHp, hp, gold, factor, startRow, ascension: state.ascension, relicIds: state.relicIds };
    const finals = beamRoutes(nodes, node, ctx);
    const best = bestOf(finals);
    return { node, best, paths: finals.length };
  }).filter((r) => r.best);
  if (!routes.length) return null;

  const safeRoutes = routes.filter((r) => !r.best.dangerous);
  const ranked = [...routes].sort((a, b) => {
    if (a.best.dangerous !== b.best.dangerous) return a.best.dangerous ? 1 : -1;
    return safeRoutes.length ? b.best.score - a.best.score : b.best.survival - a.best.survival;
  });
  const top = ranked[0];
  const best = top.best;
  const dir = directionOf(top.node, current, available);
  const typeLabel = CODE_LABELS[top.node.code] || top.node.type;
  const single = routes.length === 1;
  const recommendation = single
    ? tr("route.go", { typeLabel })
    : dir.word ? tr("route.go2", { word: dir.word, typeLabel }) : tr("route.go", { typeLabel });

  const reasons = [];
  reasons.push(`${single ? tr("route.onlyOneNodeBestPath") : tr("route.bestPath")}: ${pathLabel(best.seq)}`);
  if (best.dangerous) {
    reasons.unshift(tr("route.allPathsAreRiskySave", { dangerText: dangerText(best, Math.round(hp), act) }));
  } else {
    // Контраст с другим вариантом: опасный — почему; бережнее, но без элит — цена в HP;
    // иначе — сколько HP останется у босса.
    const others = ranked.slice(1);
    const risky = others.find((r) => r.best.dangerous);
    const safer = others.filter((r) => !r.best.dangerous).sort((a, b) => b.best.hpAtBoss - a.best.hpAtBoss)[0];
    const nameOf = (r) => {
      const od = directionOf(r.node, current, available);
      return capitalize(`${od.word ? `${od.word} ` : ""}(${CODE_LABELS[r.node.code] || r.node.type})`);
    };
    if (risky) reasons.push(`${nameOf(risky)}: ${dangerText(risky.best, Math.round(hp), act)}`);
    else if (safer && safer.best.hpAtBoss >= best.hpAtBoss + 8 && safer.best.elites < best.elites) {
      reasons.push(tr("route.saferHpAtTheBoss", { nameOf: nameOf(safer), hpAtBoss: safer.best.hpAtBoss, elites: safer.best.elites }) +
        tr("route.costHp", { elites: best.elites, hpAtBoss: safer.best.hpAtBoss - best.hpAtBoss }));
    } else if (others[0] && others[0].best.hpAtBoss + 4 < best.hpAtBoss) {
      reasons.push(tr("route.hpAtTheBossVs", { nameOf: nameOf(others[0]), hpAtBoss: others[0].best.hpAtBoss, hpAtBoss2: best.hpAtBoss }));
    }
  }
  if (deck.fights >= 3 && Math.abs(factor - 1) >= 0.15) {
    reasons.push(factor < 1
      ? tr("route.fightsThisRunCostYou", { factor: factor.toFixed(2) })
      : tr("route.fightsThisRunCostYou2", { factor: factor.toFixed(2) }));
  }
  // Два пункта + оговорка: HUD показывает не больше трёх.
  const shown = reasons.slice(0, 2);
  const detail = tr("route.anEstimateFromCommunityRuns", { shown: shown.join(". ") });

  const chips = [
    { label: tr("route.hpAtBoss"), value: `~${best.hpAtBoss}`, tone: best.dangerous ? "danger" : best.hpAtBoss < maxHp * 0.4 ? "warn" : "" },
    { label: tr("route.elites"), value: best.elites },
    { label: tr("route.rests"), value: best.rests }
  ];

  return {
    recommendation,
    detail,
    reasons: [],
    chips,
    pick: null,
    ranked: [],
    routes: ranked.map((r, index) => {
      const d = directionOf(r.node, current, available);
      return {
        col: r.node.col,
        row: r.node.row,
        type: r.node.type,
        label: CODE_LABELS[r.node.code] || r.node.type,
        direction: d.word,
        arrow: d.arrow,
        best: index === 0,
        dangerous: r.best.dangerous,
        hpAtBoss: r.best.hpAtBoss,
        elites: r.best.elites,
        rests: r.best.rests,
        risk: Math.round(r.best.risk * 1000) / 1000,
        score: Math.round(r.best.score * 100) / 100,
        path: r.best.seq,
        paths: r.paths
      };
    }),
    route: {
      act,
      boss: map.boss?.name || map.boss?.id || null,
      deckFactor: Math.round(factor * 100) / 100,
      deckFights: deck.fights,
      band: lookup.band,
      character: lookup.character,
      stats: stats ? "route-stats" : "fallback"
    },
    confidence: stats ? 70 : 50
  };
}

module.exports = { adviseRoute, beamRoutes, createLookup, deckFactor, simulate, simulateBestRests, sequencesFrom, buildGraph, loadRouteStats };
