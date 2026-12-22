require("./helpers/ru");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const {
  build,
  extractDecisions,
  eligibleRun,
  fnv1a,
  isHoldout,
  pairEffect
} = require("../scripts/build-codex-context");
const {
  formatContextReasons,
  getCardContext,
  getScreenSkipShare,
  invalidateCodexContextCache
} = require("../src/advisor/codex-context");
const { scoreRewardCard, scoreRewardCards } = require("../src/advisor/reward-scorer");

// Синтетическая мини-выгрузка: в половине забегов на 2-м этаже берут Inflame,
// и тогда на 3-м этаже Twin Strike берут в 80% случаев, без Inflame — в 20%.

const STARTER = [
  ...Array(5).fill("CARD.STRIKE_IRONCLAD"),
  ...Array(4).fill("CARD.DEFEND_IRONCLAD"),
  "CARD.BASH"
].map((id) => ({ id, floor_added_to_deck: 1 }));

function choice(id, picked, floor) {
  return { card: picked ? { id, floor_added_to_deck: floor } : { id }, was_picked: picked };
}

function syntheticRun(i, overrides = {}) {
  const hasInflame = i % 2 === 0;
  const pickTwin = hasInflame ? i % 10 !== 0 : i % 10 === 1;
  const first = hasInflame ? "CARD.INFLAME" : "CARD.SHRUG_IT_OFF";
  const second = pickTwin ? "CARD.TWIN_STRIKE" : "CARD.BODY_SLAM";
  return {
    run_hash: `synthetic-${i}`,
    player_token: `token-${i}`,
    build_id: "v0.111.1",
    game_mode: "standard",
    ascension: i % 5 === 4 ? 0 : 10,
    modifiers: [],
    was_abandoned: false,
    win: pickTwin ? i % 3 !== 0 : i % 4 === 0,
    players: [{
      character: "CHARACTER.IRONCLAD",
      deck: [...STARTER, { id: first, floor_added_to_deck: 2 }, { id: second, floor_added_to_deck: 3 }],
      relics: [{ id: "RELIC.BURNING_BLOOD", floor_added_to_deck: 1 }]
    }],
    map_point_history: [[
      { map_point_type: "ancient", player_stats: [{}] },
      { map_point_type: "monster", player_stats: [{ current_hp: 70, max_hp: 80, card_choices: [
        choice("CARD.INFLAME", hasInflame, 2), choice("CARD.ANGER", false, 2), choice("CARD.SHRUG_IT_OFF", !hasInflame, 2)
      ] }] },
      { map_point_type: "monster", player_stats: [{ current_hp: 60, max_hp: 80, card_choices: [
        choice("CARD.TWIN_STRIKE", pickTwin, 3), choice("CARD.BODY_SLAM", !pickTwin, 3), choice("CARD.HEADBUTT", false, 3)
      ] }] },
      { map_point_type: "shop", player_stats: [{ card_choices: [choice("CARD.ANGER", false, 4), choice("CARD.HEADBUTT", false, 4)] }] }
    ]],
    ...overrides
  };
}

const RUNS = 1200;
let tmpDir;
let table;
let tablePath;
let holdoutPath;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-context-"));
  const runs = [];
  for (let i = 0; i < RUNS; i += 1) runs.push(syntheticRun(i));
  // Неподходящие забеги: кооп, кастом, мод-персонаж, брошенный, дубликат.
  runs.push(syntheticRun(1, { run_hash: "coop", players: [...syntheticRun(1).players, ...syntheticRun(1).players] }));
  runs.push(syntheticRun(3, { run_hash: "custom", game_mode: "custom" }));
  runs.push(syntheticRun(5, { run_hash: "mod", players: [{ ...syntheticRun(5).players[0], character: "CHARACTER.MOD-HERO" }] }));
  runs.push(syntheticRun(7, { run_hash: "abandoned", was_abandoned: true }));
  runs.push(syntheticRun(8));
  const exportPath = path.join(tmpDir, "runs-test.jsonl.gz");
  fs.writeFileSync(exportPath, zlib.gzipSync(runs.map((r) => JSON.stringify(r)).join("\n")));
  holdoutPath = path.join(tmpDir, "holdout.jsonl.gz");
  table = await build([exportPath], { holdoutPath, meta: { generatedAt: "test" } });
  tablePath = path.join(tmpDir, "codex-context.json");
  fs.writeFileSync(tablePath, JSON.stringify(table));
});

