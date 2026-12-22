// Event advice (RFAC-02 / D-02). Moved from analyzer.js:859-883.
//
// D-06/D-08: event advice is one of the two intended evaluateRules consumers, but
// RFAC-04 (zero behavior change) outranks RFAC-03 elegance. The current advice is
// hard-coded if/else selection of specific Russian recommendation strings keyed on
// event.title + normalized OCR substrings; the output object must stay byte-for-byte
// `{ recommendation, detail: `Событие распознано: ${event.title}.`, event: event.title }`
// (golden-master testCrystalSphereChoice / testColorfulPhilosophers pin it).
//
// To satisfy the rule-engine seam (D-05/D-06 key_link) WITHOUT risking output drift,
// the Crystal Sphere exhaust-support signal is computed through evaluateRules as an
// explainable boolean (score > 0 == "has exhaust support"). The recommendation-string
// branching is kept verbatim so the produced strings are identical. The "≥2 screens"
// requirement for the engine is fully satisfied by battle advice (plan 02-04).

const { normalizeText } = require("../text-utils");
const { evaluateRules } = require("../rules/evaluate-rules");
const { buildRunProfile } = require("../reward-scorer");
const { scoreRelicChoice } = require("../relic-scorer");
const { entryEstimate } = require("./crystal-sphere");
const { getEventStats, optionIdFromKey } = require("../codex-extra");
const { hpCost } = require("./hp-cost");
const { rankEventOptions } = require("./event-options");
const { decimal, each, pair, tr } = require("../i18n");

function hasDeckCard(state, cardName) {
  return (state.deck || []).some((name) => normalizeText(name) === normalizeText(cardName));
}

// HP-порог: ниже него «низкий HP» — забег НЕ может позволить HP-затратный выбор.
const LOW_HP = 0.5;
// HP-порог здоровья: на/выше него забег уверенно тянет рискованный/платный вариант.
const HEALTHY_HP = 0.8;
// Золото: ниже — «мало золота», платный выбор не по карману; на/выше — забег тянет.
const LOW_GOLD = 40;
const AMPLE_GOLD = 100;
// Дека ниже этого размера — «тонкая/ранняя», ей нужны новые карты, дилюция не страшна.
const LEAN_DECK = 12;

// FALLBACK_STEP — единый русский принцип, когда ни одно правило не сработало
// (mirror advice/map.js FALLBACK_STEP / `if (!steps.length)`). EVT-01: «может ли
// забег потянуть цену?» — общий ответ при нейтральном профиле.
const FALLBACK_STEP =
  "event.eventWeighThePriceAgainst";

