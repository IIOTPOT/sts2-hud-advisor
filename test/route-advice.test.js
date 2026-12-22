require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { adviseRoute, createLookup, deckFactor, sequencesFrom, buildGraph, simulate, simulateBestRests, beamRoutes } = require("../src/advisor/advice/route");
const { buildModAnalysis, interpretSnapshot } = require("../src/advisor/mod-bridge");
const { parseGameSaveState } = require("../src/advisor/game-save");
const { addRun, buildTable, createAccumulator } = require("../scripts/build-route-stats");

// Совет по маршруту на графе карты (мод 0.3.4). Таблица потерь HP — синтетическая, чтобы
// тесты не зависели от пересборки data/route-stats.json.

const dist = (mean, deathRate = 0.01) => ({ n: 500, mean, p50: mean, p80: Math.round(mean * 1.6), deathRate });
const deaths = (rates) => rates.map((r) => ({ n: 300, mean: 10, p50: 10, p80: 16, deathRate: r }));
const CELL = {
  fights: {
    monster: [dist(8), dist(8), dist(8), dist(8), dist(8)],
    elite: [null, dist(25), dist(25), dist(25), dist(25)],
    unknown_monster: [dist(7), dist(7), dist(7), dist(7), dist(7)]
  },
  boss: dist(40, 0.15),
  death: {
    monster: deaths([0.2, 0.08, 0.03, 0.01, 0.002]),
    elite: deaths([0.5, 0.3, 0.15, 0.06, 0.02]),
    boss: deaths([0.6, 0.5, 0.35, 0.22, 0.12])
  },
  rest: { n: 500, healShare: 0.5, healMean: 24, healFrac: 0.3 },
  unknown: { n: 500, event: 0.7, monster: 0.2, shop: 0.05, treasure: 0.05, damageMean: 3, goldMean: 15 },
  gold: { monster: 15, elite: 38, eliteRelics: 1, treasure: 45, treasureRelics: 1 },
  shop: null
};
const STATS = {
  floorBuckets: [3, 6, 9, 12],
  hpBuckets: [15, 25, 35, 50],
  characters: { ALL: { low: { 1: CELL, 2: CELL, 3: CELL } } }
};

// Граф: ряд 0 — текущая точка (3,0); дальше узлы по описанию [col,row,type,[[c,r]...]]; босс (3,9).
function graph(spec, available, extra = {}) {
  const nodes = [{ col: 3, row: 0, type: "Ancient", visited: true, children: available }];
  for (const [col, row, type, children] of spec) nodes.push({ col, row, type, visited: false, children });
  nodes.push({ col: 3, row: 9, type: "Boss", visited: false, children: [] });
  return { act: 1, current: [3, 0], start: [3, 0], bossPoint: [3, 9], available, nodes, ...extra };
}

// Слева (2,1): элита → бой → бой → босс. Прямо (3,1): бой → костёр → бой → босс.
const FORK = graph([
  [2, 1, "Elite", [[2, 2]]],
  [2, 2, "Monster", [[2, 3]]],
  [2, 3, "Monster", [[3, 9]]],
  [3, 1, "Monster", [[3, 2]]],
  [3, 2, "RestSite", [[3, 3]]],
  [3, 3, "Monster", [[3, 9]]]
], [[2, 1], [3, 1]]);

const STATE = { characterId: "CHARACTER.IRONCLAD", ascension: 0, maxHp: 80, gold: 99 };

test("route: low HP → the path through the campfire, no elite", () => {
  const advice = adviseRoute(FORK, { ...STATE, hp: 25 }, { stats: STATS, deckFactor: 1 });
  assert.equal(advice.recommendation, "Иди: прямо → Бой");
  const best = advice.routes[0];
  assert.equal(best.elites, 0);
  assert.equal(best.rests, 1);
  assert.equal(best.path, "MRMB");
  const elite = advice.routes.find((r) => r.type === "Elite");
  assert.equal(elite.dangerous, true, "elite at HP 25 is flagged");
  assert.deepEqual(advice.chips.map((c) => c.label), ["HP у босса", "Элит", "Костров"]);
  assert.match(advice.detail, /ожидание, не гарантия/);
  assert.equal(advice.pick, null, "observe-only: nothing to accept");
});

test("route: high HP and a strong deck → take the elite", () => {
  // Пять боёв забега стоили 5 HP при ожидаемых 40 → сила колоды упирается в 0,6.
  const fightHistory = Array.from({ length: 5 }, () => ({ act: 1, index: 1, type: "monster", damage: 1 }));
  const advice = adviseRoute(FORK, { ...STATE, hp: 78, fightHistory }, { stats: STATS });
  assert.equal(advice.route.deckFactor, 0.6);
  assert.equal(advice.recommendation, "Иди: влево → Элита");
  assert.equal(advice.chips.find((c) => c.label === "Элит").value, 1);
  assert.match(advice.detail, /меньше среднего|бережнее/);
});

