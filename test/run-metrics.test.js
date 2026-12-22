require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");

const M = require("../src/advisor/review/run-metrics");
const C = require("../src/advisor/review/run-coaching");
const { renderReportMarkdown, renderTerminal } = require("../src/advisor/review/run-review");
const B = require("../scripts/build-review-benchmarks");

// Метрики хода забега и выводы тренера — синтетический забег, синтетическая сводка
// победителей и заглушки профиля колоды/Elo улучшений. Реальная история не читается.

function stat(extra = {}) {
  return {
    current_hp: 70, max_hp: 80, damage_taken: 0, hp_healed: 0, max_hp_gained: 0, max_hp_lost: 0,
    current_gold: 100, gold_spent: 0, ...extra
  };
}

function point(type, extra = {}, room = {}) {
  return { map_point_type: type, rooms: [{ room_type: type, model_id: room.id || null, turns_taken: room.turns || 0 }], player_stats: [stat(extra)] };
}

// Этажи: 1 ancient, 2 бой, 3 костёр-улучшение, 4 элита, 5 отдых при 85%, 6 бой (удаление),
// 7 босс; акт 2: 8 бой (трансформация), 9 элита — смерть с зельем в слоте.
function makeRun() {
  return {
    ascension: 10,
    win: false,
    was_abandoned: false,
    game_mode: "standard",
    modifiers: [],
    players: [{
      character: "CHARACTER.SILENT",
      max_potion_slot_count: 3,
      potions: [{ id: "POTION.X", slot_index: 0 }],
      deck: [
        { id: "CARD.T_STRIKE", floor_added_to_deck: 1 },
        { id: "CARD.T_STRIKE", floor_added_to_deck: 1 },
        { id: "CARD.T_DEF", floor_added_to_deck: 1, current_upgrade_level: 1 },
        { id: "CARD.T_ATK", floor_added_to_deck: 2 },
        { id: "CARD.T_PRE", floor_added_to_deck: 6, current_upgrade_level: 1 },
        { id: "CARD.T_NEW", floor_added_to_deck: 8 }
      ]
    }],
    map_point_history: [
      [
        point("ancient", { potion_choices: [{ choice: "POTION.A", was_picked: true }] }),
        point("monster", {
          card_choices: [{ card: { id: "CARD.T_ATK", floor_added_to_deck: 2 }, was_picked: true }, { card: { id: "CARD.T_DEF" }, was_picked: false }],
          potion_choices: [{ choice: "POTION.B", was_picked: true }]
        }),
        point("rest_site", { rest_site_choices: ["SMITH"], upgraded_cards: ["CARD.T_DEF"] }),
        point("elite", { current_hp: 68, damage_taken: 30, hp_healed: 28, potion_choices: [{ choice: "POTION.C", was_picked: true }] }),
        point("rest_site", { current_hp: 80, hp_healed: 12, rest_site_choices: ["HEAL"] }, {}),
        point("monster", { current_hp: 80, cards_removed: [{ id: "CARD.T_STRIKE", floor_added_to_deck: 1 }] }),
        point("boss", { current_hp: 30, damage_taken: 50, current_gold: 300 })
      ],
      [
        point("monster", {
          current_hp: 30,
          current_gold: 300,
          cards_transformed: [{ original_card: { id: "CARD.T_DEF2", floor_added_to_deck: 1 }, final_card: { id: "CARD.T_NEW", floor_added_to_deck: 8 } }],
          potion_used: ["POTION.A", "POTION.B"]
        }),
        point("elite", { current_hp: 0, damage_taken: 30, potion_used: [] })
      ]
    ]
  };
}

function stubProfile(ids) {
  const size = ids.length;
  const block = ids.filter((id) => /DEF/.test(id)).length;
  const damage = ids.filter((id) => /ATK|NEW/.test(id)).length;
  return { size, block, blockShare: size ? Math.round((block / size) * 100) / 100 : 0, damage, cycleLength: size / 5 };
}

