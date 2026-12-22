// Battle advice (RFAC-02 / D-02), re-expressed through evaluateRules (D-06 — the
// second rule-engine consumer alongside event advice, satisfying RFAC-03's "≥2 screens").
//
// Source: analyzer.js adviseBattle — an ordered list of `names.has(<card>)` guards, each
// pushing one Russian step string, with a default fallback step when none fire. The output
// object MUST stay byte-for-byte:
//   { recommendation: steps[0],
//     detail: steps.slice(1).join(" ") || "Боевой совет пока консервативный...",
//     pick: null }
//
// D-08 / RFAC-04 > RFAC-03 elegance: zero output drift wins over engine purity. The five
// guards map cleanly onto an ordered rules array (each rule carries its exact step string as
// `value` and fires when its card name is present). evaluateRules accumulates fired rules into
// `breakdown` IN ORDER, so deriving `steps` from the fired-rule values reproduces the original
// push-order exactly. The fallback step is appended only when no rule fired (mirroring the
// original `if (!steps.length)` branch), preserving steps[0] and the join order byte-for-byte.

const { evaluateRules } = require("../rules/evaluate-rules");
const { buildRunProfile } = require("../reward-scorer");
const { monsterDangerSignal } = require("../monster-db");
const { assessEnemyHp, assessEncounterSize } = require("../battle-data");
const { tr } = require("../i18n");

const FALLBACK_STEP =
  "battle.combatRecognizedWithLowConfidence";

// FINISH_RATIO — порог «почти повержен»: враг с ratio (cur/max) <= этого значения
// считается приоритетной целью на добивание (260604-vqb).
const FINISH_RATIO = 0.34;

// hasTrustedIntents — двухфакторный gate (BAT-04): доверяем намерениям только когда
// парсер вернул не-"none" уверенность И положительный суммарный входящий урон.
// Analyzer накладывает первый фактор (conf>=45) до вызова adviseBattle; здесь —
// проверка приземлившегося anchored value. Намерения отсутствуют → false → ни одно
// intent-правило не сработает → battle.json остаётся byte-identical.
function hasTrustedIntents(intents) {
  return Boolean(
    intents &&
      intents.intentConfidence &&
      intents.intentConfidence !== "none" &&
      Number(intents.totalIncoming) > 0
  );
}

// pickPriorityEnemyName — ищет среди известных имён врагов первого ramping/опасного
// (monsterDangerSignal.priority). Возвращает имя только если враг известен И priority,
// иначе null (BAT-03 generic-fallback). Имена врагов остаются английскими.
function pickPriorityEnemyName(ctx) {
  const names = []
    .concat(Array.isArray(ctx.state && ctx.state.enemies) ? ctx.state.enemies : [])
    .concat(Array.isArray(ctx.state && ctx.state.monsters) ? ctx.state.monsters : [])
    .map((value) => String(value || ""))
    .filter(Boolean);
  for (const name of names) {
    const signal = monsterDangerSignal(name);
    if (signal && signal.known && signal.priority) return signal.reason || name;
  }
  return null;
}