// EVENT_AFFORD_RULES — УПОРЯДОЧЕННЫЙ массив (source order ЕСТЬ поведение: задаёт
// steps[0] = recommendation и порядок detail-join), зеркалит MAP_RULES структуру
// `{label, when(ctx)->bool, score:1, value:"<русский принцип>"}`. Per RESEARCH
// Open Q1 RESOLVED + A4: скорим из run-профиля ОДНОГО (HP/gold/deck/relics), НЕ
// гейтим на наличие event-метаданных — поэтому все 67 metadata-less событий
// получают совет. Порядок safety-first: дорогой по HP/золоту риск при слабом
// забеге отговаривается ПЕРЕД тем, как разрешить жадность здоровому забегу.
const EVENT_AFFORD_RULES = [
  // --- safety-first: забег не тянет цену ---
  {
    label: "low-hp avoid hp-cost",
    when: (ctx) => ctx.hpRatio !== null && ctx.hpRatio < LOW_HP,
    score: 1,
    get value() { return tr("event.lowHpAvoidOptionsThat"); }
  },
  {
    label: "low-gold avoid paid",
    when: (ctx) => Number.isFinite(ctx.gold) && ctx.gold < LOW_GOLD,
    score: 1,
    get value() { return tr("event.lowOnGoldPaidOptions"); }
  },
  // --- greed: здоровый забег может позволить ---
  {
    label: "ample-gold afford paid",
    when: (ctx) => Number.isFinite(ctx.gold) && ctx.gold >= AMPLE_GOLD,
    score: 1,
    get value() { return tr("event.plentyOfGoldAPaid"); }
  },
  {
    label: "healthy-hp permit risk",
    when: (ctx) =>
      ctx.hpRatio !== null &&
      ctx.hpRatio >= HEALTHY_HP &&
      !(Number.isFinite(ctx.gold) && ctx.gold < LOW_GOLD),
    score: 1,
    get value() { return tr("event.hpIsFineTheRun"); }
  },
  // --- deck shape ---
  {
    label: "lean-deck wants cards",
    when: (ctx) => (Number(ctx.profile.deckSize) || 0) < LEAN_DECK,
    score: 1,
    get value() { return tr("event.theDeckIsStillThin"); }
  },
  {
    label: "consistent-deck avoid dilution",
    when: (ctx) =>
      Array.isArray(ctx.profile.dominantArchetypes) &&
      ctx.profile.dominantArchetypes.length > 0,
    score: 1,
    get value() { return tr("event.theDeckIsAlreadyConsistent"); }
  },
  // --- general fallback principle (always fires) ---
  {
    label: "general affordability principle",
    when: () => true,
    score: 1,
    get value() { return tr("event.weighPriceAgainstRewardTake"); }
  }
];

// adviseEventAffordability — профиль-driven «может ли забег потянуть цену?» совет
// для GENERATED/metadata-less событий. Зеркалит adviseMap: buildRunProfile → ctx →
// evaluateRules(EVENT_AFFORD_RULES) → breakdown → steps → steps[0]. Никогда не null
// (general-правило всегда срабатывает; FALLBACK_STEP — страховка пустого breakdown).
function adviseEventAffordability(state = {}, event = {}, ocrText = "") {
  const profile = buildRunProfile(state);
  const ctx = {
    state,
    profile,
    hpRatio: profile.hpRatio,
    gold: Number(state.gold),
    event,
    ocrText
  };
  const { breakdown } = evaluateRules(EVENT_AFFORD_RULES, ctx);
  const steps = breakdown.map((fired) => fired.value);
  if (!steps.length) steps.push(tr(FALLBACK_STEP));
  return steps[0];
}

// Explainable seam (D-06): the Crystal Sphere recommendation hinges on whether the
// deck has reliable curse/exhaust cleanup. Expressed as rules so the signal is
// inspectable; the resulting boolean is byte-identical to the original OR-chain.
const CRYSTAL_SPHERE_EXHAUST_RULES = [
  { label: "True Grit in deck", when: (ctx) => hasDeckCard(ctx.state, "True Grit"), score: 1 },
  { label: "Dark Embrace in deck", when: (ctx) => hasDeckCard(ctx.state, "Dark Embrace"), score: 1 },
  { label: "BEGONE! in deck", when: (ctx) => hasDeckCard(ctx.state, "BEGONE!"), score: 1 }
];

function adviseEvent(event, state, ocrText) {
  const normalized = normalizeText(ocrText);
  // GENERATED-EVENT path: replace the old `event.strategy` (===null for all 67
  // generated events) with profile-driven affordability advice. Curated branches
  // below OVERRIDE this for their special-cases (byte-identical strings preserved).
  let recommendation = adviseEventAffordability(state, event, ocrText);

  if (event.title === "Crystal Sphere") {
    const hasExhaust = evaluateRules(CRYSTAL_SPHERE_EXHAUST_RULES, { state }).score > 0;
    if (normalized.includes("payment plan") && normalized.includes("uncover future")) {
      recommendation = hasExhaust
        ? tr("event.pickPaymentPlanThenMostly")
        : tr("event.pickUncoverFutureIfYou");
    } else if (normalized.includes("big divination") || normalized.includes("small divination")) {
      recommendation = tr("event.useBigDivinationOnDense");
    }
  }

  if (event.title === "Colorful Philosophers") {
    recommendation = tr("event.asRegentUsuallyTakeRed");
  }

  return {
    recommendation,
    detail: tr("event.eventRecognized", { title: event.title }),
    event: event.title
  };
}

