require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const {
  computeCommunityBase,
  formatCommunityReason,
  getCardCommunityStats,
  invalidateCodexCache,
  normalizeCharacter
} = require("../src/advisor/codex-metrics");
const { scoreRewardCard, scoreRewardCards } = require("../src/advisor/reward-scorer");
const { findCardByName, getAllCards } = require("../src/advisor/card-db");
const snapshot = require("../data/codex-metrics.json");

// Тесты опираются на закоммиченный снимок data/codex-metrics.json, но не на
// конкретные числа: при обновлении снимка проверяются свойства, а не значения.

function withSnapshotPath(filePath, fn) {
  const previous = process.env.STS2_CODEX_METRICS_PATH;
  process.env.STS2_CODEX_METRICS_PATH = filePath;
  invalidateCodexCache();
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.STS2_CODEX_METRICS_PATH;
    else process.env.STS2_CODEX_METRICS_PATH = previous;
    invalidateCodexCache();
  }
}

const ironcladStarter = {
  character: "Ironclad",
  act: 1,
  floor: 2,
  hp: 68,
  maxHp: 80,
  deck: ["Strike", "Strike", "Strike", "Strike", "Strike", "Defend", "Defend", "Defend", "Defend", "Bash"],
  relics: ["Burning Blood"]
};

// Карты персонажа с данными Codex, отсортированные по базовой силе.
function ironcladCardsByCommunityBase() {
  return getAllCards()
    .filter((card) => snapshot.cards.index[String(card.id).replace("CARD.", "")]?.color === "ironclad")
    .map((card) => ({ card, stats: getCardCommunityStats(card, "IRONCLAD") }))
    .filter((entry) => entry.stats)
    .sort((a, b) => a.stats.base - b.stats.base);
}

test("snapshot: has date, data_through and per-character a10 + all slices", () => {
  assert.ok(snapshot.fetchedAt);
  assert.ok(snapshot.dataThrough);
  for (const kind of ["cards", "relics"]) {
    for (const key of ["all", "a10", "all:IRONCLAD", "a10:IRONCLAD", "a10:SILENT"]) {
      const slice = snapshot[kind].slices[key];
      assert.ok(slice, `${kind} slice ${key} present`);
      assert.ok(Number(slice.totalRuns) > 0, `${kind} ${key} carries sample size`);
      assert.ok(Object.keys(slice.rows).length > 50, `${kind} ${key} has rows`);
    }
  }
});

test("normalizeCharacter accepts save ids, display names and Codex ids", () => {
  assert.equal(normalizeCharacter("CHARACTER.IRONCLAD"), "IRONCLAD");
  assert.equal(normalizeCharacter("The Ironclad"), "IRONCLAD");
  assert.equal(normalizeCharacter("Necrobinder"), "NECROBINDER");
  assert.equal(normalizeCharacter(""), null);
  assert.equal(normalizeCharacter(undefined), null);
});

test("lookup prefers the character a10 slice and resolves by id or by name", () => {
  const card = findCardByName("Bash") ? ironcladCardsByCommunityBase().at(-1).card : null;
  assert.ok(card, "an Ironclad card with community stats exists");
  const byId = getCardCommunityStats({ id: card.id }, "Ironclad");
  const byName = getCardCommunityStats({ name: card.name }, "CHARACTER.IRONCLAD");
  assert.equal(byId.slice, "a10:IRONCLAD");
  assert.deepEqual(byId, byName);
  // Без персонажа — общий срез.
  assert.match(getCardCommunityStats({ id: card.id }, null).slice, /^(a10|all)$/);
});

test("lookup returns null for an unknown card (caller falls back to old priors)", () => {
  assert.equal(getCardCommunityStats({ id: "CARD.NOT_A_REAL_CARD", name: "Not A Real Card" }, "IRONCLAD"), null);
});

