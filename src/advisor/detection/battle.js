// Battle entity detection (RFAC-01 / D-01). Moved verbatim from analyzer.js —
// pickHpMatch + detectBasics. Pure detection: returns entities (HP/maxHp/gold/floor),
// no scoring (RFAC-02). These two functions use only String/regex/Number — no DB or
// text-utils import is required. The detectBasics return shape { hp, maxHp, gold, floor }
// is pinned by golden-master `observed` — do not alter. detectCards stays in reward.js
// (the battle path imports it); looksLikeBattleHud is a classification heuristic and
// lives in screen-router.js (D-03), not here.

function pickHpMatch(text, state = {}) {
  const candidates = [...String(text || "").matchAll(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/g)]
    .map((match) => ({
      hp: Number(match[1]),
      maxHp: Number(match[2])
    }))
    .filter((candidate) => candidate.maxHp > 0 && candidate.maxHp <= 250)
    .filter((candidate) => candidate.hp >= 0 && candidate.hp <= candidate.maxHp);

  if (!candidates.length) return null;

  const stateMaxHp = Number(state.maxHp);
  const stateHp = Number(state.hp);
  const withExpectedMax = Number.isFinite(stateMaxHp)
    ? candidates.filter((candidate) => candidate.maxHp === stateMaxHp)
    : [];
  const pool = withExpectedMax.length ? withExpectedMax : candidates;

  if (Number.isFinite(stateHp)) {
    return pool.sort((a, b) => Math.abs(a.hp - stateHp) - Math.abs(b.hp - stateHp))[0];
  }

  return pool.sort((a, b) => b.maxHp - a.maxHp || b.hp - a.hp)[0];
}

// MULTIHIT_RE — мульти-хит намерение врага «перХит × количество» (BAT-01).
// Глиф-толерантность (Pitfall 3): множитель OCR'ится как x / × (U+00D7) / X / *,
// с произвольными пробелами вокруг. Кванторы ограничены `\d{1,3}` (perHit) и
// `\d{1,2}` (hits) — линейный, без вложенных квантификаторов (Security V5, no ReDoS).
// Глобальный флаг — для matchAll, как у pickHpMatch.
const MULTIHIT_RE = /\b(\d{1,3})\s*[x×X*]\s*(\d{1,2})\b/g;

// BARE_ANCHOR_RE — одиночное число (pre-summed total «18»), но ТОЛЬКО когда оно
// текстово прижато к ключевому слову урона/атаки. Принимается с ПОНИЖЕННОЙ
// уверенностью, когда мульти-хит не распознан (A1 format tolerance): игра может
// показать уже просуммированный урон без множителя.
// CR-01 fix: раньше брался Math.max по ВСЕМ числам экрана — это латчило случайные
// UI-числа (block 25, gold и т.п.) и выдавало фабрикованный урон на низкой
// уверенности (нарушение BAT-04 «никаких выдуманных чисел»). Теперь принимаем число
// только если рядом стоит damage/attack-якорь — стрейные числа (включая блок игрока,
// WR-03) больше не латчатся. Глиф-/порядок-толерантно: «18 damage» и
// «attack … 18 / incoming 18 / deals 18».
const BARE_ANCHOR_RE = /(\d{1,3})\s*(?:damage|dmg)\b|\b(?:attack|intent|incoming|deals?|hits?\s+for)\D{0,12}?(\d{1,3})\b/ig;

// parseEnemyIntents — DB-free парсер намерений врага из недоверенного OCR-текста.
// Возвращает { intents, totalIncoming, intentConfidence }. observed (второй
// аргумент) — это shape detectBasics { hp, maxHp, gold, floor }; передаётся
// извне (НЕ импортируем и НЕ вызываем detectBasics здесь, чтобы модуль остался
// DB-free и без циклических связей). Используется для отсева чисел-коллизий.
function parseEnemyIntents(ocrText, observed = {}) {
  const text = String(ocrText || "");
  if (!text) {
    return { intents: [], totalIncoming: 0, intentConfidence: "none" };
  }

  // Шаг 1: мульти-хит «N×M» — самая однозначная форма (почти не коллидирует).
  const intents = [...text.matchAll(MULTIHIT_RE)]
    .map((match) => {
      const perHit = Number(match[1]);
      const hits = Number(match[2]);
      return { perHit, hits, total: perHit * hits, multi: true };
    })
    // Численные sanity-caps (Pitfall 3): отсекаем абсурд (6×33=198 на Act 1).
    .filter((intent) => intent.perHit > 0 && intent.perHit <= 999 && intent.hits >= 1 && intent.hits <= 30);

  if (intents.length) {
    const totalIncoming = sumIncomingDamage(intents);
    return { intents, totalIncoming, intentConfidence: "ok" };
  }

  // Шаг 2: мульти-хит не найден — пробуем ЯКОРЕННЫЙ bare pre-summed total (A1
  // degrade-safe). Берём только числа, прижатые к damage/attack-ключевику
  // (CR-01/WR-03: больше НЕ Math.max по всем числам экрана). Дополнительно
  // исключаем совпадения с hp/maxHp/gold/floor (Pitfall 2 collision).
  const collisions = new Set(
    [observed.hp, observed.maxHp, observed.gold, observed.floor]
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value))
  );

  const anchored = [...text.matchAll(BARE_ANCHOR_RE)]
    .map((match) => Number(match[1] || match[2]))
    .filter((value) => Number.isFinite(value) && value > 0 && value <= 999 && !collisions.has(value));

  if (anchored.length) {
    // Несколько якорённых чисел — берём максимум как наиболее вероятный суммарный
    // урон-намерение; одно значение, помеченное как НЕ multi и низкой уверенности.
    const total = Math.max(...anchored);
    const single = [{ perHit: total, hits: 1, total, multi: false }];
    return { intents: single, totalIncoming: total, intentConfidence: "low" };
  }

  return { intents: [], totalIncoming: 0, intentConfidence: "none" };
}

