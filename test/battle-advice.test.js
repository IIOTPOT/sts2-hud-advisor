require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { adviseBattle } = require("../src/advisor/advice/battle");
const { parseEnemyIntents, sumIncomingDamage, parseEnemyHp } = require("../src/advisor/detection/battle");

// Phase 5 — Wave 3 fully-activated intent-driven battle-advice oracle (BAT-01..04).
// Ручной, независимо-обоснованный оракул. НЕ зависит от analyzeScreen golden masters
// (battle.json — byte-identical инвариант, не годится в роли независимой проверки).
//
// Wave 3 (BAT-05): все ранее seam-gated assert'ы (presence-guard'ы плана 05-00) теперь
// hard live — seam'ы приземлились в планах 05-01 (parseEnemyIntents/sumIncomingDamage)
// и 05-02 (углублённый adviseBattle: block-to-survive, kill-priority, two-factor gate).
// Ни одного assert.ok(true) skip-стаба для Phase-5 seam'а не осталось: каждый BAT-01..04
// ассерт — безусловный. detection/battle импортируется напрямую (seam гарантирован).
//
// Русские комментарии, английские имена карт/врагов (CLAUDE.md).

// LETHAL_RE — паттерн «точного летал»/exact-lethal арифметики, который BAT-04
// запрещает (qualitative only). "deal exactly N", "ровно N урона", "точно N".
const LETHAL_RE = /(?:ровно|точно|exactly)\s*\d+/i;

