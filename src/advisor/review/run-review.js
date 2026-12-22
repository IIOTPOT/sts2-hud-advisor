"use strict";

// Офлайн-«тренер»: разбор решений по наградам в истории забегов игрока.
//
// Чистый модуль: на вход — разобранный .run, снимок Spire Codex и (для тестов)
// подменяемый оценщик; на выход — структура разбора и тексты отчёта. Ничего не
// пишет на диск и не ходит в сеть (это делает scripts/review-runs.js).
//
// Статистика сообщества — ориентир, а не истина. Доля взятия и прирост
// винрейта показывают корреляцию, не причину; срез A10 — сильные игроки на
// свежих патчах. Поэтому тексты говорят «сообщество берёт X в 45%», но никогда
// не утверждают, что забег проигран из-за конкретного выбора.

const { asArray, nameFor, reconstructDeckTimeline, replayDecision } = require("./run-replay");
const { scoreRewardCards, buildRunProfile } = require("../reward-scorer");
const { renderCoachingMarkdown, renderRunHabitsMarkdown } = require("./run-coaching");
const { decimal, tr } = require("../i18n");

const SKIP = "SKIP";
const LOW_N = 10;                 // срезы с n < LOW_N помечаем «мало данных».
const A10_MIN_OFFERED = 300;      // минимум показов карты в срезе A10 персонажа.
const ALL_MIN_OFFERED = 100;      // минимум показов в срезе «все игроки» персонажа.
const COSTLY_MIN_SHARE = 0.6;     // ≥60% сообщества выбрали бы альтернативу — «заметное» расхождение.
const COMMUNITY_SKIP_MAJORITY = 0.5; // набор «скорее пропускают», если пропуск ≥50%.
// Доля взятия у Codex не зависит от этажа, а в начале забега карты берут чаще
// среднего. Поэтому в акте 1 пропуск не считаем «выбором сообщества».
const COMMUNITY_SKIP_MIN_ACT = 2;
const COSTLY_MAX = 7;
const NOTABLE_GROUP_DIFF = 10;    // п.п.: заметное отличие по типу/редкости карт.
const NOTABLE_CARD_DIFF = 20;     // п.п.: заметное отличие по конкретной карте.
const NOTABLE_RATE_DIFF = 10;     // п.п.: пропуски и «берёшь карту» против оценщика.
const HIGHLIGHTS_MAX = 5;
// Обычный экран награды: бой/элита/босс/«?» и 2–4 карты. Магазин (покупки не
// помечаются как выбор), Ancient и склеенные экраны на 6+ карт не разбираем.
const NON_REWARD_POINTS = new Set(["shop", "ancient", "rest_site"]);
const MAX_REWARD_OPTIONS = 4;

// --- форматирование -----------------------------------------------------------

function round(value) {
  return Math.round(Number(value));
}

// plural(5)@@runs → "забегов".
function pctText(value) {
  return `${round(value)}%`;
}

function rateText(part, total) {
  return total ? pctText((part / total) * 100) : "—";
}

function liftText(lift) {
  if (lift === null || lift === undefined || !Number.isFinite(Number(lift))) return null;
  const value = Number(lift);
  const abs = decimal(Math.abs(value).toFixed(1));
  if (Number(Math.abs(value).toFixed(1)) === 0) return tr("review.n0Pp");
  return tr("review.pp", { extra: value > 0 ? "+" : "−", abs });
}