// --- Событие по снимку мода (screenType: event) ---
// Запись события ищется по точному id игры (findEventById), варианты берутся из мода.
// Курированная логика adviseEvent читает варианты из текста экрана; вместо OCR ей
// передаётся текст из ключей ДОСТУПНЫХ вариантов ("…options.PAYMENT_PLAN" →
// "payment plan"), поэтому заблокированный вариант совет не выберет.

// "CRYSTAL_SPHERE.pages.INITIAL.options.PAYMENT_PLAN" → "payment plan".
function optionKeyText(key) {
  const last = String(key || "").split(".").pop() || "";
  return last.replace(/_/g, " ").toLowerCase().trim();
}

function optionLabel(option) {
  // Вариант — как в игре, на её языке; реликвия в английском HUD — по-английски.
  const title = option.title || optionKeyText(option.key) || tr("event.option", { index: Number(option.index) + 1 });
  return option.relic?.name ? pair(title, option.relic.name) : title;
}

// --- Статистика вариантов события (Codex, data/codex-extra-metrics.json) ---
// Сопоставление по точному id события и последнему сегменту ключа варианта из мода
// ("THIS_OR_THAT.pages.INITIAL.options.ORNATE" → "ORNATE"). Доля пересчитывается среди
// ДОСТУПНЫХ сейчас вариантов; заблокированные и смертельные (wouldKill) не советуются.
// Совет — вариант, который сильные игроки (A10) выбирают чаще всего, если его винрейт не
// хуже лучшего более чем на WORSE_WINRATE_PP п.п.; иначе — вариант с лучшим винрейтом среди
// выбираемых хотя бы в MIN_SHARE_FOR_ALT случаев. Кураторский текст остаётся причиной.
const WORSE_WINRATE_PP = 5;
const MIN_SHARE_FOR_ALT = 0.2;
const MIN_OPTION_CHOSEN = 100;

function fmtPct(value) {
  return `${Math.round(value)}%`;
}

function fmtSigned(value) {
  const v = Math.round(value * 10) / 10;
  return `${v >= 0 ? "+" : ""}${decimal(v)}`;
}

// Потеря HP варианта по его тексту (язык игры: «Потерять 12 ОЗ», «Lose 12 HP»). Потеря
// макс. HP — не HP (её Древний не вернёт) и сюда не входит.
const HP_LOSS_RE = /(?:потер\S*|теряе\S*|lose|pierdes)\s+(\d+)\s*(макс\.?\s*|max\.?\s*)?(?:ОЗ|HP|PV|здоровья)/i;

function optionHpLoss(option) {
  const m = String(option?.description || "").match(HP_LOSS_RE);
  if (!m || m[2]) return 0;
  return Number(m[1]) || 0;
}

// Вариант «слишком дорог по HP»: после него HP ниже нужного на ближайший вынужденный бой
// (единая цена HP, hp-cost.js). В конце акта с запасом HP дешёвый — такой размен допустим.
function hpTooCostly(option, cost) {
  const loss = optionHpLoss(option);
  return Boolean(cost && loss > 0 && loss > Math.max(0, cost.spare));
}