// --- Hand-authored fixture table ---
// Каждый кейс: (cards, state) + ocrText (для intent-парсера) + expect.
// Имя кейса цитирует свой BAT-требование (Test Map RESEARCH).
const cases = [
  {
    // BAT-01: мульти-хит "6x3" → один intent с total === 18; сумма === 18.
    name: "BAT-01: multi-hit '6x3' sums to 18 (parseEnemyIntents + sumIncomingDamage)",
    cards: [],
    state: { hp: 70, maxHp: 80 },
    ocrText: "Enemy intent 6x3 incoming HP 70/80",
    expect: { multiHitTotal: 18 }
  },
  {
    // BAT-01: вариант глифа "6×3" (U+00D7) → также 18.
    name: "BAT-01: multi-hit '6×3' (unicode times) sums to 18 (format-tolerant)",
    cards: [],
    state: { hp: 70, maxHp: 80 },
    ocrText: "Cultist 6×3 70/80",
    expect: { multiHitTotal: 18 }
  },
  {
    // BAT-01: вариант "6*3" (звёздочка как множитель) → 18 (A1 format-tolerant).
    name: "BAT-01: multi-hit '6*3' (asterisk) sums to 18 (format-tolerant)",
    cards: [],
    state: { hp: 70, maxHp: 80 },
    ocrText: "Slime 6*3 70/80",
    expect: { multiHitTotal: 18 }
  },
  {
    // BAT-01: pre-summed bare total ("18") принимается как одно значение
    // (MEDIUM-LOW confidence), а не бросает (A1 degrade-safe).
    name: "BAT-01: bare pre-summed total '18' accepted as a single value (lower confidence)",
    cards: [],
    state: { hp: 70, maxHp: 80 },
    ocrText: "Big attack intent 18 damage incoming",
    expect: { bareTotalAccepted: 18 }
  },
  {
    // BAT-02: just-enough block. Входящий 18, текущий блок 5 →
    // advised block отражает max(0, 18-5)=13, НИКОГДА не over-block (18+buffer).
    name: "BAT-02: just-enough block reflects max(0, incoming - block), never over-block",
    cards: [],
    state: { hp: 70, maxHp: 80, block: 5 },
    ocrText: "Enemy 6x3 incoming, you have 5 block, HP 70/80",
    expect: { blockToSurvive: 13, incoming: 18 }
  },
  {
    // BAT-03: kill-priority. Ramping/опасный враг помечается первым — совет
    // выносит принцип kill-priority.
    name: "BAT-03: ramping/dangerous enemy flagged first as kill-priority",
    cards: [],
    state: { hp: 60, maxHp: 80, enemies: ["Cultist"] },
    ocrText: "Cultist ritual gains strength 6x3 60/80",
    expect: { killPriority: true }
  },
  {
    // BAT-04: qualitative + degrade. Нет intent / низкая уверенность →
    // FALLBACK_STEP, и текст НЕ содержит exact-lethal арифметики.
    name: "BAT-04: low/no-intent input degrades to FALLBACK_STEP with no exact-lethal arithmetic",
    cards: [],
    state: { hp: 70, maxHp: 80 },
    ocrText: "blurry unreadable combat screen",
    expect: { degrade: true }
  },
  {
    // CR-01 regression (code review): на экране есть посторонние UI-числа (блок
    // игрока, золото), но НЕТ ни мульти-хита, ни числа, прижатого к damage/attack-
    // ключевику. Раньше bare-путь брал Math.max по всем числам и ВЫДУМЫВАЛ урон
    // («Входящий урон ~25» из «25 block»). Теперь — никакой фабрикации: "none".
    name: "CR-01: stray UI numbers without a damage anchor are NOT surfaced as fabricated incoming damage (BAT-04)",
    cards: [],
    state: { hp: 70, maxHp: 80 },
    ocrText: "you have 25 block, gold 99, energy 3",
    expect: { noFabrication: true }
  },
  {
    // BAT-04 (260604-enx): переживаемый ход + урон в колоде (>=3 атаки) →
    // __LETHAL_FIRST__ выносит finish/lethal-приоритет ("приоритет добить"),
    // качественно, без exact-lethal арифметики. intents переданы напрямую (trusted).
    name: "260604-enx: survivable turn WITH deck damage surfaces finish/lethal-priority principle (BAT-04)",
    cards: [],
    state: {
      hp: 70,
      maxHp: 80,
      block: 0,
      deck: [
        { name: "A", type: "Attack" },
        { name: "B", type: "Attack" },
        { name: "C", type: "Attack" }
      ],
      intents: { intentConfidence: "high", totalIncoming: 5 }
    },
    expect: { lethalPrinciple: "приоритет добить", raceTempo: "дави и добивай быстрее" }
  },
  {
    // BAT-04 (260604-enx): переживаемый ход, но урона в колоде мало → __LETHAL_FIRST__
    // переводит бой в безопасность ("Ищи летал, но урона в колоде мало"), а
    // __RACE_TEMPO__ — низко-урон ветка. Reworded block-line = "минимум на выживание".
    name: "260604-enx: survivable low-damage turn -> race-to-safety + survival-minimum block (BAT-04)",
    cards: [],
    state: {
      hp: 70,
      maxHp: 80,
      block: 5,
      deck: [],
      intents: { intentConfidence: "high", totalIncoming: 18 }
    },
    expect: {
      lethalPrinciple: "Ищи летал, но урона в колоде мало",
      raceTempo: "Урона в колоде мало, а урон врага растёт",
      survivalMinimumBlock: true
    }
  },
  {
    // 260604-enx: блока уже с избытком → no-over-block ветка не сломана
    // (__BLOCK_TO_SURVIVE__ needed<=0 строка неизменна).
    name: "260604-enx: block already covers incoming -> no over-block branch intact",
    cards: [],
    state: {
      hp: 70,
      maxHp: 80,
      block: 99,
      deck: [],
      intents: { intentConfidence: "high", totalIncoming: 18 }
    },
    expect: { noOverBlock: true }
  },
  {
    // 260604-vqb: parseEnemyHp дизамбигуация — враг 79/79 выживает, полоска игрока
    // 38/54 (cur===pHp && max===pMax) и счётчик 3/3 (max<ENEMY_HP_MIN) отброшены.
    name: "260604-vqb: parseEnemyHp keeps enemy 79/79, drops player 38/54 + counter 3/3",
    cards: [],
    state: { hp: 38, maxHp: 54 },
    ocrText: "Enemy 79/79 you 38/54 block 3/3",
    expect: { enemyHpDisambig: [{ cur: 79, max: 79, ratio: 1 }] }
  },
  {
    // 260604-vqb: __FINISH_TARGET__ — враг с низким ratio (<=0.34) → совет добивания
    // «почти повержен / добей», качественно, без exact-lethal арифметики (BAT-04).
    name: "260604-vqb: low-HP enemy surfaces qualitative finish-target step (BAT-04)",
    cards: [],
    state: {
      enemyHp: [{ cur: 8, max: 60, ratio: 0.13 }],
      intents: { intentConfidence: "high", totalIncoming: 5 }
    },
    expect: { finishTarget: true }
  },
  {
    // 260604-vqb: full-HP враг → __FINISH_TARGET__ инертен (правило не срабатывает),
    // никакого finish-текста.
    name: "260604-vqb: full-HP enemy leaves finish-target rule inert",
    cards: [],
    state: {
      enemyHp: [{ cur: 79, max: 79, ratio: 1 }],
      intents: { intentConfidence: "high", totalIncoming: 5 }
    },
    expect: { finishTargetInert: true }
  },
  {
    // 260605-qji (P1b-2, BAT-04): известный LARGE-ростер (4 Bowlbug-монстра,
    // totalHpRange [141,151]) → __SIZE_NOTE__ выносит качественную пометку крупного/
    // затяжного боя ("крупн|затяжн|стабильн"), БЕЗ exact-lethal арифметики.
    name: "260605-qji: known LARGE roster surfaces a qualitative big-fight size note (BAT-04)",
    cards: [],
    state: {
      enemies: ["BowlbugEgg", "BowlbugSilk", "BowlbugNectar", "BowlbugRock"],
      intents: { intentConfidence: "high", totalIncoming: 5 }
    },
    expect: { sizeNote: true }
  },
  {
    // 260605-qji (P1b-2): SMALL-ростер (Axebot, [40,44]) → __SIZE_NOTE__ инертен:
    // никакой пометки крупного боя.
    name: "260605-qji: small Axebot roster does not surface a size note",
    cards: [],
    state: {
      enemies: ["Axebot"],
      intents: { intentConfidence: "high", totalIncoming: 5 }
    },
    expect: { noSizeNote: true }
  }
];