test("route: the same HP with an average deck keeps HP when the elite costs too much", () => {
  const advice = adviseRoute(FORK, { ...STATE, hp: 40 }, { stats: STATS, deckFactor: 1 });
  assert.equal(advice.routes[0].type, "Monster");
});

test("route: single available node → 'Иди: <тип>' without a direction, one route", () => {
  const map = { ...FORK, available: [[3, 1]] };
  const advice = adviseRoute(map, { ...STATE, hp: 60 }, { stats: STATS, deckFactor: 1 });
  assert.equal(advice.recommendation, "Иди: Бой");
  assert.equal(advice.routes.length, 1);
  assert.match(advice.detail, /^Узел один/);
});

test("route: two elites in a row without a campfire at HP 31 → named as the risk", () => {
  const map = graph([
    [4, 1, "Elite", [[4, 2]]],
    [4, 2, "Elite", [[4, 3]]],
    [4, 3, "Monster", [[3, 9]]],
    [3, 1, "Monster", [[3, 2]]],
    [3, 2, "RestSite", [[3, 3]]],
    [3, 3, "Unknown", [[3, 9]]]
  ], [[3, 1], [4, 1]]);
  const advice = adviseRoute(map, { ...STATE, hp: 31 }, { stats: STATS, deckFactor: 1 });
  assert.equal(advice.recommendation, "Иди: прямо → Бой");
  assert.match(advice.detail, /Вправо \(Элита\): 2 элиты без костра между ними — при HP 31 рискованно/);
});

test("route: all paths dangerous → the most survivable one, said honestly", () => {
  const advice = adviseRoute(FORK, { ...STATE, hp: 9 }, { stats: STATS, deckFactor: 1 });
  assert.match(advice.detail, /^Все пути рискованные/);
  assert.equal(advice.chips[0].tone, "danger");
  assert.equal(advice.routes[0].type, "Monster", "the campfire path survives better than the elite");
});

test("route: campfire choice is planned, not greedy (more HP never looks worse at the boss)", () => {
  // Жадное правило при 75 HP улучшает на первом костре и приходит к боссу беднее, чем с 60 HP.
  const lookup = createLookup(STATS, STATE);
  const ctx = (hp) => ({ lookup, act: 1, maxHp: 80, hp, gold: 99, factor: 1, startIndex: 7 });
  const seq = "MREUMTMURB";
  assert.ok(simulate(seq, ctx(75)).hpAtBoss < simulate(seq, ctx(60)).hpAtBoss, "greedy anomaly exists");
  assert.ok(simulateBestRests(seq, ctx(75)).hpAtBoss >= simulateBestRests(seq, ctx(60)).hpAtBoss);
});

test("route: beam search finds the same best path as the full enumeration on the fixture map", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "mod-bridge", "map-low-hp.json"), "utf8"));
  const map = interpretSnapshot(raw, { now: raw.ts + 1000 }).offer;
  const nodes = buildGraph(map);
  const lookup = createLookup(STATS, STATE);
  for (const hp of [31, 60, 78]) {
    for (const [col, row] of map.available) {
      const node = nodes.get(`${col},${row}`);
      const ctx = { lookup, act: 1, maxHp: 80, hp, gold: 120, factor: 1, startRow: 0, startIndex: row };
      const beam = beamRoutes(nodes, node, ctx);
      const full = sequencesFrom(nodes, node.key).sequences.map((seq) => simulateBestRests(seq, ctx));
      const pick = (list) => {
        const safe = list.filter((x) => !x.dangerous);
        return safe.length ? Math.max(...safe.map((x) => x.score)) : Math.max(...list.map((x) => x.survival));
      };
      assert.ok(Math.abs(pick(beam) - pick(full)) < 1e-9, `hp ${hp}, node ${col},${row}`);
    }
  }
});

test("route: identical type sequences from one node are merged; double boss is appended", () => {
  const nodes = buildGraph({
    ...FORK,
    secondBossPoint: [3, 10],
    nodes: [...FORK.nodes, { col: 3, row: 10, type: "Boss", children: [] }]
  });
  assert.deepEqual(sequencesFrom(nodes, "3,1").sequences, ["MRMBB"]);
});