// Ordered to mirror the original `names.has(...)` guard sequence exactly (source order is
// behavior — it determines steps[0] and the detail join order). Each rule's `value` is the
// verbatim step string; `score: 1` makes the fired-rule count inspectable via the breakdown.
const BATTLE_RULES = [
  {
    label: "Falling Star in hand",
    when: (ctx) => ctx.names.has("Falling Star"),
    score: 1,
    get value() { return tr("battle.playFallingStarEarlyOn"); }
  },
  {
    label: "Void Form in hand",
    when: (ctx) => ctx.names.has("Void Form"),
    score: 1,
    get value() { return tr("battle.playVoidFormOnlyIf"); }
  },
  {
    label: "Venerate in hand",
    when: (ctx) => ctx.names.has("Venerate"),
    score: 1,
    get value() { return tr("battle.useVenerateIfYouStill"); }
  },
  {
    label: "Manifest Authority in hand",
    when: (ctx) => ctx.names.has("Manifest Authority"),
    score: 1,
    get value() { return tr("battle.manifestAuthorityIsGoodWhen"); }
  },
  {
    label: "Stardust in hand",
    when: (ctx) => ctx.names.has("Stardust"),
    score: 1,
    get value() { return tr("battle.spendStardustWhenStarsGive"); }
  },
  // --- Intent-conditioned rules (05-02) — APPENDED after the card-hint rules so source
  // order (and thus steps[0]/detail join order) is preserved. Each is `when`-gated on a
  // TRUSTED intent reading (hasTrustedIntents), so on the no-intent battle.json fixture
  // ctx.intents is "none"/absent → none of these fire → output byte-identical. The
  // `value` here is a STATIC placeholder marker; the runtime number-bearing phrasing is
  // composed in adviseBattle AFTER the gate fires (dynamic-value note — never embed the
  // OCR-derived numbers in the rule value).
  // __FINISH_TARGET__ (260604-vqb) — FIRST среди intent-правил: добивание почти
  // мёртвого врага. enemyHp — ЕГО СОБСТВЕННЫЙ сигнал (НЕ hasTrustedIntents): правило
  // срабатывает только когда есть распознанный HP врага И хотя бы один враг с
  // ratio <= FINISH_RATIO. Оба условия в `when` держат кадр с полным HP инертным
  // (никакого step не эмитится). Качественно (BAT-04), без exact-lethal арифметики.
  {
    label: "finish almost-dead enemy",
    // P1b-2: читаем ТОЛЬКО правдоподобные чтения HP (ctx.enemyHpAssessment.plausible),
    // а не сырой ctx.state.enemyHp. Неправдоподобный OCR (например, 999/999) отброшен и
    // НЕ порождает ложный finish-совет. Существующие фикстуры не несут enemyHp ->
    // plausible === [] -> правило инертно, byte-identical (strict no-op).
    when: (ctx) =>
      Array.isArray(ctx.enemyHpAssessment && ctx.enemyHpAssessment.plausible) &&
      ctx.enemyHpAssessment.plausible.length > 0 &&
      ctx.enemyHpAssessment.plausible.some((e) => e && Number(e.ratio) <= FINISH_RATIO),
    score: 1,
    value: "__FINISH_TARGET__"
  },
  // __LETHAL_FIRST__ (260604-enx) — FIRST intent rule: a grounded decision-ordering
  // principle (finish/lethal-priority when survivable + have damage; defend first when
  // the turn could kill; race-to-safety when survivable but low on damage). Qualitative
  // only — no exact-lethal arithmetic (BAT-04).
  {
    label: "lethal/finish priority",
    when: (ctx) => hasTrustedIntents(ctx.intents),
    score: 1,
    value: "__LETHAL_FIRST__"
  },
  {
    label: "kill-priority ramping enemy",
    when: (ctx) => hasTrustedIntents(ctx.intents),
    score: 1,
    value: "__KILL_PRIORITY__"
  },
  {
    label: "incoming-damage estimated",
    when: (ctx) => hasTrustedIntents(ctx.intents),
    score: 1,
    value: "__INCOMING__"
  },
  // __RACE_TEMPO__ (260604-enx) — race-vs-turtle tempo: have damage → press and finish
  // faster, don't sink into pure defense; low damage → a drawn-out fight is dangerous,
  // seek removal/debuffs instead of endless block. Grounded in profile.attackCount.
  {
    label: "race-vs-turtle tempo",
    when: (ctx) => hasTrustedIntents(ctx.intents),
    score: 1,
    value: "__RACE_TEMPO__"
  },
  {
    label: "block-to-survive",
    when: (ctx) => hasTrustedIntents(ctx.intents),
    score: 1,
    value: "__BLOCK_TO_SURVIVE__"
  },
  // __SIZE_NOTE__ (P1b-2) — APPENDED LAST: качественная пометка крупного/затяжного
  // боя для ИЗВЕСТНОГО LARGE-ростера. Появление в конце сохраняет recommendation/
  // steps[0] и порядок detail для всех существующих фикстур byte-identical, пока не
  // срабатывает. Gate: assessEncounterSize(null).large === false (enemies:null
  // фикстуры инертны) и assessEncounterSize(['Axebot']).large === false ([40,44]).
  {
    label: "large-encounter size note",
    when: (ctx) => Boolean(ctx.encounterSize && ctx.encounterSize.large === true),
    score: 1,
    value: "__SIZE_NOTE__"
  }
];