function titleCase(key) {
  return String(key || "")
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

function normalizeCharacter(value) {
  const text = String(value || "")
    .replace(/^CHARACTER\./i, "")
    .replace(/^the\s+/i, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  return text || "UNKNOWN";
}

function characterName(key) {
  return titleCase(key);
}

function sliceLabel(slice) {
  return slice === "a10" ? "A10" : tr("review.allPlayers");
}

function dateText(unixSeconds) {
  const n = Number(unixSeconds);
  if (!Number.isFinite(n) || n <= 0) return tr("review.unknownDate");
  return new Date(n * 1000).toISOString().slice(0, 10);
}

// Вероятность, что в прямом выборе предпочтут вариант с Elo выше на gap.
function preferShare(gap) {
  return 1 / (1 + Math.pow(10, -Number(gap) / 400));
}

// --- статистика сообщества (снимок Spire Codex) --------------------------------

// makeCommunity — доступ к снимку data/codex-metrics.json. snapshot = null
// допустим: тогда сравнение с сообществом просто недоступно (null везде).
function makeCommunity(snapshot = null) {
  const ok = !!(snapshot && Array.isArray(snapshot.rowFields) && snapshot.cards);
  const fields = ok ? Object.fromEntries(snapshot.rowFields.map((f, i) => [f, i])) : {};

  function key(id) {
    return String(id || "").replace(/^CARD\./, "").toUpperCase();
  }

  function row(id, sliceKey) {
    if (!ok) return null;
    const raw = snapshot.cards.slices?.[sliceKey]?.rows?.[key(id)];
    if (!raw) return null;
    const out = {};
    for (const [field, i] of Object.entries(fields)) out[field] = raw[i];
    return out;
  }

  function candidateSlices(character) {
    return [
      { slice: "a10", sliceKey: `a10:${character}`, min: A10_MIN_OFFERED },
      { slice: "all", sliceKey: `all:${character}`, min: ALL_MIN_OFFERED }
    ];
  }

  // Доля взятия и прирост винрейта карты для персонажа: срез A10, иначе все.
  function stats(id, character) {
    for (const c of candidateSlices(character)) {
      const r = row(id, c.sliceKey);
      if (!r || Number(r.offered) < c.min) continue;
      if (r.pickRate === null || r.pickRate === undefined) continue;
      return {
        slice: c.slice,
        pickRate: Number(r.pickRate),
        lift: r.lift === null || r.lift === undefined ? null : Number(r.lift),
        offered: Number(r.offered),
        elo: r.elo === null || r.elo === undefined ? null : Number(r.elo)
      };
    }
    return null;
  }

  // Все предложенные карты в одном срезе (A10, иначе все игроки), чтобы
  // сравнивать варианты одной шкалой: Elo (прямые сравнения на экранах наград)
  // и доля взятия при показе. null, если хоть у одной карты нет данных.
  //
  // Доля взятия — вероятность взять карту, когда её показали; на экране берут
  // не больше одной карты, поэтому сумма долей ≈ вероятность взять хоть что-то,
  // а 1 − сумма ≈ доля пропуска такого набора.
  function compare(offeredIds, character) {
    if (!ok || !offeredIds.length) return null;
    for (const c of candidateSlices(character)) {
      const elos = {};
      const stats = {};
      let complete = true;
      for (const id of offeredIds) {
        const r = row(id, c.sliceKey);
        if (!r || r.elo === null || r.elo === undefined || r.pickRate === null || r.pickRate === undefined
          || Number(r.offered) < c.min) {
          complete = false;
          break;
        }
        elos[id] = Number(r.elo);
        stats[id] = {
          slice: c.slice,
          pickRate: Number(r.pickRate),
          lift: r.lift === null || r.lift === undefined ? null : Number(r.lift),
          offered: Number(r.offered),
          elo: Number(r.elo)
        };
      }
      if (!complete) continue;
      const uniqueIds = [...new Set(offeredIds)];
      const takeShare = Math.min(1, uniqueIds.reduce((sum, id) => sum + stats[id].pickRate / 100, 0));
      return { slice: c.slice, elos, stats, skipShare: 1 - takeShare };
    }
    return null;
  }

  function displayName(id) {
    return (ok && snapshot.cards.index?.[key(id)]?.name) || nameFor(id);
  }

  function info(id) {
    return (ok && snapshot.cards.index?.[key(id)]) || {};
  }

  return {
    available: ok,
    stats,
    compare,
    displayName,
    info,
    skipRate: ok && Number.isFinite(Number(snapshot.skip?.pickRate)) ? Number(snapshot.skip.pickRate) : null,
    dataThrough: ok ? snapshot.dataThrough || snapshot.fetchedAt || null : null
  };
}

// --- разбор одного забега --------------------------------------------------------

function runMeta(run = {}) {
  const player = asArray(run.players)[0] || {};
  const history = asArray(run.map_point_history);
  const actLengths = history.map((points) => asArray(points).length);
  const floors = actLengths.reduce((a, b) => a + b, 0);
  const killedBy = [run.killed_by_encounter, run.killed_by_event]
    .find((v) => v && !/^NONE\./i.test(String(v)));
  return {
    character: normalizeCharacter(player.character),
    ascension: Number.isFinite(Number(run.ascension)) ? Number(run.ascension) : null,
    outcome: run.win ? "win" : run.was_abandoned ? "abandoned" : "loss",
    floors,
    acts: actLengths.length,
    build: run.build_id || "unknown",
    seed: run.seed || null,
    startTime: Number(run.start_time) || null,
    killedBy: killedBy ? titleCase(String(killedBy).replace(/^[A-Z]+\./, "")) : null,
    finalDeckSize: asArray(player.deck).length,
    actEndDeckSizes: actEndDeckSizes(run)
  };
}

// Размер колоды в конце каждого завершённого акта. Колода восстановлена по
// финальной: карты, удалённые до конца забега, сюда не попадают.
function actEndDeckSizes(run = {}) {
  const player = asArray(run.players)[0] || {};
  const deck = asArray(player.deck);
  const history = asArray(run.map_point_history);
  const sizes = [];
  let endFloor = 0;
  for (let i = 0; i < history.length; i += 1) {
    endFloor += asArray(history[i]).length;
    const completed = i < history.length - 1 || !!run.win;
    if (!completed) break;
    sizes.push(deck.filter((c) => Number(c.floor_added_to_deck) <= endFloor).length);
  }
  return sizes;
}

// ENCHANTMENT.NIMBLE → Nimble (так подписывает и HUD).
function enchantmentTitle(id) {
  return String(id || "").replace(/^ENCHANTMENT\./i, "").toLowerCase()
    .split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

function reviewDecision(decision, character, ctx) {
  const score = ctx.scoreRewardCards || scoreRewardCards;
  const community = ctx.community;
  let full = null;
  const replay = replayDecision(decision, {
    scoreRewardCards: (names, state) => {
      full = score(names, state) || {};
      return full;
    }
  });
  const ranked = asArray(full?.ranked);
  const profile = buildRunProfile({
    deck: asArray(decision.deck),
    character: decision.character,
    characterId: decision.characterId,
    act: Number(decision.actIndex) + 1,
    floor: Number(decision.decisionFloor),
    hp: Number(decision.hp),
    maxHp: Number(decision.maxHp),
    relics: asArray(decision.relics)
  });

  const offeredIds = asArray(decision.offeredIds);
  const cmp = community.compare(offeredIds, character);
  const options = offeredIds.map((id) => {
    const rank = replay.advisorRanksById[id];
    const entry = rank !== undefined ? ranked[rank] : null;
    const upgrade = replay.offeredUpgrades?.[id] || null;
    return {
      id,
      // Улучшенная карта в награде подписывается «+», как в игре и в HUD.
      name: community.displayName(id) + "+".repeat(upgrade ? upgrade.upgrades : 0)
        + (upgrade?.enchantment?.id ? ` (${enchantmentTitle(upgrade.enchantment.id)})` : ""),
      upgrades: upgrade ? upgrade.upgrades : 0,
      enchantment: upgrade?.enchantment?.id || null,
      type: community.info(id).type || null,
      rarity: community.info(id).rarity || null,
      stats: cmp ? cmp.stats[id] : community.stats(id, character),
      elo: cmp ? cmp.elos[id] : null,
      advisorRank: rank === undefined ? null : rank,
      advisorScore: entry ? entry.score : null,
      breakdown: entry ? entry.breakdown || {} : {},
      // Коды причин (англ.) — офлайн-тренер сопоставляет их со своими формулировками.
      reasons: entry ? asArray(entry.reasonCodes || entry.reasons) : []
    };
  });

  const advisorSkip = !!full && (full.pick === null || full.pick === undefined);
  const advisorChoice = advisorSkip ? SKIP : replay.advisorTopId;
  const playerChoice = decision.playerPickId || SKIP;

  // Выбор сообщества: пропуск, если такой набор пропускает большинство; иначе
  // карта с наибольшим Elo. share — оценка доли сообщества, которая выбрала бы
  // вариант сообщества, а не вариант игрока (null, если они совпали).
  let communityChoice = null;
  let bestCard = null;
  let share = null;
  if (cmp) {
    bestCard = offeredIds[0];
    for (const id of offeredIds) if (cmp.elos[id] > cmp.elos[bestCard]) bestCard = id;
    const act = Number(decision.actIndex) + 1;
    communityChoice = cmp.skipShare >= COMMUNITY_SKIP_MAJORITY && act >= COMMUNITY_SKIP_MIN_ACT ? SKIP : bestCard;
    if (playerChoice !== communityChoice) {
      if (playerChoice === SKIP) {
        share = 1 - cmp.skipShare;
      } else if (communityChoice === SKIP) {
        const p = cmp.stats[playerChoice].pickRate / 100;
        share = cmp.skipShare / (cmp.skipShare + p || 1);
      } else {
        share = preferShare(cmp.elos[communityChoice] - cmp.elos[playerChoice]);
      }
    }
  }

  // Взятая карта была улучшена или зачарована, а статистика Codex — по обычной карте:
  // сравнение с сообществом занижает выбор игрока. Такое расхождение помечаем как
  // неуверенное и не выводим в «самые заметные».
  const picked = playerChoice === SKIP ? null : options.find((o) => o.id === playerChoice);
  const rival = communityChoice === SKIP ? null : options.find((o) => o.id === communityChoice);
  const upgradeCaveat = !!picked && communityChoice !== null && communityChoice !== playerChoice
    && (picked.upgrades > (rival ? rival.upgrades : 0) || (!!picked.enchantment && !rival?.enchantment));

  return {
    floor: Number(decision.decisionFloor),
    act: Number(decision.actIndex) + 1,
    deckSize: asArray(decision.deck).length,
    archetypes: asArray(profile.dominantArchetypes),
    options,
    playerChoice,
    advisorChoice,
    communityChoice,
    slice: cmp ? cmp.slice : null,
    communitySkipShare: cmp ? cmp.skipShare : null,
    bestCard,
    share,
    upgradeCaveat
  };
}

// reviewRun — полный разбор одного забега. ctx: { community | snapshot,
// scoreRewardCards? }. Детерминирован при одинаковых входах.
function isRewardScreen(decision = {}) {
  const type = String(decision.mapPointType || "").toLowerCase();
  const n = asArray(decision.offeredIds).length;
  return !NON_REWARD_POINTS.has(type) && n >= 2 && n <= MAX_REWARD_OPTIONS;
}

function reviewRun(run = {}, ctx = {}) {
  const community = ctx.community || makeCommunity(ctx.snapshot || null);
  const meta = runMeta(run);
  const timeline = reconstructDeckTimeline(run);
  const screens = timeline.filter(isRewardScreen);
  meta.excludedScreens = timeline.length - screens.length;
  const decisions = screens.map((d) => reviewDecision(d, meta.character, { ...ctx, community }));
  return { meta, decisions, costly: pickCostly(decisions) };
}

// Самые заметные расхождения: выбор игрока ≠ выбор сообщества и не меньше
// COSTLY_MIN_SHARE сообщества выбрали бы иначе. Сортировка по этой доле,
// при равенстве — по этажу.
function pickCostly(decisions = [], max = COSTLY_MAX) {
  return decisions
    .filter((d) => d.share !== null && d.share >= COSTLY_MIN_SHARE && !d.upgradeCaveat)
    .sort((a, b) => b.share - a.share || a.floor - b.floor)
    .slice(0, max);
}

// --- объяснения ------------------------------------------------------------------

// Причины оценщика (коды reward-scorer) → короткий контекст; третий элемент — довод против карты.
const REASON_TEXT = [
  [/^fits existing (\w+) package$/, (m) => tr("review.fitsTheDecksArchetype", { m: m[1] })],
  [/^early deck still needs reliable damage$/, () => tr("review.theEarlyDeckNeedsDamage")],
  [/^debuffs help starter attacks/, () => tr("review.debuffsBoostStarterAttacks")],
  [/^starter-heavy deck can use efficient block$/, () => tr("review.theStarterDeckIsLow")],
  [/^draw helps move through starter cards$/, () => tr("review.drawGetsYouThroughStarter")],
  [/^extra energy improves expensive turns$/, () => tr("review.extraEnergyPowersExpensiveTurns")],
  [/^adds more Vulnerable access alongside Bash$/, () => tr("review.anotherSourceOfVulnerableBesides")],
  [/^deck can convert Strength with cheap attacks$/, () => tr("review.cheapAttacksUseStrengthWell")],
  [/^Act 2 wants scaling or energy/, () => tr("review.act2NeedsScalingAnd")],
  [/^Act 2 rewards AoE/, () => tr("review.act2RewardsMultiEnemy")],
  [/^block is valuable while defense density is low$/, () => tr("review.theDeckIsStillLow")],
  [/^Act 3 rewards consistency/, () => tr("review.act3FavorsConsistencyAnd")],
  [/^relic synergy$/, () => tr("review.synergyWithARelic")],
  [/^potion synergy$/, () => tr("review.synergyWithPotions")],
  [/^slow setup is less urgent/, () => tr("review.slowSetupEarlyInAct"), "negative"],
  [/^self-copy damage can bloat the deck$/, () => tr("review.copiesItselfAndBloatsThe"), "negative"],
  [/^frontloaded damage is already covered$/, () => tr("review.frontLoadedDamageIsAlready"), "negative"],
  [/^low-impact late reward is below skip threshold$/, () => tr("review.aWeakLateCardIs"), "negative"],
  [/^current HP (is too low|makes)/, () => tr("review.aCardThatCostsHp"), "negative"],
  [/^healing is less urgent/, () => tr("review.healingIsntUrgentNow"), "negative"],
  [/^duplicate value decays/, () => tr("review.youAlreadyHaveThisCard"), "negative"],
  [/^(weak card bloats|late-game filler)/, () => tr("review.aWeakCardDilutesA"), "negative"]
];

function contextReasons(option, wantPositive) {
  const out = [];
  for (const reason of asArray(option?.reasons)) {
    for (const [re, fn, sign] of REASON_TEXT) {
      const m = String(reason).match(re);
      if (!m) continue;
      const text = fn(m);
      if ((sign === "negative") !== !wantPositive) break;
      if (!out.includes(text)) out.push(text);
      break;
    }
  }
  return out;
}

function optionById(decision, id) {
  return decision.options.find((o) => o.id === id) || null;
}

function choiceName(decision, id) {
  if (id === SKIP) return tr("review.skip");
  if (!id) return "—";
  return optionById(decision, id)?.name || nameFor(id);
}

function playerVerb(decision) {
  return decision.playerChoice === SKIP ? tr("review.skipped") : tr("review.took", { choiceName: choiceName(decision, decision.playerChoice) });
}

function statText(option) {
  if (!option?.stats) return tr("review.noData", { option: option?.name || "?" });
  const lift = liftText(option.stats.lift);
  return tr("review.isPickedInOfOffers", { option: option.name, pctText: pctText(option.stats.pickRate), extra: lift ? tr("review.winRate", { lift }) : "" });
}

const UPGRADE_CAVEAT = "review.theCardYouTookWas";

// explainDecision — русский разбор одного расхождения (для полного отчёта).
function explainDecision(decision, character) {
  const lines = [];
  const arch = decision.archetypes.length ? tr("review.archetype", { archetypes: decision.archetypes.join(", ") }) : "";
  lines.push(tr("review.floorActDeckOf", { floor: decision.floor, act: decision.act, countText: tr("common.cards", { n: decision.deckSize }), arch })
    + tr("review.offered", { options: decision.options.map((o) => o.name).join(", ") }));
  lines.push(tr("review.youCommunity", { playerVerb: playerVerb(decision), choiceName: choiceName(decision, decision.communityChoice) })
    + tr("review.scorer", { choiceName: choiceName(decision, decision.advisorChoice) }));

  const who = tr("review.community", { sliceLabel: sliceLabel(decision.slice), characterName: characterName(character) });
  const player = optionById(decision, decision.playerChoice);
  const best = optionById(decision, decision.communityChoice);
  const share = pctText(decision.share * 100);
  const skipShare = pctText(decision.communitySkipShare * 100);
  if (best && player) {
    lines.push(`${who}: ${statText(best)}; ${statText(player)}. `
      + tr("review.headToHeadIsPreferred", { best: best.name, player: player.name, share }));
  } else if (best && decision.playerChoice === SKIP) {
    lines.push(tr("review.theCommunitySkipsSuchAn", { who, statText: statText(best), skipShare })
      + tr("review.otherwiseItTakesSomething"));
  } else if (player && decision.communityChoice === SKIP) {
    lines.push(tr("review.usuallySkipsSuchAnOffer", { who, skipShare, statText: statText(player) })
      + tr("review.aSkipIsChosenOver", { player: player.name, share }));
  }

  const context = [];
  if (best) context.push(...contextReasons(best, true).map((t) => `${best.name}: ${t}`));
  if (player) context.push(...contextReasons(player, false).map((t) => `${player.name}: ${t}`));
  if (decision.communityChoice === SKIP && player) {
    context.push(tr("review.aSkipDoesntDiluteA", { countText: tr("common.cardsOf", { n: decision.deckSize }) }));
  }
  if (context.length) lines.push(tr("review.context", { context: context.slice(0, 4).join("; ") }));

  if (decision.upgradeCaveat) lines.push(tr(UPGRADE_CAVEAT));
  if (decision.advisorChoice === decision.playerChoice) {
    lines.push(tr("review.theScorerIsOnYour"));
  } else if (decision.advisorChoice === decision.communityChoice) {
    lines.push(tr("review.withYourDeckInMind"));
  }
  return lines;
}

// Короткая строка для терминала.
function shortCostly(decision) {
  const player = optionById(decision, decision.playerChoice);
  const best = optionById(decision, decision.communityChoice);
  const share = pctText(decision.share * 100);
  const skipShare = pctText(decision.communitySkipShare * 100);
  let stats = "";
  if (best?.stats && player?.stats) {
    stats = tr("review.pickedVsPreferred", { pctText: pctText(best.stats.pickRate), pctText2: pctText(player.stats.pickRate), best: best.name, share });
  } else if (best?.stats) {
    stats = tr("review.pickedSuchAnOfferIs", { pctText: pctText(best.stats.pickRate), skipShare });
  } else if (player?.stats) {
    stats = tr("review.pickedSuchAnOfferIs2", { player: player.name, pctText: pctText(player.stats.pickRate), skipShare });
  }
  return tr("review.flActYouCommunity", { floor: decision.floor, act: decision.act, playerVerb: playerVerb(decision) })
    + tr("review.scorer2", { choiceName: choiceName(decision, decision.communityChoice), stats, choiceName2: choiceName(decision, decision.advisorChoice) });
}

// --- сводка по привычкам -----------------------------------------------------------

function bump(map, key, init) {
  if (!map.has(key)) map.set(key, init());
  return map.get(key);
}

function groupStat() {
  return { offers: 0, taken: 0, expected: 0 };
}

function newCharacterStat(ch) {
  return {
    character: ch,
    runs: 0,
    wins: 0,
    decisions: 0,
    communityKnown: 0,
    playerIsCommunity: 0,
    advisorIsCommunity: 0,
    communitySkips: 0,
    playerSkipsKnown: 0,
    playerSkips: 0,
    advisorSkips: 0,
    advisorSkipPlayerSkip: 0,
    byType: new Map(),
    byRarity: new Map(),
    byCard: new Map(),
    byAct: new Map(),
    deckByAct: new Map(),
    finalDeck: []
  };
}

function newActStat() {
  return { screens: 0, playerTook: 0, advisorTook: 0 };
}

// summarizeHabits — привычки по персонажам за набор разборов (reviewRun).
// Пропуски сообщества — ожидаемые: на каждом экране 1 − сумма долей взятия
// показанных карт (срез персонажа), сложенные по экранам.
function summarizeHabits(reviews = [], ctx = {}) {
  const byCharacter = new Map();
  for (const review of asArray(reviews)) {
    const s = bump(byCharacter, review.meta.character, () => newCharacterStat(review.meta.character));
    s.runs += 1;
    if (review.meta.outcome === "win") s.wins += 1;
    review.meta.actEndDeckSizes.forEach((size, i) => bump(s.deckByAct, i + 1, () => []).push(size));
    s.finalDeck.push(review.meta.finalDeckSize);

    for (const d of review.decisions) {
      const playerSkip = d.playerChoice === SKIP;
      const advisorSkip = d.advisorChoice === SKIP;
      const act = bump(s.byAct, d.act, newActStat);
      s.decisions += 1;
      act.screens += 1;
      if (playerSkip) s.playerSkips += 1;
      if (advisorSkip) s.advisorSkips += 1;
      if (advisorSkip && playerSkip) s.advisorSkipPlayerSkip += 1;
      if (!playerSkip) act.playerTook += 1;
      if (!advisorSkip) act.advisorTook += 1;
      if (d.communityChoice) {
        s.communityKnown += 1;
        if (d.playerChoice === d.communityChoice) s.playerIsCommunity += 1;
        if (d.advisorChoice === d.communityChoice) s.advisorIsCommunity += 1;
        s.communitySkips += d.communitySkipShare;
        if (playerSkip) s.playerSkipsKnown += 1;
      }

      for (const o of d.options) {
        if (!o.stats) continue;
        const taken = d.playerChoice === o.id ? 1 : 0;
        const expected = o.stats.pickRate / 100;
        for (const [map, key] of [[s.byType, o.type || "Other"], [s.byRarity, o.rarity || "Other"]]) {
          const g = bump(map, key, groupStat);
          g.offers += 1;
          g.taken += taken;
          g.expected += expected;
        }
        const card = bump(s.byCard, o.id, () => ({ id: o.id, name: o.name, offers: 0, taken: 0, expected: 0 }));
        card.offers += 1;
        card.taken += taken;
        card.expected += expected;
      }
    }
  }

  const characters = [...byCharacter.values()].sort((a, b) => b.runs - a.runs || a.character.localeCompare(b.character));
  const communitySkipRate = ctx.community ? ctx.community.skipRate : null;
  return { characters, highlights: buildHighlights(characters), communitySkipRate, lowN: LOW_N };
}

const TYPE_LABELS = { Attack: "Attack", Skill: "Skill", Power: "Power" };
const RARITY_LABELS = { get Common() { return tr("review.common"); }, get Uncommon() { return tr("review.uncommon"); }, get Rare() { return tr("review.rare"); } };

function groupRows(map, labels) {
  const order = Object.keys(labels);
  return [...map.entries()]
    .filter(([key]) => labels[key])
    .map(([key, g]) => ({
      key,
      label: labels[key],
      isType: labels === TYPE_LABELS,
      offers: g.offers,
      playerRate: g.offers ? (g.taken / g.offers) * 100 : null,
      communityRate: g.offers ? (g.expected / g.offers) * 100 : null,
      insufficient: g.offers < LOW_N
    }))
    .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

function cardRows(s) {
  return [...s.byCard.values()]
    .map((c) => ({
      ...c,
      playerRate: (c.taken / c.offers) * 100,
      communityRate: (c.expected / c.offers) * 100,
      insufficient: c.offers < LOW_N
    }))
    .sort((a, b) => b.offers - a.offers || a.id.localeCompare(b.id));
}

function groupLabel(row) {
  return row.isType ? tr("review.cards", { label: row.label }) : tr("review.cards2", { label: row.label });
}

// Кандидаты в «главное»: только срезы с n ≥ LOW_N и заметной разницей. Из
// каждой категории (пропуски, акт, группы, карты) персонажа — не больше одного.
function buildHighlights(characters) {
  const out = [];
  for (const s of characters) {
    if (s.decisions < LOW_N) continue; // по персонажу мало наград — выводов нет.
    const ch = characterName(s.character);
    const candidates = [];
    if (s.communityKnown >= LOW_N) {
      const p = (s.playerSkipsKnown / s.communityKnown) * 100;
      const c = (s.communitySkips / s.communityKnown) * 100;
      const a = s.decisions ? (s.advisorSkips / s.decisions) * 100 : 0;
      if (Math.abs(p - c) >= NOTABLE_RATE_DIFF) {
        candidates.push({
          category: "skip",
          magnitude: Math.abs(p - c),
          text: tr("review.youSkipOfRewardsThe", { ch, pctText: pctText(p), pctText2: pctText(c) })
            + tr("review.theScorerSuggestsSkippingN", { pctText: pctText(a), communityKnown: s.communityKnown })
        });
      }
    }
    for (const row of groupRows(s.byType, TYPE_LABELS).concat(groupRows(s.byRarity, RARITY_LABELS))) {
      if (row.insufficient) continue;
      const diff = row.playerRate - row.communityRate;
      if (Math.abs(diff) < NOTABLE_GROUP_DIFF) continue;
      candidates.push({
        category: "group",
        magnitude: Math.abs(diff),
        text: tr("review.youTakeThanTheCommunity", { ch, groupLabel: groupLabel(row), extra: diff > 0 ? tr("review.moreOften") : tr("review.lessOften") })
          + tr("review.ofOffersVsN", { pctText: pctText(row.playerRate), pctText2: pctText(row.communityRate), offers: row.offers })
      });
    }
    for (const card of cardRows(s)) {
      if (card.insufficient) continue;
      const diff = card.playerRate - card.communityRate;
      if (Math.abs(diff) < NOTABLE_CARD_DIFF) continue;
      candidates.push({
        category: "card",
        magnitude: Math.abs(diff),
        text: tr("review.youTakeInOfOffers", { ch, card: card.name, pctText: pctText(card.playerRate), pctText2: pctText(card.communityRate), offers: card.offers })
      });
    }
    const seen = new Set();
    for (const c of candidates.sort((a, b) => b.magnitude - a.magnitude || a.text.localeCompare(b.text))) {
      if (seen.has(c.category)) continue;
      seen.add(c.category);
      out.push(c);
    }
  }
  return out
    .sort((a, b) => b.magnitude - a.magnitude || a.text.localeCompare(b.text))
    .slice(0, HIGHLIGHTS_MAX);
}

// --- отчёты --------------------------------------------------------------------------

function outcomeText(meta) {
  if (meta.outcome === "win") return tr("review.win");
  if (meta.outcome === "abandoned") return tr("review.abandoned");
  return meta.killedBy ? tr("review.loss", { killedBy: meta.killedBy }) : tr("review.loss2");
}

function runHeader(meta) {
  const asc = meta.ascension !== null ? `A${meta.ascension}` : "A?";
  return tr("review.floor", { characterName: characterName(meta.character), asc, outcomeText: outcomeText(meta), floors: meta.floors, build: meta.build, dateText: dateText(meta.startTime) });
}

function runCounts(review) {
  const ds = review.decisions;
  const known = ds.filter((d) => d.communityChoice);
  return {
    total: ds.length,
    known: known.length,
    playerIsCommunity: known.filter((d) => d.playerChoice === d.communityChoice).length,
    playerIsAdvisor: ds.filter((d) => d.playerChoice === d.advisorChoice).length,
    skips: ds.filter((d) => d.playerChoice === SKIP).length
  };
}

const LIMITS = [
  "review.communityStatsAreAGuide",
  "review.theSliceIsA10Strong",
  "review.communityChoiceIsTheCard",
  "review.forRewardsTheDeckIs",
  "review.runMetricsThePerFloor",
  "review.cardRolesBlockFrontLoaded",
  "review.a10WinnersAreWinningA10",
  "review.theScorerIsThisProjects",
  "review.slicesWithN10Are"
];

function renderRunMarkdown(review) {
  const { meta } = review;
  const counts = runCounts(review);
  const md = [];
  md.push(tr("review.run", { runHeader: runHeader(meta) }), "");
  md.push(tr("review.cardRewardsSkipped", { total: counts.total, skips: counts.skips })
    + (meta.excludedScreens ? tr("review.shopsAndNonStandardScreens", { excludedScreens: meta.excludedScreens }) : ""));
  md.push(tr("review.yourPickMatchedTheCommunity", { playerIsCommunity: counts.playerIsCommunity, known: counts.known }) +
    (counts.total > counts.known ? tr("review.moreWithoutCommunityData", { total: counts.total - counts.known }) : "") + ".");
  md.push(tr("review.matchedTheScorersAdvice", { playerIsAdvisor: counts.playerIsAdvisor, total: counts.total }));
  if (meta.actEndDeckSizes.length) {
    md.push(tr("review.deckAtTheEndOf", { actEndDeckSizes: meta.actEndDeckSizes.map((n, i) => tr("review.act", { i: i + 1, n })).join(", "), finalDeckSize: meta.finalDeckSize }));
  }
  md.push("");

  md.push(tr("review.biggestDisagreements"), "");
  if (!review.costly.length) {
    md.push(tr("review.noNotableDisagreementsWithThe"), "");
  } else {
    if (review.costly.length < 3) md.push(tr("review.fewNotableDisagreements", { costlyCount: review.costly.length }), "");
    review.costly.forEach((d, i) => {
      const lines = explainDecision(d, meta.character);
      md.push(`${i + 1}. ${lines[0]}`);
      for (const line of lines.slice(1)) md.push(`   ${line}`);
      md.push("");
    });
  }
  const uncertain = review.decisions.filter((d) => d.upgradeCaveat);
  if (uncertain.length) {
    md.push(tr("review.uncertainDisagreementsAnUpgradedOr")
      + uncertain.map((d) => tr("review.flVs", { floor: d.floor, choiceName: choiceName(d, d.playerChoice), choiceName2: choiceName(d, d.communityChoice) })).join("; ")
      + ".", "");
  }

  md.push(tr("review.allRewards"), "");
  md.push(tr("review.flActDeckOfferedCommunity"));
  md.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const d of review.decisions) {
    const offered = d.options
      .map((o) => `${o.name}${o.stats ? ` (${pctText(o.stats.pickRate)})` : ""}`)
      .join(", ");
    const mark = d.communityChoice && d.playerChoice !== d.communityChoice ? (d.upgradeCaveat ? " ≠?" : " ≠") : "";
    md.push(`| ${d.floor} | ${d.act} | ${d.deckSize} | ${offered} | ${choiceName(d, d.playerChoice)}${mark} | `
      + `${choiceName(d, d.advisorChoice)} | ${d.communityChoice ? choiceName(d, d.communityChoice) : tr("review.noData2")} |`);
  }
  md.push("", tr("review.yourPickDiffersFromThe"), "");
  return md.join("\n");
}

function flagged(row, text) {
  return row.insufficient ? tr("review.lowDataN", { offers: row.offers }) : text;
}

function renderHabitsMarkdown(summary, windowInfo = {}) {
  const md = [];
  const runs = summary.characters.reduce((a, s) => a + s.runs, 0);
  md.push(tr("review.habitsOverTheLast", { countText: tr("common.runs", { n: runs }) }), "");
  if (windowInfo.requested && windowInfo.requested > runs) {
    md.push(tr("review.requestedFoundInTheHistory", { requested: windowInfo.requested, runs }), "");
  }
  md.push(tr("review.keyPoints"), "");
  if (!summary.highlights.length) {
    md.push(tr("review.noNotableDifferencesWithEnough"));
  } else {
    for (const h of summary.highlights) md.push(`- ${h.text}`);
  }
  md.push("", tr("review.communitySkipsAreExpectedValues"));
  if (summary.communitySkipRate !== null && summary.communitySkipRate !== undefined) {
    md.push(tr("review.forReferenceTheCommunityOverall", { pctText: pctText(summary.communitySkipRate) }));
  }
  md.push("");

  for (const s of summary.characters) {
    const ch = characterName(s.character);
    md.push(tr("review.winsRewards", { ch, countText: tr("common.runs", { n: s.runs }), wins: s.wins, decisions: s.decisions }), "");
    if (s.decisions < LOW_N) {
      md.push(tr("review.lowDataRewardsNoConclusions", { decisions: s.decisions, LOWN: LOW_N }), "");
      continue;
    }
    const knownFew = s.communityKnown < LOW_N;
    md.push(tr("review.yourPickMatchedTheCommunity2", { extra: knownFew ? tr("review.lowData") : rateText(s.playerIsCommunity, s.communityKnown), communityKnown: s.communityKnown })
      + tr("review.theScorerMatchedTheCommunity", { extra: knownFew ? tr("review.lowData") : rateText(s.advisorIsCommunity, s.communityKnown) }));
    md.push(tr("review.skipsYouTheCommunityOn", { rateText: rateText(s.playerSkips, s.decisions) })
      + tr("review.theScorerSuggests", { extra: knownFew ? tr("review.lowData") : `~${rateText(s.communitySkips, s.communityKnown)}`, rateText: rateText(s.advisorSkips, s.decisions) })
      + (s.advisorSkips >= LOW_N
        ? tr("review.whenTheScorerSuggestsA", { rateText: rateText(s.advisorSkipPlayerSkip, s.advisorSkips), advisorSkips: s.advisorSkips })
        : ""));
    md.push("");

    md.push(tr("review.actScreensYouTakeA"));
    md.push("| --- | --- | --- | --- | --- |");
    const acts = new Set([...s.byAct.keys(), ...s.deckByAct.keys()]);
    for (const act of [...acts].sort((a, b) => a - b)) {
      const a = s.byAct.get(act) || newActStat();
      const sizes = s.deckByAct.get(act) || [];
      const few = a.screens < LOW_N;
      const deck = sizes.length
        ? `${decimal((sizes.reduce((x, y) => x + y, 0) / sizes.length).toFixed(1))} (n=${sizes.length})`
        : "—";
      md.push(`| ${act} | ${a.screens} | ${few ? tr("review.lowData") : rateText(a.playerTook, a.screens)} | `
        + `${few ? tr("review.lowData") : rateText(a.advisorTook, a.screens)} | ${deck} |`);
    }
    md.push("", tr("review.noCommunityDataByAct"), "");

    md.push(tr("review.cardGroupOffersYouTake"));
    md.push("| --- | --- | --- | --- |");
    for (const row of groupRows(s.byType, TYPE_LABELS).concat(groupRows(s.byRarity, RARITY_LABELS))) {
      md.push(`| ${row.label} | ${row.offers} | ${flagged(row, pctText(row.playerRate))} | ${flagged(row, pctText(row.communityRate))} |`);
    }
    md.push("");

    const cards = cardRows(s);
    const enough = cards.filter((c) => !c.insufficient)
      .sort((a, b) => Math.abs(b.playerRate - b.communityRate) - Math.abs(a.playerRate - a.communityRate) || a.id.localeCompare(b.id));
    if (enough.length) {
      md.push(tr("review.cardOffersYouTakeCommunity"));
      md.push("| --- | --- | --- | --- |");
      for (const c of enough.slice(0, 12)) {
        md.push(`| ${c.name} | ${c.offers} | ${pctText(c.playerRate)} | ${pctText(c.communityRate)} |`);
      }
      md.push("");
    }
    const few = cards.length - enough.length;
    if (few) md.push(tr("review.offeredLessThanTimesNo", { countText: tr("common.cardsShown", { n: few }), LOWN: LOW_N }), "");
  }
  return md.join("\n");
}

// coaching — { metrics, result, bench } из run-metrics/run-coaching; runHabits — summarizeRunHabits.
function renderReportMarkdown({ review, summary, windowInfo = {}, community = null, coaching = null, runHabits = null }) {
  const md = [tr("review.runReview"), ""];
  if (community?.dataThrough) md.push(tr("review.communityStatsSpireCodexData", { dataThrough: String(community.dataThrough).slice(0, 10) }), "");
  if (review) md.push(renderRunMarkdown(review));
  if (coaching) md.push(renderCoachingMarkdown(coaching.metrics, coaching.result, coaching.bench));
  if (summary) md.push(renderHabitsMarkdown(summary, windowInfo));
  if (runHabits && runHabits.length) md.push(renderRunHabitsMarkdown(runHabits));
  md.push(tr("review.methodLimits"), "");
  for (const key of LIMITS) md.push(`- ${tr(key)}`);
  md.push("");
  return md.join("\n");
}

function renderTerminal({ review, summary, reportPath = null, windowInfo = {}, coaching = null, runHabits = null }) {
  const out = [];
  if (review) {
    const counts = runCounts(review);
    out.push(tr("review.runReview2", { runHeader: runHeader(review.meta) }));
    out.push(tr("review.rewardsSkippedMatchedTheCommunity", { total: counts.total, skips: counts.skips, playerIsCommunity: counts.playerIsCommunity, known: counts.known, playerIsAdvisor: counts.playerIsAdvisor }));
    if (review.costly.length) {
      out.push(tr("review.biggestDisagreements2"));
      review.costly.forEach((d, i) => out.push(`  ${i + 1}. ${shortCostly(d)}`));
    } else {
      out.push(tr("review.noNotableDisagreementsWithThe2"));
    }
    const uncertain = review.decisions.filter((d) => d.upgradeCaveat).length;
    if (uncertain) {
      out.push(tr("review.moreAreUncertainAnUpgraded", { uncertain }));
    }
  }
  if (coaching) {
    const top = coaching.result.top;
    out.push(top.length ? tr("review.runFlow") : tr("review.runFlowNoClearDeviations"));
    for (const f of top) out.push(`  - ${f.text}`);
  }
  if (summary) {
    const runs = summary.characters.reduce((a, s) => a + s.runs, 0);
    out.push("", tr("review.habitsLast", { countText: tr("common.runs", { n: runs }), extra: windowInfo.requested && windowInfo.requested > runs ? tr("review.requested", { requested: windowInfo.requested }) : "" }));
    const runHighlights = (runHabits || []).flatMap((st) => st.highlights);
    if (summary.highlights.length || runHighlights.length) {
      for (const h of summary.highlights) out.push(`  - ${h.text}`);
      for (const h of runHighlights) out.push(`  - ${h}`);
    } else {
      out.push(tr("review.noNotableDifferencesWithEnough2"));
    }
  }
  out.push("", tr("review.statsAreAGuideNot"));
  if (reportPath) out.push(tr("review.fullReport", { reportPath }));
  return out.join("\n");
}

module.exports = {
  SKIP,
  LOW_N,
  COMMUNITY_SKIP_MAJORITY,
  COMMUNITY_SKIP_MIN_ACT,
  isRewardScreen,
  normalizeCharacter,
  COSTLY_MIN_SHARE,
  makeCommunity,
  runMeta,
  actEndDeckSizes,
  reviewRun,
  pickCostly,
  explainDecision,
  shortCostly,
  summarizeHabits,
  preferShare,
  liftText,
  renderRunMarkdown,
  renderHabitsMarkdown,
  renderReportMarkdown,
  renderTerminal,
  LIMITS
};