function eventStatsChoice(offer, choices, cost = null) {
  const stats = getEventStats(offer.id);
  if (!stats) return null;
  const matched = [];
  for (const option of choices) {
    const row = stats.options[optionIdFromKey(option.key)];
    if (row && (row.chosen || 0) >= MIN_OPTION_CHOSEN) matched.push({ option, row });
  }
  if (!matched.length) return { stats, matched, best: null };
  const total = matched.reduce((sum, m) => sum + (m.row.chosen || 0), 0);
  for (const m of matched) m.localShare = total ? m.row.chosen / total : 0;
  const alive = matched.filter((m) => m.option.wouldKill !== true);
  // Размен HP на награду — только если HP после него хватит на ближайший вынужденный бой.
  const affordable = alive.filter((m) => !hpTooCostly(m.option, cost));
  const safe = affordable.length ? affordable : alive;
  if (!safe.length) return { stats, matched, best: null };
  const byShare = safe.slice().sort((a, b) => b.localShare - a.localShare);
  const bestWin = Math.max(...safe.map((m) => m.row.winRate ?? -Infinity));
  let best = byShare[0];
  if (Number.isFinite(bestWin) && Number.isFinite(best.row.winRate) && bestWin - best.row.winRate > WORSE_WINRATE_PP) {
    const alt = safe
      .filter((m) => m.localShare >= MIN_SHARE_FOR_ALT && Number.isFinite(m.row.winRate))
      .sort((a, b) => b.row.winRate - a.row.winRate)[0];
    if (alt) best = alt;
  }
  return { stats, matched, best };
}

function statsReason(m, bracket) {
  const who = bracket === "a10" ? tr("event.strongPlayersPick") : tr("event.playersPick");
  const lift = Number.isFinite(m.row.lift) ? tr("event.pp", { fmtSigned: fmtSigned(m.row.lift) }) : "";
  const win = Number.isFinite(m.row.winRate) ? tr("event.winRate", { fmtPct: fmtPct(m.row.winRate), lift }) : "";
  return tr("event.ofTheTime", { who, optionLabel: optionLabel(m.option), fmtPct: fmtPct(m.localShare * 100), win });
}

// Совет по оценённым вариантам: сначала разница в победах, затем доля выбора и цена HP.
function scoredEventAdvice({ scored, offer, options, choices, event, state, cost, lockedNote }) {
  const { best, ranked, lead } = scored;
  const chosen = best ? choices.find((option) => option.index === best.index) : null;
  const statsChoice = eventStatsChoice(offer, choices, cost);
  const row = chosen ? statsChoice?.matched.find((m) => m.option === chosen) : null;
  const killers = choices.filter((option) => option.wouldKill === true);
  const trades = choices.filter((option) => optionHpLoss(option) > 0);
  const hpNote = !cost || !trades.length ? ""
    : ranked.some((entry) => entry.hpDear) ? tr("event.optionsThatCostHpAre", { reason: cost.reason })
      : cost.cheap ? ` ${cost.reason}.` : "";
  const parts = [lead];
  if (best) parts.push(...best.reasons.slice(1).filter((text) => !best.hpDear || text !== best.reasons[1]));
  else parts.push(adviseEventAffordability(state, event, ""));
  if (row) parts.push(`${statsReason(row, statsChoice.stats.bracket)}.`);
  const name = chosen ? (chosen.relic?.name || optionLabel(chosen)) : null;
  const result = {
    recommendation: !chosen ? tr("eventOptions.weigh") : tr(chosen.relic?.id ? "eventOptions.take" : "eventOptions.choose", { name }),
    detail: `${parts.join(" ")}${hpNote}${killers.length ? tr("event.lethalRightNow", { killers: killers.map(optionLabel).join(", ") }) : ""}${lockedNote}`,
    event: event.title,
    pick: null,
    ranked,
    bestOption: chosen ? chosen.index : null,
    optionScores: { page: scored.page, known: scored.known, choices: choices.length },
    options: options.map((option) => ({ ...option, label: optionLabel(option) }))
  };
  if (statsChoice?.matched.length) {
    const { stats, matched } = statsChoice;
    result.eventStats = {
      bracket: stats.bracket,
      matched: matched.length,
      choices: choices.length,
      options: matched.map((m) => ({ key: optionIdFromKey(m.option.key), share: Math.round(m.localShare * 1000) / 10, winRate: m.row.winRate, lift: m.row.lift }))
    };
  }
  return result;
}