// sumIncomingDamage — сумма total по всем намерениям. Чистая редукция.
function sumIncomingDamage(intents) {
  return (intents || []).reduce((sum, intent) => sum + (Number(intent.total) || 0), 0);
}

// ENEMY_HP_MIN — нижний порог max-HP, ниже которого пара N/M считается UI-счётчиком
// (например «3/3» — заряд/счётчик статуса/блок), а не полоской HP врага.
const ENEMY_HP_MIN = 10;

// parseEnemyHp — DB-free парсер HP врага из недоверенного OCR-текста. Возвращает
// массив [{cur, max, ratio}] (может быть несколько врагов), [] когда ничего не
// распознано. Дизамбигуация (тот же стиль, что pickHpMatch / parseEnemyIntents):
//   1) собираем все пары `N/M` тем же ограниченным (\d{1,3}) ReDoS-безопасным шаблоном;
//   2) ОТБРАСЫВАЕМ собственную полоску игрока — пару, совпадающую с известным HP/maxHp
//      (observed → fallback runState), а также любую пару, чей max === pMax (полоска
//      игрока узнаётся по максимуму даже если cur OCR'ится с ошибкой);
//   3) ОТБРАСЫВАЕМ мелкие счётчики (max < ENEMY_HP_MIN, например «3/3») и неправдоподобные
//      пары (max > 999, cur > max, cur < 0).
// NaN-safe: сравнения с pHp/pMax только под Number.isFinite. BAT-04: это ТОЛЬКО парсинг
// — никакого совета и никакой exact-lethal арифметики здесь нет.
function parseEnemyHp(ocrText, observed = {}, runState = {}) {
  const text = String(ocrText || "");
  if (!text) return [];

  const pHp = Number.isFinite(Number(observed.hp)) ? Number(observed.hp) : Number(runState.hp);
  const pMax = Number.isFinite(Number(observed.maxHp)) ? Number(observed.maxHp) : Number(runState.maxHp);

  const seen = new Set();
  const result = [];
  for (const match of text.matchAll(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/g)) {
    const cur = Number(match[1]);
    const max = Number(match[2]);
    // Правдоподобная полоска HP врага (отсев мелких счётчиков и абсурда).
    if (!(max >= ENEMY_HP_MIN && max <= 999 && cur >= 0 && cur <= max)) continue;
    // Отбрасываем собственную полоску игрока.
    if (Number.isFinite(pHp) && Number.isFinite(pMax) && cur === pHp && max === pMax) continue;
    if (Number.isFinite(pMax) && max === pMax) continue;
    const key = `${cur}/${max}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ cur, max, ratio: Math.round((cur / max) * 100) / 100 });
  }
  return result;
}

function detectBasics(ocrText, state = {}) {
  const text = String(ocrText || "");
  const hpMatch = pickHpMatch(text, state);
  const goldMatch = text.match(/\b(?:gold|coin|coins)\s*:?\s*(\d{1,4})\b/i);
  const floorMatch = text.match(/\bfloor\s*(\d{1,2})\b/i);
  return {
    hp: hpMatch ? hpMatch.hp : null,
    maxHp: hpMatch ? hpMatch.maxHp : null,
    gold: goldMatch ? Number(goldMatch[1]) : null,
    floor: floorMatch ? Number(floorMatch[1]) : null
  };
}

module.exports = { detectBasics, pickHpMatch, parseEnemyIntents, sumIncomingDamage, parseEnemyHp };
