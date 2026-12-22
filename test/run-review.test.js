require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  SKIP,
  makeCommunity,
  actEndDeckSizes,
  reviewRun,
  explainDecision,
  shortCostly,
  summarizeHabits,
  liftText,
  renderReportMarkdown,
  renderTerminal
} = require("../src/advisor/review/run-review");
const { loadHistory, selectRun, parseArgs } = require("../scripts/review-runs");

// Офлайн-тренер — тесты на синтетических забегах и синтетическом снимке Codex.
// Реальная история игрока и data/codex-metrics.json здесь не читаются.

const FIELDS = ["pickRate", "winRate", "ciLo", "ciHi", "lift", "liftN", "picks", "offered", "picked", "elo"];

function row({ pick, elo, offered = 1000, lift = null }) {
  return [pick, 50, 40, 60, lift, 500, 0, offered, Math.round((offered * pick) / 100), elo];
}

// Карты TEST_*: у A10 Silent есть все, кроме TEST_RARE (мало показов → срез «все»).
function makeSnapshot() {
  const a10 = {
    TEST_ALPHA: row({ pick: 60, elo: 1800, lift: 5 }),
    TEST_BETA: row({ pick: 10, elo: 1400, lift: -2 }),
    TEST_GAMMA: row({ pick: 15, elo: 1450 }),
    TEST_WEAK1: row({ pick: 5, elo: 1200 }),
    TEST_WEAK2: row({ pick: 6, elo: 1250 }),
    TEST_WEAK3: row({ pick: 4, elo: 1150 }),
    TEST_RARE: row({ pick: 70, elo: 1900, offered: 50 })
  };
  const all = { ...a10, TEST_RARE: row({ pick: 55, elo: 1850, offered: 400 }) };
  const index = {
    TEST_ALPHA: { name: "Test Alpha", type: "Power", rarity: "Uncommon" },
    TEST_BETA: { name: "Test Beta", type: "Attack", rarity: "Common" },
    TEST_GAMMA: { name: "Test Gamma", type: "Skill", rarity: "Common" },
    TEST_WEAK1: { name: "Test Weak1", type: "Attack", rarity: "Common" },
    TEST_WEAK2: { name: "Test Weak2", type: "Attack", rarity: "Common" },
    TEST_WEAK3: { name: "Test Weak3", type: "Skill", rarity: "Common" },
    TEST_RARE: { name: "Test Rare", type: "Power", rarity: "Rare" }
  };
  return {
    rowFields: FIELDS,
    dataThrough: "2026-12-01",
    skip: { pickRate: 30, elo: 1600 },
    cards: { index, slices: { "a10:SILENT": { rows: a10 }, "all:SILENT": { rows: all } } }
  };
}

