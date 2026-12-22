"use strict";

// Общее ядро воспроизведения решений по наградам из истории забегов (.run).
// Вынесено из scripts/calibrate-history.js без изменения поведения: им пользуются
// калибровка (scripts/calibrate-history.js) и офлайн-тренер (review/run-review.js).
// Только чтение: модуль ничего не пишет и не меняет оценщик.

const { scoreRewardCards } = require("../reward-scorer");
const { findCardByName } = require("../card-db");
const { titleFromGameId, keyFromGameId } = require("../game-save");

const COMMUNITY_MIN_OFFERED = 300; // Elo карты учитываем только при достаточной выборке.

// --- small guards / id helpers (match reward-scorer.js style) --------------

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

// nameFor — id ("CARD.X") -> scorer-language display name. titleFromGameId is
// LOSSY for keying (collapses class Strikes, drops upgrade), so it is used for
// PRESENTATION / scorer state ONLY, never as a per-card lead key.
function nameFor(id) {
  return titleFromGameId(id);
}

// pickedChoice — the was_picked entry of a card_choices event, or null.
function pickedChoice(choices) {
  return asArray(choices).find((c) => c && c.was_picked) || null;
}

// --- relics-so-far accumulation (WARNING 4, approach (a)) -------------------
// player_stats has NO `relics` array, so relics-so-far are reconstructed by
// accumulating each point's relic_choices (the picked choice) and ancient_choice
// in walk order BEFORE the current decision. Approach (a) (accumulation) chosen
// for comparability with the live scorer state shape.
function relicIdsFromPoint(stat) {
  const ids = [];
  const relicChoices = asArray(stat?.relic_choices);
  for (const rc of relicChoices) {
    const id = rc?.relic?.id || rc?.id;
    if (id && (rc.was_picked || relicChoices.length === 1)) ids.push(id);
  }
  const anc = stat?.ancient_choice;
  const ancId = anc?.relic?.id || anc?.id;
  if (ancId) ids.push(ancId);
  return ids;
}

// --- core: floor-indexed deck timeline reconstruction ----------------------

// offeredCardOf — { id, upgrades, enchantment } карты из card_choices.
function offeredCardOf(card = {}) {
  const upgrades = Math.max(0, Number(card?.current_upgrade_level) || 0);
  const enchantment = card?.enchantment && card.enchantment.id ? card.enchantment : null;
  return { id: card?.id || null, upgrades, enchantment };
}

// scorerInput — то, что живой HUD отдал бы оценщику (mod-bridge.scorableCard): объект
// базы с upgraded/upgrades/enchantment, если карта улучшена или зачарована, иначе имя.
// Карты нет в базе — имя с «+» (оценщик узнаёт улучшение по суффиксу).
function scorerInput(name, offered = null) {
  const upgrades = Number(offered?.upgrades) || 0;
  const enchantment = offered?.enchantment || null;
  if (!upgrades && !enchantment) return name;
  const db = findCardByName(name);
  if (!db) return upgrades ? `${name}${"+".repeat(upgrades)}` : name;
  return {
    ...db,
    ...(upgrades ? { upgraded: true, upgrades } : {}),
    ...(enchantment ? { enchantment } : {})
  };
}