function adviseModEventBase(offer = {}, state = {}, eventRecord = null) {
  const options = Array.isArray(offer.options) ? offer.options : [];
  const event = eventRecord || {
    id: offer.id || null,
    title: offer.name || offer.localizedName || tr("event.event"),
    source: "mod"
  };
  const open = options.filter((option) => !option.locked);
  const locked = options.filter((option) => option.locked);
  const choices = open.filter((option) => !option.proceed);
  const lockedNote = locked.length ? tr("event.locked", { locked: locked.map(optionLabel).join(", ") }) : "";

  if (offer.finished || (options.length && !choices.length)) {
    return {
      recommendation: tr("event.eventFinishedProceed"),
      detail: tr("event.event2", { title: event.title }),
      event: event.title,
      pick: null,
      options: options.map((option) => ({ ...option, label: optionLabel(option) }))
    };
  }

  // Оценка по забегам (event-options.js) — для Древних и обычных событий.
  const cost = hpCost(state, null);
  const scored = choices.length >= 2
    ? rankEventOptions(offer, state, { cost, label: optionLabel, hpLoss: optionHpLoss })
    : null;
  if (scored) return scoredEventAdvice({ scored, offer, options, choices, event, state, cost, lockedNote });

  // Варианты-реликвии незнакомого события: оценщик реликвий; «нейтральные 5,0» — не оценка.
  const relicChoices = choices.filter((option) => option.relic && option.relic.id);
  if (relicChoices.length >= 2) {
    const advice = scoreRelicChoice(relicChoices.map((option) => option.relic), state);
    const ranked = advice.ranked.map((r) => (r.community || r.signal || r.relic.key ? r : { ...r, score: null, tier: "?", reasons: [tr("eventOptions.noData")] }))
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    const best = ranked[0].score === null ? null : ranked[0];
    return {
      recommendation: best ? tr("eventOptions.take", { name: best.name }) : tr("eventOptions.weigh"),
      detail: `${best ? advice.detail : tr("eventOptions.noneAtAll")}${lockedNote}`,
      event: event.title,
      pick: null,
      ranked,
      options: options.map((option) => ({ ...option, label: optionLabel(option) })),
      bestOption: relicChoices.find((option) => option.relic.name === best?.name)?.index ?? null
    };
  }

  const text = [event.title, ...open.map((option) => optionKeyText(option.key))].join("\n");
  const base = adviseEvent(event, state, text);
  let recommendation = base.recommendation;
  if (choices.length === 1 && options.length > 1) {
    recommendation = tr("event.onlyOneOptionAvailable", { optionLabel: optionLabel(choices[0]) });
  }

  // Статистика Codex поверх кураторского совета: число — в причине, текст куратора — следом.
  const statsChoice = choices.length >= 2 ? eventStatsChoice(offer, choices, cost) : null;
  const hpTrades = choices.filter((option) => optionHpLoss(option) > 0);
  // Короткая причина про цену HP — только если среди вариантов есть размен HP.
  const hpNote = cost && hpTrades.length
    ? (hpTrades.some((option) => hpTooCostly(option, cost)) ? tr("event.optionsThatCostHpAre", { reason: cost.reason }) : cost.cheap ? ` ${cost.reason}.` : "")
    : "";
  if (statsChoice?.best) {
    const { best, matched, stats } = statsChoice;
    const killers = choices.filter((option) => option.wouldKill === true);
    const killNote = killers.length ? tr("event.lethalRightNow", { killers: killers.map(optionLabel).join(", ") }) : "";
    const curated = base.recommendation;
    const ranked = [
      best,
      ...matched.filter((m) => m !== best).sort((a, b) => b.localShare - a.localShare)
    ].map((m) => ({
      kind: "event_option",
      index: m.option.index,
      name: optionLabel(m.option),
      tier: m === best ? "A" : m.option.wouldKill ? "D" : "B",
      score: null,
      reasons: [m.option.wouldKill
        ? tr("event.killsYouAtCurrentHp")
        : hpTooCostly(m.option, cost) && m !== best
          ? tr("event.hpExpensiveRightNow", { optionHpLoss: optionHpLoss(m.option) })
          : tr("event.pickedOfTheTime", { fmtPct: fmtPct(m.localShare * 100), extra: Number.isFinite(m.row.winRate) ? tr("event.winRate2", { fmtPct: fmtPct(m.row.winRate) }) : "" })]
    }));
    for (const option of choices) {
      if (!matched.some((m) => m.option === option)) {
        ranked.push({ kind: "event_option", index: option.index, name: optionLabel(option), tier: "?", score: null, reasons: [tr("event.noStats")] });
      }
    }
    for (const option of locked) {
      ranked.push({ kind: "event_option", index: option.index, name: optionLabel(option), tier: "?", score: null, locked: true, reasons: [tr("event.locked2")] });
    }
    return {
      recommendation: tr("event.pick", { optionLabel: optionLabel(best.option) }),
      detail: `${statsReason(best, stats.bracket)}.${hpNote} ${curated}${killNote}${lockedNote}`,
      event: event.title,
      pick: null,
      ranked,
      bestOption: best.option.index,
      eventStats: {
        bracket: stats.bracket,
        matched: matched.length,
        choices: choices.length,
        options: matched.map((m) => ({ key: optionIdFromKey(m.option.key), share: Math.round(m.localShare * 1000) / 10, winRate: m.row.winRate, lift: m.row.lift }))
      },
      options: options.map((option) => ({ ...option, label: optionLabel(option) }))
    };
  }

  return {
    recommendation,
    detail: `${base.detail}${hpNote}${lockedNote}`,
    event: event.title,
    pick: null,
    options: options.map((option) => ({ ...option, label: optionLabel(option) }))
  };
}