after(() => {
  delete process.env.STS2_CODEX_CONTEXT_PATH;
  invalidateCodexContextCache();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function withTable(filePath, fn) {
  const previous = process.env.STS2_CODEX_CONTEXT_PATH;
  process.env.STS2_CODEX_CONTEXT_PATH = filePath;
  invalidateCodexContextCache();
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.STS2_CODEX_CONTEXT_PATH;
    else process.env.STS2_CODEX_CONTEXT_PATH = previous;
    invalidateCodexContextCache();
  }
}

const deckWithInflame = ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash", "Inflame"];
const deckWithShrug = deckWithInflame.slice(0, 10).concat("Shrug It Off");
const ironcladState = (deck) => ({ character: "CHARACTER.IRONCLAD", act: 1, floor: 3, hp: 60, maxHp: 80, deck, relics: ["Burning Blood"] });

test("holdout: детерминированный хэш, ~12% забегов", () => {
  assert.equal(fnv1a("abc"), fnv1a("abc"));
  assert.notEqual(fnv1a("abc"), fnv1a("abd"));
  let held = 0;
  for (let i = 0; i < 5000; i += 1) if (isHoldout({ run_hash: `run-${i}` })) held += 1;
  assert.ok(held > 450 && held < 750, `held=${held}`);
});

test("eligibleRun: только обычные одиночные ванильные доигранные забеги", () => {
  assert.equal(eligibleRun(syntheticRun(0)), true);
  assert.equal(eligibleRun(syntheticRun(0, { game_mode: "daily" })), false);
  assert.equal(eligibleRun(syntheticRun(0, { was_abandoned: true })), false);
  assert.equal(eligibleRun(syntheticRun(0, { modifiers: ["X"] })), false);
});

test("extractDecisions: магазин и Ancient не считаются, колода на момент решения", () => {
  const decisions = extractDecisions(syntheticRun(0));
  assert.equal(decisions.length, 2);
  assert.deepEqual(decisions[1].offered, ["TWIN_STRIKE", "BODY_SLAM", "HEADBUTT"]);
  assert.equal(decisions[1].deck.length, 11);
  assert.ok(decisions[1].deck.includes("INFLAME"));
  assert.ok(!decisions[0].deck.includes("INFLAME"));
  assert.deepEqual(decisions[1].relics, ["BURNING_BLOOD"]);
});

test("build: отложенные и неподходящие забеги не входят в таблицы", () => {
  const eligible = RUNS; // дубликат synthetic-8 отброшен
  assert.equal(table.counters.eligible, eligible);
  assert.equal(table.counters.duplicates, 1);
  const all = table.tiers.all.IRONCLAD;
  assert.equal(all.runs, eligible - table.counters.holdout);
  assert.ok(table.counters.holdout > 60 && table.counters.holdout < 220);
  assert.ok(table.tiers.a10.IRONCLAD.runs < all.runs);
  const holdout = zlib.gunzipSync(fs.readFileSync(holdoutPath)).toString().trim().split("\n");
  assert.equal(holdout.length, table.counters.holdoutStrong);
  assert.ok(!holdout[0].includes("player_token"), "player_token не переносится");
  assert.ok(!JSON.stringify(table).includes("token-"), "в таблицах нет player_token");
});

test("build: доля взятия по клеткам и пара Twin Strike × Inflame", () => {
  const all = table.tiers.all.IRONCLAD;
  const [o, p, , cells] = all.cards.TWIN_STRIKE;
  assert.equal(o, all.runs);
  assert.ok(p / o > 0.45 && p / o < 0.65);
  // Решение на 3-м этаже: колода из 11 карт → акт 1, корзина 0.
  assert.equal(cells[0], o);
  assert.equal(all.screens[0], all.decisions);
  assert.equal(all.screens[1], 0);
  const pair = all.pairs.TWIN_STRIKE["C:INFLAME"];
  assert.ok(pair, "пара с заметным эффектом сохранена");
  assert.ok(pair[1] / pair[0] > 0.75);
  assert.ok(pair[2] / pair[0] < 0.65, "ожидаемая доля — средняя по клетке");
  assert.ok(pairEffect(pair[0], pair[1], pair[2]) > 0.5);
  // Стартовые Strike/Defend как признак не хранятся.
  assert.ok(!Object.keys(all.pairs.TWIN_STRIKE).some((f) => /STRIKE_IRONCLAD|DEFEND_IRONCLAD/.test(f)));
});

test("pairEffect: усадка при малой выборке", () => {
  // 5 из 5 при ожидаемых 30% — почти не двигает; 500 из 500 — двигает сильно.
  assert.ok(pairEffect(5, 5, 1.5) < 0.3);
  assert.ok(pairEffect(500, 450, 150) > 2);
  assert.equal(pairEffect(0, 0, 0), 0);
});

test("getCardContext: признак колоды поднимает долю взятия, причина по-русски", () => {
  withTable(tablePath, () => {
    const withInflame = getCardContext({ id: "CARD.TWIN_STRIKE", name: "Twin Strike" }, ironcladState(deckWithInflame));
    const withShrug = getCardContext({ name: "Twin Strike" }, ironcladState(deckWithShrug));
    assert.ok(withInflame && withShrug);
    assert.equal(withInflame.tier, "a10");
    assert.ok(withInflame.pairDelta > 0.3);
    assert.ok(withShrug.pairDelta < 0);
    assert.ok(withInflame.scoreAdjust > withShrug.scoreAdjust);
    const reasons = formatContextReasons(withInflame);
    assert.match(reasons[0], /^с Inflame в колоде берут в \d+% \(обычно \d+%\)$/);
  });
});

test("getCardContext: ограничение сверху не даёт одному признаку перевернуть совет", () => {
  const extreme = JSON.parse(JSON.stringify(table));
  for (const tier of ["a10", "all"]) {
    extreme.tiers[tier].IRONCLAD.pairs.TWIN_STRIKE["C:INFLAME"] = [100000, 100000, 1000, 50000];
  }
  const extremePath = path.join(tmpDir, "extreme.json");
  fs.writeFileSync(extremePath, JSON.stringify(extreme));
  withTable(extremePath, () => {
    const ctx = getCardContext({ name: "Twin Strike" }, ironcladState(deckWithInflame));
    assert.ok(ctx.pairDelta <= 0.8 + 1e-9);
    assert.ok(Math.abs(ctx.totalDelta) <= 1.2 + 1e-9);
    assert.ok(ctx.scoreAdjust <= 1.9 + 1e-9);
  });
});

test("getCardContext: откат — нет таблиц, персонажа или карты", () => {
  withTable(path.join(tmpDir, "missing.json"), () => {
    assert.equal(getCardContext({ name: "Twin Strike" }, ironcladState(deckWithInflame)), null);
  });
  withTable(tablePath, () => {
    assert.equal(getCardContext({ name: "Twin Strike" }, { ...ironcladState(deckWithInflame), character: "Silent" }), null);
    assert.equal(getCardContext({ name: "Unknown Card" }, ironcladState(deckWithInflame)), null);
    assert.equal(getCardContext({ name: "Twin Strike" }, { deck: [] }), null);
    const skip = getScreenSkipShare(ironcladState(deckWithInflame));
    assert.equal(skip.share, 0);
  });
});

test("reward-scorer: данные заменяют ручные правила, без данных — откат на правила", () => {
  const state = ironcladState(deckWithInflame);
  const manual = withTable(path.join(tmpDir, "missing.json"), () => scoreRewardCard("Twin Strike", state));
  assert.equal(manual.breakdown.contextData, undefined);
  assert.ok(manual.breakdown.roleNeed > 0, "ручное правило «ранней колоде нужен урон»");
  assert.equal(manual.context, undefined);

  const withData = withTable(tablePath, () => scoreRewardCard("Twin Strike", state));
  assert.ok(withData.breakdown.contextData > 0);
  assert.equal(withData.breakdown.roleNeed, 0);
  assert.equal(withData.breakdown.deckSynergy, 0);
  assert.equal(withData.breakdown.archetypeSynergy, 0);
  assert.equal(withData.breakdown.actPressure, 0);
  assert.ok(withData.reasons.some((r) => r.startsWith("с Inflame в колоде берут")));
  assert.ok(!withData.reasons.includes("early deck still needs reliable damage"));
  assert.equal(withData.context.plus, "C:INFLAME");
});

test("reward-scorer: модель пропуска берёт долю взятия по клетке акт × размер колоды", () => {
  const result = withTable(tablePath, () => scoreRewardCards(["Twin Strike", "Body Slam", "Headbutt"], ironcladState(deckWithInflame)));
  if (!result.ranked.every((r) => r.community)) return; // нет базы Codex у какой-то карты
  assert.equal(result.skipModel.source, "context");
  assert.equal(result.skipModel.bar, 0.5);
  // В синтетике на этом экране карту берут всегда — пропуска нет.
  assert.ok(result.skipModel.communitySkip < 0.1);
  assert.notEqual(result.pick, null);
});