// reconstructDeckTimeline — walks map_point_history acts/points IN ORDER with a
// running floor counter (starts 1, +1 per map point). For each card_choices
// event offering >= 2 cards it emits a decision capturing the FLOOR-INDEXED
// deck-at-decision: deck.filter(floor_added_to_deck < decisionFloor). There is
// NO starter-seed-by-floor-1: act0/point0 gains share floor 1 with starters.
function reconstructDeckTimeline(run = {}) {
  const player = asArray(run.players)[0] || {};
  const finalDeck = asArray(player.deck);
  const character = player.character || null;
  const decisions = [];
  let floorCounter = 1;
  const relicsSoFar = [];
  // Улучшения колоды по этажам: экземпляры финальной колоды идут первыми и в том же
  // порядке (run-metrics.deckInstances), так что индекс совпадает с finalDeck.
  const { deckInstances, assignUpgradeFloors } = require("./run-metrics");
  const instances = assignUpgradeFloors(deckInstances(run), run);
  const deckNameAt = (card, index, floor) => {
    const from = instances[index]?.upgradedFrom;
    const upgraded = from !== null && from !== undefined && from < floor;
    return nameFor(card.id) + (upgraded ? "+" : "");
  };

  const history = asArray(run.map_point_history);
  for (let actIndex = 0; actIndex < history.length; actIndex += 1) {
    const points = asArray(history[actIndex]);
    for (const point of points) {
      for (const stat of asArray(point?.player_stats)) {
        const choices = asArray(stat?.card_choices);
        if (choices.length >= 2) {
          const picked = pickedChoice(choices);
          const decisionFloor = picked
            ? Number(picked.card?.floor_added_to_deck)
            : floorCounter;
          const deckAtDecision = finalDeck
            .map((c, i) => [c, i])
            .filter(([c]) => Number(c.floor_added_to_deck) < decisionFloor)
            .map(([c, i]) => deckNameAt(c, i, decisionFloor));
          decisions.push({
            deck: deckAtDecision,
            character,
            characterId: character,
            actIndex,
            decisionFloor,
            hp: Number(stat?.current_hp),
            maxHp: Number(stat?.max_hp),
            relics: relicsSoFar.map(nameFor),
            offeredIds: choices.map((c) => c.card?.id),
            offeredNames: choices.map((c) => nameFor(c.card?.id)),
            // Уровень улучшения и зачарование предложенной карты: игра пишет их в
            // card_choices (поле опускается, когда улучшения нет).
            offeredCards: choices.map((c) => offeredCardOf(c.card)),
            picked: choices.map((c) => !!c.was_picked),
            playerPickId: picked ? picked.card?.id : null,
            playerPickName: picked ? nameFor(picked.card?.id) : null,
            // Тип точки карты (monster/elite/boss/unknown/shop/ancient): тренер
            // отделяет обычные награды от магазина. Калибровка поле не читает.
            mapPointType: point?.map_point_type || null
          });
        }
        // Accumulate relics chosen at this point AFTER emitting its decisions.
        for (const id of relicIdsFromPoint(stat)) relicsSoFar.push(id);
      }
      // Each map point advances the running floor counter by one.
      floorCounter += 1;
    }
  }
  return decisions;
}

// --- core: replay one decision through the real scorer ---------------------