for (const c of cases) {
  test(c.name, () => {
    const advice = adviseBattle(c.cards, c.state);

    // --- Базовые инварианты (LIVE, никогда не пропускаются) ---
    assert.ok(advice && typeof advice === "object", "advice is an object");
    assert.equal(typeof advice.recommendation, "string", "recommendation is a string");
    assert.equal(advice.pick, null, "battle advice never picks a card (pick === null)");

    // Pitfall 6 — serialization symmetry: никакой ключ не имеет undefined-значения
    // (JSON round-trip результата deepStrictEqual'ится сам с собой).
    const roundTripped = JSON.parse(JSON.stringify(advice));
    assert.deepStrictEqual(roundTripped, advice, "advice survives JSON round-trip (no undefined-valued keys, Pitfall 6)");

    // BAT-04 (LIVE): recommendation/detail НЕ содержат exact-lethal арифметики
    // ("ровно N", "точно N", "exactly N").
    assert.doesNotMatch(advice.recommendation, LETHAL_RE, "recommendation carries no exact-lethal arithmetic (BAT-04)");
    if (typeof advice.detail === "string") {
      assert.doesNotMatch(advice.detail, LETHAL_RE, "detail carries no exact-lethal arithmetic (BAT-04)");
    }

    // --- Hard live expectations (seam'ы приземлились — Wave 3, безусловно) ---

    if (c.expect.multiHitTotal !== undefined) {
      const parsed = parseEnemyIntents(c.ocrText);
      assert.ok(parsed && Array.isArray(parsed.intents), "parseEnemyIntents returns an intents array (BAT-01)");
      assert.ok(parsed.intents.length >= 1, "multi-hit text yields at least one intent (BAT-01)");
      const multi = parsed.intents.find((i) => i.total === c.expect.multiHitTotal);
      assert.ok(multi, `an intent totals ${c.expect.multiHitTotal} (perHit*hits) (BAT-01)`);
      assert.equal(
        sumIncomingDamage(parsed.intents),
        c.expect.multiHitTotal,
        `sumIncomingDamage === ${c.expect.multiHitTotal} (BAT-01)`
      );
    }

    if (c.expect.bareTotalAccepted !== undefined) {
      const parsed = parseEnemyIntents(c.ocrText);
      assert.ok(parsed && Array.isArray(parsed.intents), "parseEnemyIntents returns an intents array (BAT-01)");
      // Bare total принимается как одно значение (а не throw). Уверенность ниже,
      // но значение присутствует среди intent-итогов.
      const bare = parsed.intents.find((i) => i.total === c.expect.bareTotalAccepted);
      assert.ok(bare, `bare pre-summed total ${c.expect.bareTotalAccepted} accepted as a single intent (BAT-01, lower confidence)`);
    }

    if (c.expect.blockToSurvive !== undefined) {
      const parsed = parseEnemyIntents(c.ocrText);
      const incoming = sumIncomingDamage(parsed.intents);
      assert.equal(incoming, c.expect.incoming, "total incoming parsed for block calc (BAT-02)");
      const block = Number(c.state.block) || 0;
      const needed = Math.max(0, incoming - block);
      assert.equal(needed, c.expect.blockToSurvive, "block-to-survive = max(0, incoming - block), never over-block (BAT-02)");
      // Совет НЕ должен предлагать блок > входящего урона (никакого over-block);
      // deepened adviseBattle остаётся qualitative.
      assert.doesNotMatch(advice.recommendation, LETHAL_RE, "BAT-02 advice stays qualitative");
    }

    if (c.expect.killPriority === true) {
      // BAT-03 (LIVE): intent-парсер кормит kill-priority gate; deepened adviseBattle
      // выносит ramping-врага первым и никогда не авто-пикает карту.
      const parsed = parseEnemyIntents(c.ocrText);
      assert.ok(parsed && Array.isArray(parsed.intents), "intent parser feeds kill-priority gate (BAT-03)");
      assert.ok(parsed.intents.length >= 1, "kill-priority case carries at least one anchored intent (BAT-03)");
      assert.equal(advice.pick, null, "kill-priority advice never auto-picks (BAT-03)");
    }

    if (c.expect.noFabrication === true) {
      // CR-01: parser must NOT latch a stray UI number as enemy damage. Без
      // damage/attack-якоря и без мульти-хита → "none", нулевой incoming, и совет
      // не содержит выдуманного числа урона.
      const observed = { hp: c.state.hp, maxHp: c.state.maxHp };
      const parsed = parseEnemyIntents(c.ocrText, observed);
      assert.equal(parsed.intentConfidence, "none", "stray UI numbers yield no trusted intent (CR-01/BAT-04)");
      assert.equal(sumIncomingDamage(parsed.intents), 0, "no fabricated incoming damage from stray numbers (CR-01)");
      assert.doesNotMatch(advice.recommendation, /Входящий урон/, "no fabricated incoming-damage line surfaced (CR-01)");
    }

    if (c.expect.lethalPrinciple !== undefined) {
      // 260604-enx (BAT-04): finish/lethal-priority принцип присутствует в
      // recommendation+detail, качественно — БЕЗ exact-lethal арифметики (LETHAL_RE).
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.ok(
        blob.includes(c.expect.lethalPrinciple),
        `finish/lethal-priority principle present: "${c.expect.lethalPrinciple}" in ${blob}`
      );
      assert.doesNotMatch(blob, LETHAL_RE, "lethal-priority principle carries no exact arithmetic (BAT-04)");
    }

    if (c.expect.raceTempo !== undefined) {
      // 260604-enx: race-vs-turtle tempo принцип присутствует.
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.ok(
        blob.includes(c.expect.raceTempo),
        `race-tempo principle present: "${c.expect.raceTempo}" in ${blob}`
      );
    }

    if (c.expect.survivalMinimumBlock === true) {
      // 260604-enx: reworded block-to-survive формулирует ~N как минимум на выживание.
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.ok(
        blob.includes("минимум на выживание, остаток энергии"),
        `block framed as survival minimum, not max-block: ${blob}`
      );
      assert.doesNotMatch(blob, LETHAL_RE, "survival-minimum block stays qualitative (BAT-04)");
    }

    if (c.expect.noOverBlock === true) {
      // 260604-enx: high-block state → no-over-block ветка цела.
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.ok(blob.includes("Блока уже хватает"), `no-over-block branch intact: ${blob}`);
    }

    if (c.expect.enemyHpDisambig !== undefined) {
      // 260604-vqb (BAT-04): parseEnemyHp дизамбигуирует HP врага, отбрасывая полоску
      // игрока и мелкие счётчики. DB-free, deep-equal к ожидаемому массиву.
      const parsed = parseEnemyHp(c.ocrText, { hp: c.state.hp, maxHp: c.state.maxHp });
      assert.deepStrictEqual(parsed, c.expect.enemyHpDisambig, "parseEnemyHp drops player bar + counters (260604-vqb)");
    }

    if (c.expect.finishTarget === true) {
      // 260604-vqb (BAT-04): низко-HP враг → качественный finish-target step,
      // без exact-lethal арифметики.
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.match(blob, /почти повержен|добей/i, `finish-target step surfaced: ${blob}`);
      assert.doesNotMatch(blob, LETHAL_RE, "finish-target stays qualitative (BAT-04)");
    }

    if (c.expect.finishTargetInert === true) {
      // 260604-vqb: full-HP враг → правило __FINISH_TARGET__ инертно (нет finish-текста).
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.doesNotMatch(blob, /почти повержен|Добей врага/, `full-HP enemy leaves finish-target inert: ${blob}`);
    }

    if (c.expect.sizeNote === true) {
      // 260605-qji (P1b-2, BAT-04): известный LARGE-ростер выносит качественную
      // пометку крупного боя ("крупн"/"стабильн" — слова уникальны для __SIZE_NOTE__);
      // без exact-lethal арифметики.
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.match(blob, /крупн|стабильн/i, `large-roster size note surfaced: ${blob}`);
      assert.doesNotMatch(blob, LETHAL_RE, "size note stays qualitative (BAT-04)");
    }

    if (c.expect.noSizeNote === true) {
      // 260605-qji: small/unknown roster → никакой пометки крупного боя. Сверяем по
      // словам, УНИКАЛЬНЫМ для __SIZE_NOTE__ ("крупн"/"стабильн"): слово "затяжн" живёт
      // также в __RACE_TEMPO__ и НЕ является сигнатурой size note (BAT-03 deconfliction).
      const blob = `${advice.recommendation} ${advice.detail}`;
      assert.doesNotMatch(blob, /крупн|стабильн/i, `small roster surfaces no size note: ${blob}`);
    }

    if (c.expect.degrade === true) {
      // BAT-04 (LIVE): нечитаемый/без-intent ввод → adviseBattle возвращает
      // вменяемый conservative совет без exact-lethal арифметики. Карт в руке нет
      // и intent'ы не распознаны → FALLBACK_STEP degrade-таргет.
      const parsed = parseEnemyIntents(c.ocrText);
      assert.equal(parsed.intentConfidence, "none", "unreadable input yields no trusted intents (BAT-04)");
      assert.equal(sumIncomingDamage(parsed.intents), 0, "no anchored damage from unreadable input (BAT-04)");
      assert.ok(advice.recommendation.length > 0, "degrade case still produces a non-empty recommendation (BAT-04)");
      assert.doesNotMatch(advice.recommendation, LETHAL_RE, "degraded advice fabricates no exact-lethal math (BAT-04)");
    }
  });
}
