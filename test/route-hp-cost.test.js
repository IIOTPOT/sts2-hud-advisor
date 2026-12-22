const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createLookup, simulate } = require("../src/advisor/advice/route");

// Маршрут на единой цене HP: лучшее HP у босса ценится до «нужного на босса», сверх — мало
// (Древний вернёт 80–100% недостающего); элиты желаннее на низком возвышении; элита прямо перед
// боссом без костра — штраф; с Ectoplasm магазины бесполезны (золото не копится).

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
  gold: { monster: 15, elite: 38, treasure: 45 }
};
const STATS = { floorBuckets: [3, 6, 9, 12], hpBuckets: [15, 25, 35, 50], characters: { ALL: { low: { 1: CELL }, high: { 1: CELL } } } };

function ctx(extra = {}) {
  const state = { ascension: extra.ascension ?? 0 };
  return { lookup: createLookup(STATS, state), act: 1, maxHp: 80, hp: 80, gold: 99, factor: 1, startIndex: 2, ascension: 0, ...extra };
}

test("route: elite straight into the boss (no campfire between) scores below elite → campfire → boss", () => {
  const into = simulate("RMEB", ctx());
  const rested = simulate("EMRB", ctx());
  assert.equal(into.eliteBeforeBoss, true);
  assert.equal(rested.eliteBeforeBoss, false);
  assert.ok(rested.score > into.score, `${rested.score} > ${into.score}`);
});

test("route: an elite is worth more on low ascension than on A9+", () => {
  const gain = (asc) => simulate("MEMRMB", ctx({ ascension: asc })).score - simulate("MMMRMB", ctx({ ascension: asc })).score;
  assert.ok(gain(0) > gain(10), `A0 ${gain(0)} > A10 ${gain(10)}`);
});

test("route: HP above the boss need is worth little at the end of the act (Ancient refund)", () => {
  // 80 и 72 HP у босса: оба выше нужного — разница в очках мала; 40 против 32 — заметна.
  const high = simulate("MB", ctx({ hp: 80 })).score - simulate("MB", ctx({ hp: 72 })).score;
  const low = simulate("MB", ctx({ hp: 48 })).score - simulate("MB", ctx({ hp: 40 })).score;
  assert.ok(low > high * 2, `low ${low} vs high ${high}`);
});

test("route: with Ectoplasm shops are not useful (no gold)", () => {
  const plain = simulate("SMB", ctx({ gold: 300 }));
  const ecto = simulate("SMB", ctx({ gold: 300, relicIds: ["RELIC.ECTOPLASM"] }));
  assert.equal(plain.usefulShops, 1);
  assert.equal(ecto.usefulShops, 0);
});