// Оценщик-заглушка: детерминированные очки по имени, пропуск ниже 3.
const STUB_SCORES = { "Test Alpha": 8, "Test Beta": 6, "Test Gamma": 4, "Test Weak1": 2, "Test Weak2": 2.5, "Test Weak3": 1, "Test Rare": 9 };
function stubScorer(names) {
  const ranked = names
    .map((name) => ({ card: { name }, score: STUB_SCORES[name] ?? 5, tier: "B", breakdown: {}, reasons: [] }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  return { ranked, pick: best && best.score >= 3 ? best.card.name : null };
}

function choice(id, floor, picked) {
  return { card: { id, floor_added_to_deck: picked ? floor : undefined }, was_picked: !!picked };
}

function point(type, choices) {
  return { map_point_type: type, player_stats: [{ card_choices: choices, current_hp: 60, max_hp: 70 }] };
}

const STARTERS = Array.from({ length: 10 }, (_, i) => ({ id: i < 5 ? "CARD.STRIKE_SILENT" : "CARD.DEFEND_SILENT", floor_added_to_deck: 1 }));

// Забег: акт 1 — 4 точки, акт 2 — 3 точки (победа не нужна: акт 2 не завершён).
function makeRun(overrides = {}) {
  const history = [
    [
      point("ancient", []),
      // эт. 2: взял Beta, сообщество — Alpha (Elo 1800 vs 1400).
      point("monster", [choice("CARD.TEST_BETA", 2, true), choice("CARD.TEST_ALPHA", 2), choice("CARD.TEST_GAMMA", 2)]),
      // эт. 3: магазин — не разбирается.
      point("shop", [choice("CARD.TEST_ALPHA", 3), choice("CARD.TEST_BETA", 3), choice("CARD.TEST_GAMMA", 3),
        choice("CARD.TEST_WEAK1", 3), choice("CARD.TEST_WEAK2", 3), choice("CARD.TEST_WEAK3", 3)]),
      // эт. 4: акт 1, слабый набор, взял Weak2 — пропуск в акте 1 не «выбор сообщества».
      point("monster", [choice("CARD.TEST_WEAK1", 4), choice("CARD.TEST_WEAK2", 4, true), choice("CARD.TEST_WEAK3", 4)])
    ],
    [
      // эт. 5: акт 2, слабый набор, взял Weak1 — сообщество пропускает (85%).
      point("elite", [choice("CARD.TEST_WEAK1", 5, true), choice("CARD.TEST_WEAK2", 5), choice("CARD.TEST_WEAK3", 5)]),
      // эт. 6: пропустил, а Alpha берут в 60%.
      point("monster", [choice("CARD.TEST_ALPHA", 6), choice("CARD.TEST_GAMMA", 6), choice("CARD.TEST_BETA", 6)]),
      // эт. 7: взял Alpha — совпало с сообществом.
      point("boss", [choice("CARD.TEST_ALPHA", 7, true), choice("CARD.TEST_BETA", 7), choice("CARD.TEST_GAMMA", 7)])
    ]
  ];
  return {
    seed: "SEED1",
    build_id: "v0.111.1",
    ascension: 5,
    start_time: 1780000000,
    win: false,
    was_abandoned: false,
    killed_by_encounter: "ENCOUNTER.TEST_BOSS",
    players: [{
      character: "CHARACTER.SILENT",
      deck: [
        ...STARTERS,
        { id: "CARD.TEST_BETA", floor_added_to_deck: 2 },
        { id: "CARD.TEST_WEAK2", floor_added_to_deck: 4 },
        { id: "CARD.TEST_WEAK1", floor_added_to_deck: 5 },
        { id: "CARD.TEST_ALPHA", floor_added_to_deck: 7 }
      ]
    }],
    map_point_history: history,
    ...overrides
  };
}

function ctx() {
  return { community: makeCommunity(makeSnapshot()), scoreRewardCards: stubScorer };
}

test("makeCommunity: срез A10 при достаточной выборке, иначе все игроки; доля пропуска = 1 − сумма", () => {
  const c = makeCommunity(makeSnapshot());
  assert.equal(c.stats("CARD.TEST_ALPHA", "SILENT").slice, "a10");
  assert.equal(c.stats("CARD.TEST_RARE", "SILENT").slice, "all");
  const cmp = c.compare(["CARD.TEST_WEAK1", "CARD.TEST_WEAK2", "CARD.TEST_WEAK3"], "SILENT");
  assert.equal(cmp.slice, "a10");
  assert.ok(Math.abs(cmp.skipShare - 0.85) < 1e-9);
  // Одна карта без A10 → весь набор сравнивается в срезе «все игроки».
  assert.equal(c.compare(["CARD.TEST_ALPHA", "CARD.TEST_RARE"], "SILENT").slice, "all");
  assert.equal(c.compare(["CARD.TEST_ALPHA", "CARD.UNKNOWN"], "SILENT"), null);
  assert.equal(makeCommunity(null).compare(["CARD.TEST_ALPHA"], "SILENT"), null);
});

test("reviewRun: магазин отброшен, выборы игрока/оценщика/сообщества и доли верны", () => {
  const review = reviewRun(makeRun(), ctx());
  assert.equal(review.meta.excludedScreens, 1);
  assert.deepEqual(review.decisions.map((d) => d.floor), [2, 4, 5, 6, 7]);
  const [f2, f4, f5, f6, f7] = review.decisions;

  assert.equal(f2.playerChoice, "CARD.TEST_BETA");
  assert.equal(f2.communityChoice, "CARD.TEST_ALPHA");
  assert.equal(f2.advisorChoice, "CARD.TEST_ALPHA");
  assert.ok(Math.abs(f2.share - 1 / (1 + Math.pow(10, -400 / 400))) < 1e-9); // ≈ 0.909

  // Акт 1: набор слабый (пропуск 85%), но пропуск не считается выбором сообщества.
  assert.equal(f4.communityChoice, "CARD.TEST_WEAK2");
  assert.equal(f4.share, null);

  // Акт 2: тот же набор — сообщество пропускает.
  assert.equal(f5.communityChoice, SKIP);
  assert.equal(f5.advisorChoice, SKIP);
  assert.ok(Math.abs(f5.share - 0.85 / (0.85 + 0.05)) < 1e-9);

  assert.equal(f6.playerChoice, SKIP);
  assert.equal(f6.communityChoice, "CARD.TEST_ALPHA");
  assert.ok(Math.abs(f6.share - 0.85) < 1e-9);

  assert.equal(f7.share, null);
  // Колода на момент решения — floor-indexed (стартеры + взятое раньше).
  assert.equal(f2.deckSize, 10);
  assert.equal(f7.deckSize, 13);
});

test("pickCostly: только заметные расхождения, по убыванию доли", () => {
  const review = reviewRun(makeRun(), ctx());
  assert.deepEqual(review.costly.map((d) => d.floor), [5, 2, 6]);
});

test("explainDecision: формулировки «сообщество берёт», без вердиктов о проигрыше", () => {
  const review = reviewRun(makeRun(), ctx());
  const all = review.costly.map((d) => explainDecision(d, "SILENT").join(" ")).join("\n");
  assert.match(all, /Сообщество \(A10, Silent\): Test Alpha берут в 60% показов \(винрейт \+5,0 п\.п\.\)/);
  assert.match(all, /Test Alpha предпочитают Test Beta примерно в 91% случаев/);
  assert.match(all, /такой набор чаще пропускает \(~85%\)/);
  assert.doesNotMatch(all, /проигр|из-за/i);
  const short = shortCostly(review.costly[2]);
  assert.match(short, /^эт\. 6 \(акт 2\): ты пропустил, сообщество — Test Alpha/);
});

test("actEndDeckSizes: только завершённые акты", () => {
  assert.deepEqual(actEndDeckSizes(makeRun()), [12]);
  assert.deepEqual(actEndDeckSizes(makeRun({ win: true })), [12, 14]);
});

test("summarizeHabits: при n < 10 выводов нет, при достаточной выборке — заметные отличия", () => {
  const one = summarizeHabits([reviewRun(makeRun(), ctx())], ctx());
  assert.equal(one.characters.length, 1);
  assert.equal(one.highlights.length, 0, "5 наград — мало данных");

  const many = Array.from({ length: 4 }, (_, i) => reviewRun(makeRun({ seed: `S${i}` }), ctx()));
  const summary = summarizeHabits(many, ctx());
  const s = summary.characters[0];
  assert.equal(s.runs, 4);
  assert.equal(s.decisions, 20);
  assert.equal(s.playerSkips, 4);
  // Карты Attack (Beta/Weak1/Weak2): 8 взятий из 28 показов против ожидаемых ~7%.
  assert.ok(summary.highlights.some((h) => /Silent: карты Attack берёшь чаще сообщества/.test(h.text)), JSON.stringify(summary.highlights));
  // Каждая выделенная привычка опирается на n ≥ 10.
  for (const h of summary.highlights) {
    const n = Number((h.text.match(/n=(\d+)/) || [])[1]);
    assert.ok(n >= 10, h.text);
  }
});

test("отчёты детерминированы и содержат ограничения метода", () => {
  const review = reviewRun(makeRun(), ctx());
  const summary = summarizeHabits([review], ctx());
  const input = { review, summary, windowInfo: { requested: 20 }, community: ctx().community };
  const md1 = renderReportMarkdown(input);
  const md2 = renderReportMarkdown({ ...input, review: reviewRun(makeRun(), ctx()) });
  assert.equal(md1, md2);
  assert.match(md1, /## Забег: Silent, A5, поражение \(Test Boss\), этаж 7, v0\.111\.1, 2026-05-28/);
  assert.match(md1, /## Ограничения метода/);
  assert.match(md1, /Мало данных \(наград 5 < 10\)/);
  assert.match(md1, /Запрошено 20, в истории нашлось 1\./);
  const term = renderTerminal({ review, summary, reportPath: "calibration/reviews/x.md" });
  assert.match(term, /Совпало с сообществом: 2\/5, с оценщиком: 1\/5\./);
  assert.match(term, /Привычки \(последние 1 забег\)/);
  assert.match(term, /Полный отчёт: calibration\/reviews\/x\.md/);
});

test("без снимка Codex разбор работает, сравнение с сообществом пустое", () => {
  const review = reviewRun(makeRun(), { community: makeCommunity(null), scoreRewardCards: stubScorer });
  assert.equal(review.decisions.length, 5);
  assert.ok(review.decisions.every((d) => d.communityChoice === null && d.share === null));
  assert.equal(review.costly.length, 0);
});

test("реальный оценщик на синтетическом забеге не падает", () => {
  const review = reviewRun(makeRun(), { community: makeCommunity(makeSnapshot()) });
  assert.equal(review.decisions.length, 5);
  assert.ok(review.decisions.every((d) => d.advisorChoice !== undefined));
});

test("liftText: знак и запятая", () => {
  assert.equal(liftText(3.14), "+3,1 п.п.");
  assert.equal(liftText(-1.25), "−1,3 п.п.");
  assert.equal(liftText(0.01), "±0 п.п.");
  assert.equal(liftText(null), null);
});

test("CLI: аргументы, дедупликация истории и выбор N-го забега с конца", () => {
  assert.deepEqual(parseArgs(["--run", "3", "--last", "50"]), { run: "3", last: 50, dir: null });
  assert.equal(parseArgs(["--last", "x"]).last, 20);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-review-"));
  try {
    const write = (name, run) => fs.writeFileSync(path.join(dir, name), JSON.stringify(run));
    write("100.run", makeRun({ seed: "OLD", start_time: 100 }));
    write("300.run", makeRun({ seed: "NEW", start_time: 300 }));
    write("200.run", makeRun({ seed: "MID", start_time: 200 }));
    write("201.run", makeRun({ seed: "MID", start_time: 200 })); // дубль seed+build
    write("bad.run", "{not json");
    write("400.run.backup", makeRun({ seed: "BACKUP", start_time: 400 }));
    const history = loadHistory([dir]);
    assert.deepEqual(history.map((h) => h.run.seed), ["NEW", "MID", "OLD"]);
    assert.equal(selectRun(history, null).run.seed, "NEW");
    assert.equal(selectRun(history, "2").run.seed, "MID");
    assert.equal(selectRun(history, "9"), null);
    assert.equal(selectRun(history, path.join(dir, "100.run")).run.seed, "OLD");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
