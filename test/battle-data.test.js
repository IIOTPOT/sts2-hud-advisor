const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  assessEnemyHp,
  assessEncounterSize,
  PLAUSIBLE_MAX_HP,
  LARGE_HP_THRESHOLD
} = require("../src/advisor/battle-data");

// Юнит-покрытие P1b-2: чистые helpers assessEnemyHp + assessEncounterSize.
// NaN-safe, throw-free, non-mutating. Русские комментарии, английские имена.

// --- assessEnemyHp ---

// (1) Неправдоподобный max при неизвестном ростере (999 > PLAUSIBLE_MAX_HP).
test("P1b-2: assessEnemyHp flags an implausible max (999) for an unknown roster", () => {
  const out = assessEnemyHp([{ cur: 999, max: 999, ratio: 1 }]);
  assert.equal(out.readings.length, 1, "one reading returned");
  assert.equal(out.readings[0].plausible, false, "999/999 is implausible vs envelope");
  assert.equal(out.anyImplausible, true, "anyImplausible flagged");
  assert.equal(out.plausible.length, 0, "implausible reading excluded from plausible subset");
});

// (2) Правдоподобный max (44) проходит.
test("P1b-2: assessEnemyHp keeps a plausible max (44) for an unknown roster", () => {
  const out = assessEnemyHp([{ cur: 20, max: 44, ratio: 0.45 }]);
  assert.equal(out.readings[0].plausible, true, "44 is plausible");
  assert.equal(out.anyImplausible, false, "nothing implausible");
  assert.equal(out.plausible.length, 1, "kept in plausible subset");
});

// (3) Enemy-name-aware: ['Axebot'] (maxHp 44) делает 999/999 неправдоподобным.
test("P1b-2: assessEnemyHp uses the known roster ceiling — ['Axebot'] rejects 999/999", () => {
  const out = assessEnemyHp([{ cur: 999, max: 999, ratio: 1 }], ["Axebot"]);
  assert.equal(out.readings[0].plausible, false, "999 exceeds Axebot's known maxHp envelope");
  assert.equal(out.anyImplausible, true, "flagged implausible against the roster ceiling");
});

// (4) []/null degrade -> пустая форма, throw-free.
test("P1b-2: assessEnemyHp degrades to an empty shape for []/null/malformed (throw-free)", () => {
  for (const input of [[], null, undefined, "nope", 42]) {
    const out = assessEnemyHp(input);
    assert.deepStrictEqual(
      out,
      { readings: [], anyImplausible: false, plausible: [] },
      "empty/invalid input -> empty assessment shape"
    );
  }
});

// (5) Вход НЕ мутируется.
test("P1b-2: assessEnemyHp never mutates its input", () => {
  const input = [{ cur: 20, max: 44, ratio: 0.45 }];
  const snapshot = JSON.parse(JSON.stringify(input));
  assessEnemyHp(input, ["Axebot"]);
  assert.deepStrictEqual(input, snapshot, "input array + objects unchanged after call");
});

// --- assessEncounterSize ---

// (6) 4-monster Bowlbug roster -> large:true.
test("P1b-2: assessEncounterSize(4 Bowlbug monsters) reports large:true", () => {
  const out = assessEncounterSize([
    "BowlbugEgg",
    "BowlbugSilk",
    "BowlbugNectar",
    "BowlbugRock"
  ]);
  assert.equal(out.known, true, "roster resolves to a known encounter");
  assert.equal(out.large, true, "Bowlbugs ([141,151]) is large");
  assert.deepStrictEqual(out.totalHpRange, [141, 151], "totalHpRange echoed");
  assert.equal(out.roomType, "Monster", "roomType echoed");
});

// (7) ['Axebot'] -> known:true, large:false ([40,44] < threshold, roomType Monster).
test("P1b-2: assessEncounterSize(['Axebot']) reports known:true, large:false", () => {
  const out = assessEncounterSize(["Axebot"]);
  assert.equal(out.known, true, "Axebot resolves to a known encounter");
  assert.equal(out.large, false, "[40,44] Monster is not large");
});

// (8) null/[]/unknown -> known:false, large:false, throw-free.
test("P1b-2: assessEncounterSize degrades to known:false,large:false for null/[]/unknown (throw-free)", () => {
  for (const input of [null, undefined, [], "nope", ["NoSuchMonster9999"]]) {
    const out = assessEncounterSize(input);
    assert.deepStrictEqual(
      out,
      { known: false, roomType: null, totalHpRange: null, large: false },
      "unknown/empty roster -> unknown shape"
    );
  }
});

// (9) Sanity: экспортированные константы — конечные числа в ожидаемых диапазонах.
test("P1b-2: module constants are finite and sanely ordered", () => {
  assert.ok(Number.isFinite(PLAUSIBLE_MAX_HP) && PLAUSIBLE_MAX_HP > LARGE_HP_THRESHOLD, "PLAUSIBLE_MAX_HP > LARGE_HP_THRESHOLD");
  assert.ok(Number.isFinite(LARGE_HP_THRESHOLD) && LARGE_HP_THRESHOLD > 0, "LARGE_HP_THRESHOLD positive finite");
  assert.ok(PLAUSIBLE_MAX_HP < 9999, "envelope sits below the boss sentinel");
});
