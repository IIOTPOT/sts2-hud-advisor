const { test } = require("node:test");
const assert = require("node:assert/strict");
const { intentsIndicateRamping, monsterDangerSignal } = require("../src/advisor/monster-db");

// Юнит-покрытие P1b: ramping выводится из STRUCTURED intents[] (description у всех 117
// монстров пуст). Чистый helper intentsIndicateRamping + intents-aware monsterDangerSignal.
// Русские комментарии, английские имена монстров (CLAUDE.md). Это unit-ассерты на helper,
// НЕ golden — никакого hand-written advice-текста.

// (1) TRUE: buff+attack и эскалация урона атак.
test("P1b: intentsIndicateRamping TRUE for a Buff+attack roster", () => {
  assert.equal(
    intentsIndicateRamping([{ type: "Buff" }, { type: "SingleAttack", damage: 8 }]),
    true,
    "buff/strength intent alongside an attack intent ramps"
  );
});

test("P1b: intentsIndicateRamping TRUE for strictly-escalating attack damage", () => {
  assert.equal(
    intentsIndicateRamping([
      { type: "SingleAttack", damage: 5 },
      { type: "SingleAttack", damage: 9 }
    ]),
    true,
    "strictly increasing per-attack damage ramps"
  );
});

// (2) FALSE: плоские атаки, чистый Defend, и null/[]/malformed.
test("P1b: intentsIndicateRamping FALSE for a flat pure-attack roster", () => {
  assert.equal(
    intentsIndicateRamping([
      { type: "SingleAttack", damage: 5 },
      { type: "SingleAttack", damage: 5 }
    ]),
    false,
    "flat/equal attack damage does not ramp"
  );
});

test("P1b: intentsIndicateRamping FALSE for a pure-Defend roster", () => {
  assert.equal(
    intentsIndicateRamping([{ type: "Defend" }, { type: "Defend" }]),
    false,
    "no buff+attack combo and no escalation -> not ramping"
  );
});

test("P1b: intentsIndicateRamping FALSE / throw-free for null, undefined, [], and malformed input", () => {
  assert.equal(intentsIndicateRamping(null), false, "null is safe -> false");
  assert.equal(intentsIndicateRamping(undefined), false, "undefined is safe -> false");
  assert.equal(intentsIndicateRamping([]), false, "empty array -> false");
  assert.equal(intentsIndicateRamping("nope"), false, "non-array -> false");
  // Malformed entries (отсутствующий type, не-объекты, отсутствующий damage) — без throw.
  assert.equal(
    intentsIndicateRamping([null, {}, { type: 123 }, { type: "SingleAttack" }]),
    false,
    "malformed intents do not throw and do not falsely ramp"
  );
});

// (3) monsterDangerSignal('Axebot') — известный ramping-враг из structured intents
// (Defend, Buff, MultiAttack, Buff, SingleAttack, Debuff). У Axebot нет description,
// поэтому сигнал должен прийти ИМЕННО из structured-intents ветки.
test("P1b: monsterDangerSignal('Axebot') = {known:true, priority:true, reason:<non-empty string>}", () => {
  const signal = monsterDangerSignal("Axebot");
  // Точная форма: ровно ключи known/priority/reason.
  assert.deepStrictEqual(
    Object.keys(signal).sort(),
    ["known", "priority", "reason"],
    "shape is exactly {known, priority, reason}"
  );
  assert.equal(signal.known, true, "Axebot is a known monster");
  assert.equal(signal.priority, true, "Axebot ramps (Buff + attack intents)");
  assert.equal(typeof signal.reason, "string", "reason is a string");
  assert.ok(signal.reason.length > 0, "reason is non-empty (English monster name)");
});

// (4) Регрессия: неизвестный монстр degrade'ит к {known:false, priority:false, reason:null}.
test("P1b: monsterDangerSignal(<unknown>) degrades to {known:false, priority:false, reason:null}", () => {
  const signal = monsterDangerSignal("NoSuchMonster9999");
  assert.deepStrictEqual(
    signal,
    { known: false, priority: false, reason: null },
    "unknown monster degrade path unchanged"
  );
});