// replayDecision — builds the scorer state (act 1-BASED for buildRunProfile),
// replays scoreRewardCards over the OFFERED display-names, and returns the
// advisor-vs-player comparison keyed on raw CARD.X ids.
function replayDecision(decision = {}, deps = {}) {
  const score = deps.scoreRewardCards || scoreRewardCards;
  const state = {
    deck: asArray(decision.deck),
    character: decision.character,
    characterId: decision.characterId,
    act: Number(decision.actIndex) + 1, // 1-based for buildRunProfile
    floor: Number(decision.decisionFloor),
    hp: Number(decision.hp),
    maxHp: Number(decision.maxHp),
    relics: asArray(decision.relics)
  };
  const offeredNames = asArray(decision.offeredNames);
  const offeredCards = asArray(decision.offeredCards);
  const inputs = offeredNames.map((name, i) => scorerInput(name, offeredCards[i]));
  const result = score(inputs, state) || {};
  const ranked = asArray(result.ranked);

  // Map ranked names back to ids by offered-name position (best-effort: the
  // scorer ranks by display-name; offeredIds/offeredNames are positionally
  // aligned). advisorRanksById keys on the raw offered id.
  const offeredIds = asArray(decision.offeredIds);
  const offeredNamesList = offeredNames;
  const advisorRanksById = {};
  const nameToIndex = new Map();
  const nameKey = (n) => String(n || "").replace(/\+\s*$/, "").trim().toLowerCase();
  offeredNamesList.forEach((n, i) => {
    const key = nameKey(n);
    if (!nameToIndex.has(key)) nameToIndex.set(key, []);
    nameToIndex.get(key).push(i);
  });
  ranked.forEach((entry, rank) => {
    const n = nameKey(entry?.card?.name);
    const slots = nameToIndex.get(n);
    if (slots && slots.length) {
      const idx = slots.shift();
      const id = offeredIds[idx];
      if (id != null) advisorRanksById[id] = rank;
    }
  });

  const advisorTop = ranked[0] || null;
  const advisorTopName = advisorTop?.card?.name || null;
  // Улучшение и зачарование предложенных карт — для подписи «Expect a Fight+» в разборе.
  const offeredUpgrades = {};
  offeredIds.forEach((id, i) => {
    const o = offeredCards[i];
    if (id != null && o && (o.upgrades || o.enchantment)) {
      offeredUpgrades[id] = { upgrades: Number(o.upgrades) || 0, enchantment: o.enchantment || null };
    }
  });
  // advisor's top id = the offered id whose name matches the top ranked name.
  let advisorTopId = null;
  for (const id of offeredIds) {
    if (advisorRanksById[id] === 0) { advisorTopId = id; break; }
  }

  const playerPickId = decision.playerPickId || null;
  const playerPickRank = playerPickId != null && advisorRanksById[playerPickId] != null
    ? advisorRanksById[playerPickId]
    : null;
  const playerPickEntry = playerPickRank != null ? ranked[playerPickRank] : null;

  return {
    offeredIds,
    advisorTopId,
    advisorTopName,
    advisorRanksById,
    playerPickId,
    playerPickName: decision.playerPickName || null,
    agree: playerPickId != null && advisorTopId != null && advisorTopId === playerPickId,
    playerPickRank,
    offeredUpgrades,
    advisorTopTier: advisorTop?.tier || null,
    playerPickTier: playerPickEntry?.tier || null,
    stateAct: state.act
  };
}

// --- community reference (Spire Codex snapshot) ----------------------------

// communityTopId — «выбор сообщества» среди предложенных карт: карта с
// наибольшим Codex Elo (Bradley-Terry по экранам выбора) в срезе a10 персонажа,
// иначе во всех забегах персонажа. Elo не входит в формулу оценщика (там доля
// взятия и lift), поэтому сравнение не замкнуто само на себя. Возвращает null,
// если хоть у одной карты нет надёжного Elo.
function communityTopId(offeredIds = [], character = null, snapshot = null) {
  if (!snapshot || !Array.isArray(snapshot.rowFields) || !offeredIds.length) return null;
  const iElo = snapshot.rowFields.indexOf("elo");
  const iOffered = snapshot.rowFields.indexOf("offered");
  const ch = String(character || "").replace(/^CHARACTER\./i, "").toUpperCase();
  let bestId = null;
  let bestElo = -Infinity;
  for (const id of offeredIds) {
    const key = String(id || "").replace(/^CARD\./, "");
    let elo = null;
    for (const sliceKey of [`a10:${ch}`, `all:${ch}`]) {
      const row = snapshot.cards?.slices?.[sliceKey]?.rows?.[key];
      if (row && row[iElo] !== null && Number(row[iOffered]) >= COMMUNITY_MIN_OFFERED) {
        elo = Number(row[iElo]);
        break;
      }
    }
    if (elo === null || !Number.isFinite(elo)) return null;
    if (elo > bestElo) { bestElo = elo; bestId = id; }
  }
  return bestId;
}


module.exports = {
  asArray,
  nameFor,
  keyFromGameId,
  pickedChoice,
  offeredCardOf,
  scorerInput,
  relicIdsFromPoint,
  reconstructDeckTimeline,
  replayDecision,
  communityTopId,
  COMMUNITY_MIN_OFFERED
};
