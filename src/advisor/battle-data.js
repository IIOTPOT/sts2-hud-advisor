// battle-data.js — чистые, NaN-safe, throw-free assessment-хелперы для боевого
// совета (P1b-2). НЕ читает fs/Electron сам: данные приходят через monster-db /
// encounter-db. Заземляет рассуждение об HP врага и размере энкаунтера в
// извлечённых игровых данных, чтобы (а) неправдоподобные OCR-чтения HP не порождали
// ложный finish-совет, и (б) известный КРУПНЫЙ ростер получал качественную пометку.

const { findMonsterByName } = require("./monster-db");
const { findEncounterByMonsterNames } = require("./encounter-db");

// PLAUSIBLE_MAX_HP — глобальный потолок правдоподобия max HP при НЕИЗВЕСТНОМ ростере.
// Выше обычного p90 (~300), но ниже 9999-сентинела боссов, поэтому случайный
// OCR-выброс 999/999 отбрасывается, а реальные бои проходят.
const PLAUSIBLE_MAX_HP = 600;

// LARGE_HP_THRESHOLD — порог «крупного» боя по верхней границе totalHpRange
// (~p75 энкаунтеров). roomType Elite/Boss также считаются крупными.
const LARGE_HP_THRESHOLD = 150;

// HP_TOLERANCE — небольшой множительный допуск, чтобы граничный OCR-шум не
// переотбраковывал правдоподобные чтения.
const HP_TOLERANCE = 1.1;

// assessEnemyHp(ocrEnemyHp, enemyNames) — помечает каждое чтение HP врага как
// plausible/implausible сравнением max с потолком. Известный непустой ростер ->
// потолок = max известных maxHp; иначе PLAUSIBLE_MAX_HP. НИКОГДА не мутирует вход.
function assessEnemyHp(ocrEnemyHp, enemyNames) {
  const readingsIn = Array.isArray(ocrEnemyHp) ? ocrEnemyHp : [];

  let ceiling = PLAUSIBLE_MAX_HP;
  if (Array.isArray(enemyNames) && enemyNames.length) {
    const knownMaxes = [];
    for (const name of enemyNames) {
      const record = findMonsterByName(name);
      const maxHp = Number(record && record.maxHp);
      if (Number.isFinite(maxHp) && maxHp > 0) knownMaxes.push(maxHp);
    }
    if (knownMaxes.length) ceiling = Math.max(...knownMaxes);
  }
  const limit = ceiling * HP_TOLERANCE;

  const readings = readingsIn.map((reading) => {
    const max = Number(reading && reading.max);
    const plausible = Number.isFinite(max) && max > 0 && max <= limit;
    return { ...reading, plausible };
  });

  return {
    readings,
    anyImplausible: readings.some((r) => !r.plausible),
    plausible: readings.filter((r) => r.plausible)
  };
}

const UNKNOWN_ENCOUNTER = { known: false, roomType: null, totalHpRange: null, large: false };

// assessEncounterSize(enemyNames) — качественный сигнал «крупный бой». Известный
// ростер -> findEncounterByMonsterNames -> { known, roomType, totalHpRange, large }.
// Неизвестный / пустой / не-массив / без совпадения -> unknown-форма. Throw-free.
function assessEncounterSize(enemyNames) {
  if (!Array.isArray(enemyNames) || !enemyNames.length) return { ...UNKNOWN_ENCOUNTER };
  const enc = findEncounterByMonsterNames(enemyNames);
  if (!enc) return { ...UNKNOWN_ENCOUNTER };

  const upper = Array.isArray(enc.totalHpRange) ? Number(enc.totalHpRange[1]) : NaN;
  const large =
    enc.roomType === "Elite" ||
    enc.roomType === "Boss" ||
    (Number.isFinite(upper) && upper >= LARGE_HP_THRESHOLD);

  return {
    known: true,
    roomType: enc.roomType || null,
    totalHpRange: enc.totalHpRange || null,
    large
  };
}

module.exports = {
  assessEnemyHp,
  assessEncounterSize,
  PLAUSIBLE_MAX_HP,
  LARGE_HP_THRESHOLD
};