const ELO = { "CARD.T_DEF": 1300, "CARD.T_ATK": 1700, "CARD.T_STRIKE": 1000, "CARD.T_DEF2": 1350 };
const stubUpgradeStats = (id) => (ELO[id] ? { elo: ELO[id] } : null);

function q(p50, p25 = p50, p75 = p50, n = 100) {
  return { n, p25, p50, p75 };
}

function makeBenchSnapshot() {
  return {
    generatedAt: "2026-01-01T00:00:00Z",
    data: {
      a10win: {
        SILENT: {
          1: { elites: q(3, 2, 3), goldEnd: q(150, 100, 200), upgradedPct: q(0.5, 0.4, 0.6), blockShare: q(0.35, 0.3, 0.45), bossHpPct: q(0.6, 0.5, 0.7), deckSize: q(20), removals: q(1, 1, 2) }
        },
        ALL: {
          1: { fastDamageMid: q(4, 3, 5), cycleLength: q(4) },
          run: { restHighHpShare: q(0, 0, 0) }
        }
      }
    }
  };
}

function metrics() {
  return M.computeRunMetrics(makeRun(), { profile: stubProfile, upgradeStats: stubUpgradeStats });
}

test("deck instances include removed and transformed cards; deckAt follows floors", () => {
  const inst = M.deckInstances(makeRun());
  assert.equal(inst.length, 8);
  assert.deepEqual(M.deckAt(inst, 2).sort(), ["CARD.T_DEF", "CARD.T_DEF2", "CARD.T_STRIKE", "CARD.T_STRIKE", "CARD.T_STRIKE"]);
  // После удаления на этаже 6 и трансформации на этаже 8.
  assert.equal(M.deckAt(inst, 7).filter((id) => id === "CARD.T_STRIKE").length, 2);
  assert.equal(M.deckAt(inst, 9).includes("CARD.T_DEF2"), false);
  assert.equal(M.deckAt(inst, 9).includes("CARD.T_NEW"), true);
});

test("upgrades: event matched to card, pre-upgraded card counts from its floor", () => {
  const inst = M.assignUpgradeFloors(M.deckInstances(makeRun()), makeRun());
  assert.equal(inst.find((c) => c.id === "CARD.T_DEF").upgradedFrom, 3);
  assert.equal(inst.find((c) => c.id === "CARD.T_PRE").upgradedFrom, 6);
  assert.equal(M.upgradedAt(inst, 3), 0);
  assert.equal(M.upgradedAt(inst, 4), 1);
  assert.equal(M.upgradedAt(inst, 8), 2);
});

test("floors: HP before floor, potion slots and usage", () => {
  const floors = M.buildFloors(makeRun());
  assert.equal(floors.length, 9);
  const elite = floors[3];
  assert.equal(elite.type, "elite");
  assert.equal(elite.hpBefore, 70);
  assert.equal(elite.potionsBefore, 2);
  assert.equal(elite.potionsAfter, 3);
  assert.equal(floors[4].hpBefore, 68); // отдых: HP после элиты
  assert.equal(floors[5].potionsBefore, 3); // слоты полны
  assert.equal(floors[7].potionsUsed, 2);
  assert.equal(floors[8].potionsBefore, 1);
});