// Crystal Sphere на входе: оценка по правилам мини-игры (advice/crystal-sphere.js:
// средняя ценность 3 и 6 предсказаний при игре советником минус цена — золото или Debt).
// Статистика Codex и кураторский текст остаются в детали и ranked; решение — по правилам.
function withCrystalSphereEstimate(result, offer, state) {
  if (offer.id !== "EVENT.CRYSTAL_SPHERE" || !result || offer.finished || !(Array.isArray(offer.options) ? offer.options : []).some((o) => !o.locked && !o.proceed)) return result;
  const options = Array.isArray(offer.options) ? offer.options : [];
  const uncover = options.find((o) => /UNCOVER_FUTURE/.test(o.key || ""));
  const plan = options.find((o) => /PAYMENT_PLAN/.test(o.key || ""));
  if (!uncover || !plan) return result;
  const estimate = entryEstimate(options, Number.isFinite(Number(state.gold)) ? Number(state.gold) : null);
  if (!estimate) return result;
  const bestOption = estimate.best === "uncover" ? uncover : plan;
  if (bestOption.locked) return result;
  return {
    ...result,
    recommendation: tr("event.pick", { optionLabel: optionLabel(bestOption) }),
    detail: each((text, detail, lead) => `${text} ${detail.startsWith(lead) ? detail.slice(lead.length).trimStart() : detail}`.trim(),
      estimate.text, result.detail || "", tr("event.eventRecognized", { title: result.event })),
    ...(result.ranked ? {
      // Решают правила мини-игры: строки без оценки по забегам, выбранный вариант первым.
      ranked: result.ranked
        .map((r) => (r.locked ? r : { ...r, score: null, tier: r.index === bestOption.index ? "A" : "B" }))
        .sort((a, b) => (b.index === bestOption.index) - (a.index === bestOption.index))
    } : {}),
    bestOption: bestOption.index,
    crystalSphereEstimate: estimate
  };
}

function adviseModEvent(offer = {}, state = {}, eventRecord = null) {
  return withCrystalSphereEstimate(adviseModEventBase(offer, state, eventRecord), offer, state);
}

module.exports = { adviseEvent, adviseModEvent, optionHpLoss, optionKeyText, EVENT_AFFORD_RULES, FALLBACK_STEP };