// composeIntentStep — превращает статический маркер intent-правила в качественный
// русский совет, подставляя runtime-числа из ctx ПОСЛЕ срабатывания gate. BAT-04:
// только качественные формулировки, НИКОГДА exact-lethal арифметики ("ровно/точно N").
function composeIntentStep(marker, ctx) {
  const intents = ctx.intents || {};
  const profile = ctx.profile || {};
  const state = ctx.state || {};
  const incoming = Number(intents.totalIncoming) || 0;

  if (marker === "__FINISH_TARGET__") {
    // when-gate уже гарантировал наличие врага с низким ratio. Качественно (BAT-04):
    // никогда не называем точное число урона ("ровно/точно N") — только приоритет.
    return tr("battle.finishTheEnemyItsAlmost");
  }

  if (marker === "__LETHAL_FIRST__") {
    // BAT-04: качественный decision-ordering принцип, без exact-lethal арифметики.
    // survivable — переживаем ли ход (входящий < HP + текущий блок); hasDamage — есть
    // ли реальный урон в колоде (>=3 атаки ИЛИ хоть один scaling). NaN-safe.
    const hp = Number(state.hp) || 0;
    const block = Number(state.block) || 0;
    const survivable = incoming < hp + block;
    // attackCount из run-профиля (имена резолвятся через card-db). Если вызывающий
    // передал карты с inline type (тесты/прямые consumer'ы), учитываем и их —
    // профиль их не распознаёт по имени, но качественный сигнал "урон в колоде" честен.
    const profileAttacks = Number(profile.attackCount) || 0;
    const inlineAttacks = (Array.isArray(state.deck) ? state.deck : []).filter(
      (card) => card && typeof card === "object" && card.type === "Attack"
    ).length;
    const attackCount = Math.max(profileAttacks, inlineAttacks);
    const hasDamage = attackCount >= 3 || (Number(profile.scalingCount) || 0) > 0;
    if (!survivable) {
      return tr("battle.incomingDamageCanKillYou");
    }
    if (hasDamage) {
      return tr("battle.youHaveHpToSpare");
    }
    return tr("battle.lookForLethalButThe");
  }

  if (marker === "__KILL_PRIORITY__") {
    const target = pickPriorityEnemyName(ctx);
    return target
      ? tr("battle.killFirstItsDangerousAnd", { target })
      : tr("battle.killTheMostDangerousEnemy");
  }

  if (marker === "__INCOMING__") {
    return tr("battle.incomingDamageThisTurnPlan", { incoming });
  }

  if (marker === "__RACE_TEMPO__") {
    // Тот же honest attack-сигнал, что и в __LETHAL_FIRST__ (профиль + inline type).
    const profileAttacks = Number(profile.attackCount) || 0;
    const inlineAttacks = (Array.isArray(state.deck) ? state.deck : []).filter(
      (card) => card && typeof card === "object" && card.type === "Attack"
    ).length;
    const attackCount = Math.max(profileAttacks, inlineAttacks);
    if (attackCount >= 3) {
      return tr("battle.enemyDamageGrowsEveryTurn");
    }
    return tr("battle.theDeckIsLowOn");
  }

  if (marker === "__BLOCK_TO_SURVIVE__") {
    // BAT-02: just-enough блок = max(0, incoming - currentBlock); НИКОГДА не over-block
    // (incoming + buffer). currentBlock может отсутствовать (A3) → 0 и общая формулировка.
    const currentBlock = Number(ctx.state && ctx.state.block) || 0;
    const needed = Math.max(0, incoming - currentBlock);
    if (needed <= 0) {
      return tr("battle.youAlreadyHaveEnoughBlock");
    }
    return tr("battle.blockIsEnoughToSurvive", { needed });
  }

  if (marker === "__SIZE_NOTE__") {
    // BAT-04: качественно, БЕЗ точных чисел и без exact-lethal арифметики. Крупный/
    // затяжной бой -> играй на стабильность: набирай блок, ставь дебаффы, не разменивай
    // HP бездумно.
    return tr("battle.thisIsABigLong");
  }

  return marker;
}

function adviseBattle(cards, state = {}) {
  const names = new Set(cards.map((card) => card.name));
  // ctx carries the parsed intents (analyzer passes them in via state.intents) and the
  // reused run profile (buildRunProfile — no re-derive). evaluateRules fires matching
  // rules in source order and records them in `breakdown` (explainable seam — core value).
  const ctx = {
    names,
    state,
    intents: state.intents,
    profile: buildRunProfile(state),
    // P1b-2: заземлённые оценки, вычисленные ОДИН раз за вызов. enemyHpAssessment
    // даёт finish-правилу только правдоподобные чтения HP; encounterSize питает
    // качественную пометку крупного боя. Обе no-op, когда ростер/HP неизвестны.
    enemyHpAssessment: assessEnemyHp(state.enemyHp, state.enemies),
    encounterSize: assessEncounterSize(state.enemies)
  };
  const { breakdown } = evaluateRules(BATTLE_RULES, ctx);
  // Compose: static intent-markers become number-bearing qualitative steps AFTER the gate
  // fired; card-hint rule values pass through verbatim (push order preserved byte-for-byte).
  const steps = breakdown.map((fired) =>
    typeof fired.value === "string" && fired.value.startsWith("__")
      ? composeIntentStep(fired.value, ctx)
      : fired.value
  );

  if (!steps.length) {
    steps.push(tr(FALLBACK_STEP));
  }

  return {
    recommendation: steps[0],
    detail: steps.slice(1).join(" ") || tr("battle.combatAdviceStaysConservativeUntil"),
    pick: null
  };
}

module.exports = { adviseBattle };
