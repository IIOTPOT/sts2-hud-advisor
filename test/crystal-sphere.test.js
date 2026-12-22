require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { buildModAnalysis, interpretSnapshot } = require("../src/advisor/mod-bridge");
const {
  CATALOG, SIMULATED_EV, DEBT_COST, adviseCrystalSphere, entryEstimate, divinationsNeeded, zoneName
} = require("../src/advisor/advice/crystal-sphere");

// Мини-игра Crystal Sphere: совет по видимому состоянию (фикстуры мода 0.3.5).

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function analysis(name) {
  const mod = interpretSnapshot(fixture(name), { now: NOW });
  assert.equal(mod.status, "ok");
  assert.equal(mod.screenType, "crystal_sphere");
  return buildModAnalysis(mod, {});
}

function moveCells(move) {
  const cells = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (move.tool === "small" && (dx || dy)) continue;
      cells.push(`${move.x + dx},${move.y + dy}`);
    }
  }
  return cells;
}

test("crystal-sphere/rules: catalog from game code — 15 items, 51 cells", () => {
  assert.equal(CATALOG.reduce((n, c) => n + c.count, 0), 15);
  assert.equal(CATALOG.reduce((n, c) => n + c.count * c.w * c.h, 0), 51);
  assert.equal(CATALOG[0].key, "relic", "relic is placed first (largest)");
  assert.equal(divinationsNeeded([[0, 0]]), 1);
  assert.equal(divinationsNeeded([[0, 0], [2, 2]]), 1);
  assert.equal(divinationsNeeded([[0, 0], [3, 3]]), 4);
  assert.equal(zoneName(0, 0, 11, 11), "левый верхний угол");
  assert.equal(zoneName(5, 5, 11, 11), "центр");
});

test("crystal-sphere/empty grid: a big divination on fogged cells, readable place, fits HUD", () => {
  const { advice, screenType } = analysis("crystal-sphere-empty.json");
  assert.equal(screenType, "crystal_sphere");
  assert.equal(advice.move.tool, "big");
  assert.match(advice.recommendation, /^Большое: .+ \(ряд \d+, ст\. \d+\)$/);
  assert.ok(advice.recommendation.length <= 70);
  assert.ok(advice.detail.length <= 110, advice.detail);
  assert.match(advice.detail, /осталось 3/);
  assert.equal(advice.diagram.length, 11);
  assert.ok(advice.diagram.join("").includes("*"));
  // Детерминизм: тот же снимок → тот же ход.
  const again = analysis("crystal-sphere-empty.json");
  assert.deepEqual(again.advice.move, advice.move);
});

test("crystal-sphere/partial good item: the move finishes the partly visible rare card", () => {
  const { advice } = analysis("crystal-sphere-partial-card.json");
  const cells = moveCells(advice.move);
  for (const cell of ["5,5", "6,5", "5,6", "6,6"]) {
    if (cell === "5,5") continue; // уже открыта
    assert.ok(cells.includes(cell), `covers hidden card cell ${cell}`);
  }
  assert.match(advice.detail, /редкую карту/);
});

test("crystal-sphere/curse edge: never completes the visible Doubt", () => {
  const { advice } = analysis("crystal-sphere-curse-edge.json");
  const cells = moveCells(advice.move);
  const curseHidden = ["8,4", "7,5", "8,5"];
  assert.ok(!curseHidden.every((c) => cells.includes(c)), "does not uncover the rest of the curse");
  assert.equal(advice.move.curseRisk < 0.2, true);
});

test("crystal-sphere/last divination: finishes the almost open card", () => {
  const { advice } = analysis("crystal-sphere-last.json");
  assert.ok(moveCells(advice.move).includes("3,7"), "uncovers the last hidden card cell");
  assert.match(advice.detail, /необычную карту/);
  assert.match(advice.detail, /осталось 1/);
});

test("crystal-sphere/finished: no divinations left → proceed, list what you get", () => {
  const block = fixture("crystal-sphere-last.json").crystalSphere;
  const advice = adviseCrystalSphere({ ...block, divinationsLeft: 0, finished: true });
  assert.match(advice.recommendation, /Продолжить/);
  assert.equal(advice.move, null);
});

test("crystal-sphere/snapshot: hidden contents never reach the advisor (only visible fields kept)", () => {
  const snap = fixture("crystal-sphere-empty.json");
  snap.crystalSphere.secretItems = [{ type: "Relic", x0: 3, y0: 3 }];
  const mod = interpretSnapshot(snap, { now: NOW });
  assert.equal(mod.offer.secretItems, undefined);
  assert.deepEqual(Object.keys(mod.offer).sort(), ["divinationsLeft", "finished", "height", "items", "parts", "rows", "tool", "width"]);
});

test("crystal-sphere/entry: rules estimate picks the option with higher net value and is locked-aware", () => {
  const options = [
    { index: 0, key: "CRYSTAL_SPHERE.pages.INITIAL.options.UNCOVER_FUTURE", description: "loc: -87 gold", locked: false },
    { index: 1, key: "CRYSTAL_SPHERE.pages.INITIAL.options.PAYMENT_PLAN", description: "", locked: false }
  ];
  const estimate = entryEstimate(options, 200);
  assert.equal(estimate.cost, 87);
  assert.equal(estimate.uncoverNet, SIMULATED_EV[3] - 87);
  assert.equal(estimate.planNet, SIMULATED_EV[6] - DEBT_COST);
  assert.equal(estimate.best, estimate.uncoverNet > estimate.planNet ? "uncover" : "plan");
  assert.match(estimate.text, /^По правилам: 3 предсказания/);

  const result = analysis("crystal-sphere-empty.json");
  assert.ok(result); // экран мини-игры не ломает совет события
  const event = buildModAnalysis(interpretSnapshot(fixture("event-crystal-sphere-locked.json"), { now: NOW }), {});
  assert.match(event.advice.recommendation, /loc:Payment Plan/);
  assert.match(event.advice.detail, /По правилам/);
  assert.doesNotMatch(event.advice.recommendation, /loc:Uncover Future/);
});