test("act summary: deck, upgrades, elites, rests, gold, smith Elo", () => {
  const m = metrics();
  assert.equal(m.character, "SILENT");
  assert.equal(m.acts.length, 2);
  const [a1, a2] = m.acts;
  assert.equal(a1.completed, true);
  assert.equal(a2.completed, false);
  assert.equal(a1.deckSize, 6);
  assert.equal(a1.upgraded, 2);
  assert.equal(a1.elites, 1);
  assert.deepEqual(a1.restHighHp.map((r) => r.floor), [5]);
  assert.equal(a1.goldEnd, 300);
  assert.equal(a1.removals, 1);
  assert.equal(a1.fullSlotCombats, 2); // этаж 6 и босс
  assert.deepEqual(a1.idleBigFights.map((f) => f.floor), [4, 7]);
  assert.equal(a1.midAct.floor, 7); // акт короче 8 точек — берём последнюю
  assert.equal(m.diedWithPotions, 1);
  assert.equal(m.deathFloor, 9);
  assert.deepEqual(m.smiths, [{ floor: 3, act: 1, chosenId: "CARD.T_DEF", chosenElo: 1300, bestId: "CARD.T_ATK", bestElo: 1700 }]);
  // Забег, оборвавшийся раньше середины акта 1, быстрый урон не оценивает.
  const short = makeRun();
  short.map_point_history = [short.map_point_history[0].slice(0, 4)];
  const ms = M.computeRunMetrics(short, { profile: stubProfile });
  assert.equal(ms.acts[0].completed, false);
  assert.equal(ms.acts[0].midAct, undefined);
});

test("coachRun: concrete findings with floors, top limited and diverse", () => {
  const bench = C.makeBenchmarks(makeBenchSnapshot());
  const res = C.coachRun(metrics(), { benchmarks: bench });
  const kinds = res.findings.map((f) => `${f.kind}@${f.floor}`).sort();
  for (const expected of ["potions@9", "rest@5", "potions@4", "potions@7", "elite@9", "gold@7", "elites@7", "upgrades@7", "smith@3", "damage@7"]) {
    assert.ok(kinds.includes(expected), `нет вывода ${expected}: ${kinds.join(", ")}`);
  }
  assert.ok(res.top.length <= C.FINDINGS_MAX);
  assert.ok(res.top.filter((f) => f.kind === "potions").length <= 2);
  // Отсортированы по этажам, самые важные (смерть с зельем, отдых при 87%) попали в топ.
  const floors = res.top.map((f) => f.floor);
  assert.deepEqual(floors, floors.slice().sort((a, b) => a - b));
  const texts = res.top.map((f) => f.text).join("\n");
  assert.match(texts, /этаж 5: отдых при HP 85% \(68\/80\)/);
  assert.match(texts, /этаж 9: смерть с 1 невыпитым зельем/);
  assert.doesNotMatch(texts, /проигр|из-за/);
});

test("benchmarks: character slice first, ALL fallback, small n ignored", () => {
  const bench = C.makeBenchmarks(makeBenchSnapshot());
  assert.equal(bench.get("SILENT", 1, "elites").slice, "SILENT");
  assert.equal(bench.get("SILENT", 1, "fastDamageMid").slice, "ALL");
  assert.equal(bench.get("SILENT", 2, "elites"), null);
  const none = C.makeBenchmarks(null);
  assert.equal(none.available, false);
  const res = C.coachRun(metrics(), { benchmarks: none });
  assert.ok(res.findings.some((f) => f.kind === "rest"));
  assert.ok(!res.findings.some((f) => f.kind === "elites"), "без сводки нет сравнений с победителями");
});