test("shrinkage: a tiny sample stays near the centre, a big sample moves away", () => {
  const options = { key: "X", slice: "test", p0: 0.25, liftCenter: 0, pickPriorOffers: 100, liftPriorSeats: 1000 };
  const tiny = computeCommunityBase({ offered: 4, picked: 4, pickRate: 100, lift: 30, liftN: 5 }, options);
  const big = computeCommunityBase({ offered: 20000, picked: 14000, pickRate: 70, lift: 5, liftN: 20000 }, options);
  const bad = computeCommunityBase({ offered: 20000, picked: 1000, pickRate: 5, lift: -5, liftN: 20000 }, options);
  assert.ok(Math.abs(tiny.base - 5.8) < 1.5, `tiny sample shrunk toward centre, got ${tiny.base}`);
  assert.ok(big.base > tiny.base + 1, `big popular sample is clearly above, got ${big.base}`);
  assert.ok(bad.base < 4.2, `big unpopular sample is clearly below, got ${bad.base}`);
  // lift = null (n < 20) не влияет.
  const noLift = computeCommunityBase({ offered: 20000, picked: 5000, pickRate: 25, lift: null, liftN: 0 }, options);
  assert.equal(noLift.liftTerm, 0);
});

test("formatCommunityReason: short Russian «берут в N%, винрейт ±M%»", () => {
  assert.equal(formatCommunityReason({ pickRate: 68.2, lift: 3.4, offered: 5000 }), "берут в 68%, винрейт +3%");
  assert.equal(formatCommunityReason({ pickRate: 12, lift: -2.6, offered: 5000 }), "берут в 12%, винрейт −3%");
  assert.equal(formatCommunityReason({ pickRate: 40, lift: null, offered: 5000 }), "берут в 40%");
  assert.equal(formatCommunityReason({ pickRate: 40, lift: 1, offered: 50 }), "берут в 40%, винрейт +1% (мало данных)");
  assert.equal(formatCommunityReason(null), null);
});

test("scorer: base strength comes from Codex for the current character", () => {
  const { card, stats } = ironcladCardsByCommunityBase().at(-1);
  const result = scoreRewardCard(card.name, ironcladStarter);
  assert.equal(result.breakdown.basePrior, stats.base);
  assert.equal(result.community.slice, "a10:IRONCLAD");
  assert.equal(result.reasons[0], formatCommunityReason(stats));
});

test("scorer: community reason reaches the HUD detail line", () => {
  const entries = ironcladCardsByCommunityBase();
  const names = [entries.at(-1).card.name, entries[0].card.name, entries[Math.floor(entries.length / 2)].card.name];
  const advice = scoreRewardCards(names, ironcladStarter);
  assert.match(advice.detail, /берут в \d+%/);
});

test("scorer: in identical context a much stronger community card outranks a weak one", () => {
  const entries = ironcladCardsByCommunityBase();
  const strong = entries.at(-1);
  const weak = entries[0];
  // Нейтральный контекст: без колоды/акта контекстные правила почти не срабатывают.
  const state = { character: "Ironclad" };
  const advice = scoreRewardCards([weak.card.name, strong.card.name], state);
  assert.equal(advice.ranked[0].card.name, strong.card.name);
});

test("scorer: context rules still apply on top of the Codex base (HP-cost at low HP)", () => {
  const hpCost = getAllCards().find((card) =>
    (card.tags || []).includes("hp-cost") && getCardCommunityStats(card, "IRONCLAD"));
  assert.ok(hpCost, "an hp-cost card with community stats exists");
  const healthy = scoreRewardCard(hpCost.name, { ...ironcladStarter, hp: 80 });
  const dying = scoreRewardCard(hpCost.name, { ...ironcladStarter, hp: 10 });
  assert.equal(healthy.breakdown.basePrior, dying.breakdown.basePrior);
  assert.ok(dying.breakdown.hpRiskAdjustment < 0);
  assert.ok(dying.score < healthy.score);
});

test("scorer: falls back to the old prior when the card has no community stats", () => {
  const noStats = getAllCards().find((card) => !getCardCommunityStats(card, "IRONCLAD") && Number.isFinite(card.baseScore));
  assert.ok(noStats, "some local card has no Codex reward stats (tokens/events/new)");
  const result = scoreRewardCard(noStats.name, ironcladStarter);
  assert.equal(result.breakdown.basePrior, noStats.baseScore);
  assert.equal(result.community, null);
  assert.ok(!result.reasons.some((reason) => /^берут в/.test(reason)));
});

test("scorer: falls back to old priors for every card when the snapshot is missing", () => {
  const { card } = ironcladCardsByCommunityBase().at(-1);
  withSnapshotPath(path.join(__dirname, "no-such-codex-snapshot.json"), () => {
    const result = scoreRewardCard(card.name, ironcladStarter);
    assert.equal(result.breakdown.basePrior, Number(card.baseScore ?? 5));
    assert.equal(result.community, null);
  });
});