test("route: deck factor shrinks toward 1 with little history and clamps", () => {
  const lookup = createLookup(STATS, STATE);
  assert.equal(deckFactor([], lookup).factor, 1);
  const one = deckFactor([{ act: 1, index: 1, type: "monster", damage: 0 }], lookup).factor;
  assert.ok(one > 0.8 && one < 1, `one cheap fight barely moves it: ${one}`);
  const heavy = deckFactor(Array.from({ length: 10 }, () => ({ act: 1, index: 1, type: "monster", damage: 40 })), lookup).factor;
  assert.equal(heavy, 1.6);
});

test("route: lookup falls back from a missing character/band to ALL low, then to defaults", () => {
  const lookup = createLookup(STATS, { characterId: "CHARACTER.SILENT", ascension: 15 });
  assert.equal(lookup.fight("elite", 1, 7).mean, 25);
  assert.equal(lookup.fight("elite", 1, 1).mean, 25, "empty floor bucket → nearest filled one");
  const bare = createLookup(null, STATE);
  assert.ok(bare.fight("boss", 2, 16).mean > 0);
  assert.ok(bare.death("elite", 1, 10) > bare.death("elite", 1, 70));
});

// ---------- снимок мода → анализ ----------

const FIXTURE = path.join(__dirname, "fixtures", "mod-bridge", "map-low-hp.json");

function modOf(raw) {
  return interpretSnapshot(raw, { now: raw.ts + 1000 });
}

test("mod-bridge: map snapshot (0.3.4) → route advice for the HUD", () => {
  const raw = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  const mod = modOf(raw);
  assert.equal(mod.status, "ok");
  assert.equal(mod.offer.available.length, 3);
  const analysis = buildModAnalysis(mod, {});
  assert.equal(analysis.screenType, "map");
  assert.match(analysis.advice.recommendation, /^Иди: (влево|прямо|вправо) → /);
  assert.equal(analysis.advice.routes.length, 3);
  assert.equal(analysis.advice.chips[0].label, "HP у босса");
});

test("mod-bridge: map without the graph (mod ≤ 0.3.3) → no advice, status line instead", () => {
  const raw = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  raw.schema = "sts-hud-bridge/0.3.3";
  delete raw.map;
  assert.equal(buildModAnalysis(modOf(raw), {}), null);
});

// ---------- сейв и сборка таблицы ----------

test("game-save: fight history from map_point_history (index within the act, '?' fights kept)", () => {
  const point = (type, damage, roomType = type) => ({
    map_point_type: type,
    rooms: [{ room_type: roomType }],
    player_stats: [{ damage_taken: damage }]
  });
  const state = parseGameSaveState({
    ascension: 7,
    map_point_history: [
      [point("ancient", 0, "event"), point("monster", 6), point("unknown", 2, "event"), point("unknown", 9, "monster"), point("elite", 20)],
      [point("ancient", 0, "event"), point("boss", 30)]
    ]
  });
  assert.equal(state.ascension, 7);
  assert.deepEqual(state.fightHistory, [
    { act: 1, index: 1, type: "monster", damage: 6 },
    { act: 1, index: 3, type: "unknown_monster", damage: 9 },
    { act: 1, index: 4, type: "elite", damage: 20 },
    { act: 2, index: 1, type: "boss", damage: 30 }
  ]);
});

test("build-route-stats: damage by floor bucket, deaths by HP before the fight", () => {
  const acc = createAccumulator();
  const run = (damage, died) => ({
    game_mode: "standard",
    players: [{ character: "CHARACTER.IRONCLAD" }],
    modifiers: [],
    ascension: 0,
    win: !died,
    killed_by_encounter: died ? "ENCOUNTER.X" : "NONE.NONE",
    map_point_history: [[
      { map_point_type: "ancient", rooms: [{ room_type: "event" }], player_stats: [{ damage_taken: 0, current_hp: 80, max_hp: 80, hp_healed: 0 }] },
      { map_point_type: "elite", rooms: [{ room_type: "elite" }], player_stats: [{ damage_taken: damage, current_hp: died ? 0 : 80 - damage, max_hp: 80, hp_healed: 0, relic_choices: [{ was_picked: true }] }] }
    ]]
  });
  for (let i = 0; i < 40; i += 1) addRun(acc, run(20, false));
  for (let i = 0; i < 10; i += 1) addRun(acc, run(12, true));
  const table = buildTable(acc, []);
  const cell = table.characters.IRONCLAD.low["1"];
  assert.equal(cell.fights.elite[0].n, 50);
  assert.equal(cell.fights.elite[0].mean, 18.4);
  assert.equal(cell.gold.eliteRelics, 1);
  // HP до боя: 80 у выживших (корзина 51+), 12 у погибших (≤ 15) — но корзины < 30 записей не пишутся.
  assert.equal(cell.death.elite[4].deathRate, 0);
  assert.equal(cell.death.elite[0], null);
});