test("block finding needs both guide and winners' range", () => {
  const m = metrics();
  m.acts[0].profileEnd = { size: 20, block: 9, blockShare: 0.45, damage: 3, cycleLength: 4 };
  const snap = makeBenchSnapshot();
  const inRange = C.coachRun(m, { benchmarks: C.makeBenchmarks(snap) });
  assert.ok(!inRange.findings.some((f) => f.kind === "block"), "45% внутри диапазона победителей");
  snap.data.a10win.SILENT[1].blockShare = q(0.33, 0.3, 0.38);
  const out = C.coachRun(m, { benchmarks: C.makeBenchmarks(snap) });
  assert.match(out.findings.find((f) => f.kind === "block").text, /9 из 20 карт \(45%, много/);
});

test("report and terminal include coaching; rendering is deterministic", () => {
  const bench = C.makeBenchmarks(makeBenchSnapshot());
  const m = metrics();
  const coaching = { metrics: m, result: C.coachRun(m, { benchmarks: bench }), bench };
  const runHabits = C.summarizeRunHabits([m], { benchmarks: bench });
  const md1 = renderReportMarkdown({ review: null, summary: null, coaching, runHabits });
  const md2 = renderReportMarkdown({ review: null, summary: null, coaching, runHabits });
  assert.equal(md1, md2);
  assert.match(md1, /### Главное по ходу забега/);
  assert.match(md1, /\| _победители A10_ \| _20_ \|/);
  assert.match(md1, /Silent \| 1 \| 1\/2 \(мало данных\)/);
  assert.match(md1, /Ограничения метода/);
  assert.doesNotMatch(md1, /\| 2 \(не пройден\)[^\n]*\n\| _победители/, "пустую строку победителей не выводим");
  const term = renderTerminal({ review: null, summary: null, coaching });
  assert.match(term, /Ход забега:\n {2}- этаж/);
});

test("run habits: no highlights below n=10, highlights with enough runs", () => {
  const bench = C.makeBenchmarks(makeBenchSnapshot());
  const few = C.summarizeRunHabits([metrics()], { benchmarks: bench });
  assert.deepEqual(few[0].highlights, []);
  const many = C.summarizeRunHabits(Array.from({ length: 12 }, () => metrics()), { benchmarks: bench });
  const text = many[0].highlights.join("\n");
  assert.match(text, /Silent: 12 из 24 посещений костра — отдых при HP 80%\+/);
  assert.match(text, /Silent: в 12 из 12 проигрышей в слотах оставались зелья/);
});

test("deck profiler wraps deck-profile with cached card lookups", () => {
  let calls = 0;
  const cards = {
    Defend: { name: "Defend", type: "Skill", description: "Gain {Block:diff()} Block.", tags: ["basic", "block"] },
    Strike: { name: "Strike", type: "Attack", description: "Deal {Damage:diff()} damage.", tags: ["basic", "damage"] },
    Backflip: { name: "Backflip", type: "Skill", description: "Gain {Block:diff()} Block.\nDraw 2 cards." }
  };
  const profile = M.makeDeckProfiler({ resolve: (name) => { calls += 1; return cards[String(name).split(" ")[0]] || null; } });
  const p = profile(["CARD.DEFEND_SILENT", "CARD.STRIKE_SILENT", "CARD.BACKFLIP", "CARD.BACKFLIP"]);
  assert.equal(p.size, 4);
  assert.equal(p.block, 3);
  assert.equal(p.damage, 0); // стартовый Strike не считается быстрым уроном
  assert.equal(p.cycleLength, 0.4);
  assert.equal(calls, 3);
  profile(["CARD.BACKFLIP"]);
  assert.equal(calls, 3);
});

test("benchmark builder: eligibility, quantiles and per-act samples", () => {
  const run = makeRun();
  assert.equal(B.eligibleRun(run), true);
  assert.equal(B.eligibleRun({ ...run, was_abandoned: true }), false);
  assert.deepEqual(B.quantiles([1, 2, 3, 4, 5]), { n: 5, p25: 2, p50: 3, p75: 4 });
  const store = new Map();
  const m = metrics();
  B.addRun(store, run, m);
  assert.deepEqual(store.get("a10|SILENT|1|deckSize").values, [6]);
  assert.deepEqual(store.get("a10|ALL|run|restHighHpShare").values, [0.5]);
  assert.equal(store.has("a10win|SILENT|1|deckSize"), false); // проигрыш
  assert.equal(store.has("a10|SILENT|2|deckSize"), false); // акт 2 не пройден
  B.addRun(store, { ...run, ascension: 5 }, m);
  assert.equal(store.get("a10|SILENT|1|deckSize").values.length, 1);
});
