const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  getAllEncounters,
  findEncounterByName,
  findEncounterByMonsterNames,
  invalidateEncounterCache
} = require("../src/advisor/encounter-db");

// Юнит-покрытие P1b-2: encounter-db loader (зеркало monster-db). Throw-free,
// []/null degrade, set-aware roster matching. Русские комментарии, английские имена.

// (1) getAllEncounters — непустой массив, у каждой записи есть _key.
test("P1b-2: getAllEncounters() returns a non-empty array; every record carries _key", () => {
  const all = getAllEncounters();
  assert.ok(Array.isArray(all), "result is an array");
  assert.ok(all.length > 0, "array is non-empty");
  for (const rec of all) {
    assert.equal(typeof rec._key, "string", "each record carries a normalized _key string");
    assert.ok(rec._key.length > 0, "_key is non-empty");
  }
});

// (2) findEncounterByName — известное имя -> запись; неизвестное -> null.
test("P1b-2: findEncounterByName resolves a known encounter and returns null for unknown", () => {
  const known = findEncounterByName("Bowlbugs Normal");
  assert.ok(known, "Bowlbugs Normal is a known encounter");
  assert.equal(known.name, "Bowlbugs Normal", "returns the matching record");
  assert.equal(findEncounterByName("NoSuchEncounter9999"), null, "unknown name -> null");
});

// (3) findEncounterByMonsterNames — single-monster roster.
test("P1b-2: findEncounterByMonsterNames(['Axebot']) resolves to 'Axebots Normal'", () => {
  const enc = findEncounterByMonsterNames(["Axebot"]);
  assert.ok(enc, "Axebot roster resolves");
  assert.equal(enc.name, "Axebots Normal", "single Axebot -> Axebots Normal");
});

// (4) findEncounterByMonsterNames — 4-monster Bowlbug roster (exact set equality).
test("P1b-2: findEncounterByMonsterNames(4 Bowlbug monsters) resolves to 'Bowlbugs Normal'", () => {
  const enc = findEncounterByMonsterNames([
    "BowlbugEgg",
    "BowlbugSilk",
    "BowlbugNectar",
    "BowlbugRock"
  ]);
  assert.ok(enc, "Bowlbug roster resolves");
  assert.equal(enc.name, "Bowlbugs Normal", "4-monster Bowlbug roster -> Bowlbugs Normal");
});

// (5) Unknown / null roster -> null, throw-free.
test("P1b-2: findEncounterByMonsterNames degrades to null for unknown/null/[] roster (throw-free)", () => {
  assert.equal(findEncounterByMonsterNames(["NoSuchMonster"]), null, "unknown roster -> null");
  assert.equal(findEncounterByMonsterNames(null), null, "null roster -> null");
  assert.equal(findEncounterByMonsterNames([]), null, "empty roster -> null");
  assert.equal(findEncounterByMonsterNames("nope"), null, "non-array roster -> null");
});

// (6) invalidateEncounterCache — присутствует и не бросает.
test("P1b-2: invalidateEncounterCache() is callable and throw-free", () => {
  assert.doesNotThrow(() => invalidateEncounterCache(), "cache invalidation is safe");
  // После сброса повторная загрузка по-прежнему отдаёт непустой массив.
  assert.ok(getAllEncounters().length > 0, "reload after invalidation still works");
});
