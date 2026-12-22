"use strict";

// Метрики хода забега для офлайн-тренера (npm run review): элиты, HP перед элитой/боссом,
// костры, зелья, золото, удаления, улучшения и (через профиль колоды) состав колоды по этажам.
// Модуль чистый: на вход — объект .run (та же схема, что в выгрузке Spire Codex), на выход —
// таблица этажей и сводка по актам. Ничего не читает с диска, кроме ленивых справочников карт.
//
// Этаж — сквозной номер точки карты (1, 2, … через все акты), как в run-replay.js.
// HP до этажа = current_hp предыдущего этажа (значения в player_stats — после этажа).

const { asArray } = require("./run-replay");

const COMBAT_TYPES = new Set(["monster", "elite", "boss"]);
const DEFAULT_POTION_SLOTS = 3;
const REST_HIGH_HP = 0.8;
const MID_ACT_POINT = 8; // «середина акта 1»: восьмая точка акта (Ancient = 0)

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function characterOf(run = {}) {
  return String(asArray(run.players)[0]?.character || "").replace(/^CHARACTER\./, "") || null;
}

function cardId(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.id || value.card?.id || null;
}

function statOf(point) {
  return asArray(point?.player_stats)[0] || {};
}

function roomOf(point) {
  return asArray(point?.rooms)[0] || {};
}

function pointType(point) {
  const type = String(point?.map_point_type || "");
  if (type === "unknown") {
    // «?» может обернуться боем: тип комнаты уточняет.
    const roomType = String(roomOf(point).room_type || "");
    if (roomType === "monster" || roomType === "elite") return `unknown_${roomType}`;
  }
  return type || "unknown";
}

function isCombat(type) {
  return COMBAT_TYPES.has(type) || type === "unknown_monster" || type === "unknown_elite";
}

// --- колода по этажам: финальная колода + удалённые и трансформированные карты -------------

// Возвращает экземпляры карт с интервалом [added, removed): удалённые за забег карты
// (cards_removed, original_card трансформаций) тоже входят — в отличие от run-replay.
function deckInstances(run = {}) {
  const player = asArray(run.players)[0] || {};
  const instances = asArray(player.deck).map((card) => ({
    id: card.id,
    added: num(card.floor_added_to_deck, 1),
    removed: Infinity,
    upgradedAtEnd: num(card.current_upgrade_level) > 0
  }));
  let floor = 1;
  for (const act of asArray(run.map_point_history)) {
    for (const point of asArray(act)) {
      const stat = statOf(point);
      const gone = [
        ...asArray(stat.cards_removed),
        ...asArray(stat.cards_transformed).map((t) => t?.original_card)
      ];
      for (const card of gone) {
        const id = cardId(card);
        if (!id) continue;
        instances.push({
          id,
          added: num(card?.floor_added_to_deck, 1),
          removed: floor,
          // Удалённая карта несёт свой уровень улучшения на момент удаления.
          upgradedAtEnd: num(card?.current_upgrade_level) > 0
        });
      }
      floor += 1;
    }
  }
  return instances;
}

// Колода к началу этажа: карты, добавленные раньше и ещё не удалённые.
function deckAt(instances, floor) {
  return instances.filter((c) => c.added < floor && c.removed >= floor).map((c) => c.id);
}

// Этаж, после которого экземпляр стал улучшенным. События upgraded_cards сопоставляются
// с картами финальной колоды, улучшенными к концу; карта без события пришла уже
// улучшенной (награда, реликвия, событие) — считаем её улучшенной с момента получения.
// Улучшения карт, удалённых позже, не видны: их доля чуть занижена.
// Карту, взятую уже улучшенной (current_upgrade_level у выбранной карты в card_choices),
// помечаем с момента получения и не даём ей забрать событие улучшения у другой копии.
function assignUpgradeFloors(instances, run = {}) {
  const events = new Map();
  const takenUpgraded = new Map(); // id → этажи получения улучшенных копий
  let floor = 1;
  for (const act of asArray(run.map_point_history)) {
    for (const point of asArray(act)) {
      const stat = statOf(point);
      for (const id of asArray(stat.upgraded_cards).map(cardId).filter(Boolean)) {
        if (!events.has(id)) events.set(id, []);
        events.get(id).push(floor);
      }
      for (const choice of asArray(stat.card_choices)) {
        const card = choice?.card;
        if (!choice?.was_picked || !card?.id || num(card.current_upgrade_level) <= 0) continue;
        if (!takenUpgraded.has(card.id)) takenUpgraded.set(card.id, []);
        takenUpgraded.get(card.id).push(num(card.floor_added_to_deck, floor));
      }
      floor += 1;
    }
  }
  for (const inst of instances) inst.upgradedFrom = null;
  for (const inst of instances) {
    const list = takenUpgraded.get(inst.id);
    const at = list ? list.indexOf(inst.added) : -1;
    if (at < 0) continue;
    inst.upgradedFrom = inst.added;
    inst.takenUpgraded = true;
    list.splice(at, 1);
  }
  const targets = instances
    .filter((c) => c.upgradedAtEnd && !c.takenUpgraded)
    .sort((a, b) => a.added - b.added);
  for (const inst of targets) {
    const list = events.get(inst.id) || [];
    const at = list.findIndex((f) => f >= inst.added);
    if (at >= 0) {
      inst.upgradedFrom = list[at];
      list.splice(at, 1);
    } else {
      inst.upgradedFrom = inst.added;
    }
  }
  return instances;
}

function upgradedAt(instances, floor) {
  return instances.filter((c) => c.added < floor && c.removed >= floor
    && c.upgradedFrom !== null && c.upgradedFrom < floor).length;
}

// --- таблица этажей ---------------------------------------------------------------------------

function buildFloors(run = {}) {
  const player = asArray(run.players)[0] || {};
  const slots = num(player.max_potion_slot_count, DEFAULT_POTION_SLOTS) || DEFAULT_POTION_SLOTS;
  const floors = [];
  let floor = 1;
  let potions = 0;
  let upgrades = 0;
  let removals = 0;
  const upgradedById = new Map();
  const history = asArray(run.map_point_history);
  history.forEach((act, actIndex) => {
    asArray(act).forEach((point, pointIndex) => {
      const stat = statOf(point);
      const type = pointType(point);
      const hpAfter = num(stat.current_hp);
      const maxHpAfter = num(stat.max_hp);
      // HP до этажа — HP после предыдущего этажа; на первом этаже — по разнице за этаж.
      const prev = floors.length ? floors[floors.length - 1] : null;
      const hpBefore = prev
        ? prev.hpAfter
        : Math.max(0, hpAfter + num(stat.damage_taken) - num(stat.hp_healed));
      const maxHpBefore = prev
        ? Math.max(1, prev.maxHpAfter)
        : Math.max(1, maxHpAfter - num(stat.max_hp_gained) + num(stat.max_hp_lost));
      const used = asArray(stat.potion_used).length;
      const discarded = asArray(stat.potion_discarded).length;
      const gained = asArray(stat.potion_choices).filter((c) => c?.was_picked).length
        + asArray(stat.bought_potions).length;
      const potionsBefore = potions;
      // Зелья с наград боя достаются после боя: сначала расход, потом приход.
      potions = Math.min(slots, Math.max(0, potions - used - discarded + gained));

      const upgraded = asArray(stat.upgraded_cards).map(cardId).filter(Boolean);
      const downgraded = asArray(stat.downgraded_cards).map(cardId).filter(Boolean);
      const upgradedBefore = new Map(upgradedById);
      for (const id of upgraded) upgradedById.set(id, (upgradedById.get(id) || 0) + 1);
      for (const id of downgraded) upgradedById.set(id, Math.max(0, (upgradedById.get(id) || 0) - 1));
      upgrades = Math.max(0, upgrades + upgraded.length - downgraded.length);
      const removedHere = asArray(stat.cards_removed).length;
      removals += removedHere;

      floors.push({
        floor,
        act: actIndex + 1,
        pointIndex,
        type,
        encounter: roomOf(point).model_id || null,
        turns: num(roomOf(point).turns_taken),
        hpBefore,
        maxHpBefore,
        hpPctBefore: hpBefore / maxHpBefore,
        hpAfter,
        maxHpAfter,
        damageTaken: num(stat.damage_taken),
        gold: num(stat.current_gold),
        goldSpent: num(stat.gold_spent),
        restChoices: asArray(stat.rest_site_choices).map(String),
        upgraded,
        upgradedBefore,
        upgradesTotal: upgrades,
        removedHere,
        transformedHere: asArray(stat.cards_transformed).length,
        removalsTotal: removals,
        potionsBefore,
        potionsAfter: potions,
        potionsUsed: used,
        potionSlots: slots
      });
      floor += 1;
    });
  });
  return floors;
}

// --- оценка улучшения на костре: Elo улучшения карты против лучшего доступного -----------------

function smithChoices(floors, instances, upgradeStats) {
  if (typeof upgradeStats !== "function") return [];
  const out = [];
  for (const f of floors) {
    if (!f.restChoices.includes("SMITH") || !f.upgraded.length) continue;
    const deck = deckAt(instances, f.floor);
    const copies = new Map();
    for (const id of deck) copies.set(id, (copies.get(id) || 0) + 1);
    // Улучшенные к этому костру копии: по экземплярам (включая взятые улучшенными)
    // и по событиям улучшения — берём большее.
    const upgradedCopies = new Map();
    for (const c of instances) {
      if (c.added < f.floor && c.removed >= f.floor && c.upgradedFrom !== null && c.upgradedFrom < f.floor) {
        upgradedCopies.set(c.id, (upgradedCopies.get(c.id) || 0) + 1);
      }
    }
    let best = null;
    for (const [id, count] of copies) {
      const done = Math.max(upgradedCopies.get(id) || 0, f.upgradedBefore.get(id) || 0);
      if (done >= count) continue; // все копии уже улучшены
      const stats = upgradeStats(id);
      if (!stats || !Number.isFinite(stats.elo)) continue;
      if (!best || stats.elo > best.elo) best = { id, elo: stats.elo };
    }
    const chosenId = f.upgraded[0];
    const chosen = upgradeStats(chosenId);
    out.push({
      floor: f.floor,
      act: f.act,
      chosenId,
      chosenElo: chosen && Number.isFinite(chosen.elo) ? chosen.elo : null,
      bestId: best ? best.id : null,
      bestElo: best ? best.elo : null
    });
  }
  return out;
}

// --- профиль колоды (src/advisor/deck-profile.js) -------------------------------------------

// Профиль колоды по списку id карт. Карты базы резолвятся один раз на id и кэшируются —
// сводка по выгрузке Codex прогоняет сотни тысяч колод.
function makeDeckProfiler(options = {}) {
  const { buildDeckProfile } = require("../deck-profile");
  const { nameFor } = require("./run-replay");
  const resolve = options.resolve || ((name) => require("../card-db").findCardByName(name));
  const cache = new Map();
  const cardFor = (id) => {
    if (!cache.has(id)) {
      const name = nameFor(id);
      const found = resolve(name);
      cache.set(id, { ...(found || { name }), id, name });
    }
    return cache.get(id);
  };
  return (deckIds = []) => {
    const profile = buildDeckProfile(asArray(deckIds).map(cardFor), { resolve: () => null });
    // Улучшения deck-profile видит только по «+» в имени; здесь их считает сам тренер.
    delete profile.upgraded;
    delete profile.upgradedShare;
    return profile;
  };
}

// --- сводка по актам --------------------------------------------------------------------------

function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// profileFn(deckIds, ctx) → { size, blockShare, drawCount, cycle, fastDamage, … } | null.
// Без профиля метрики состава колоды пропускаются.
function computeRunMetrics(run = {}, ctx = {}) {
  const floors = buildFloors(run);
  const instances = assignUpgradeFloors(deckInstances(run), run);
  const player = asArray(run.players)[0] || {};
  const character = characterOf(run);
  const profileFn = typeof ctx.profile === "function" ? ctx.profile : null;
  const upgradeStats = typeof ctx.upgradeStats === "function"
    ? (id) => ctx.upgradeStats(id, character)
    : null;
  const lastFloor = floors.length ? floors[floors.length - 1] : null;
  const actCount = asArray(run.map_point_history).length;
  // Акт считаем пройденным, если в нём был бой с боссом и забег на нём не закончился смертью.
  const acts = [];
  for (let act = 1; act <= actCount; act += 1) {
    const actFloors = floors.filter((f) => f.act === act);
    if (!actFloors.length) continue;
    const last = actFloors[actFloors.length - 1];
    const completed = act < actCount || !!run.win;
    const deckEnd = deckAt(instances, last.floor + 1);
    const elites = actFloors.filter((f) => f.type === "elite" || f.type === "unknown_elite");
    const boss = actFloors.find((f) => f.type === "boss") || null;
    const rests = actFloors.filter((f) => f.type === "rest_site");
    const combats = actFloors.filter((f) => isCombat(f.type));
    const removalsAct = actFloors.reduce((s, f) => s + f.removedHere, 0);
    const transformsAct = actFloors.reduce((s, f) => s + f.transformedHere, 0);
    const shops = actFloors.filter((f) => f.type === "shop").length;
    const upgradesEnd = upgradedAt(instances, last.floor + 1);
    const entry = {
      act,
      completed,
      floors: [actFloors[0].floor, last.floor],
      deckSize: deckEnd.length,
      upgraded: upgradesEnd,
      upgradedPct: deckEnd.length ? upgradesEnd / deckEnd.length : null,
      elites: elites.length,
      eliteEntries: elites.map((f) => ({ floor: f.floor, hpPct: f.hpPctBefore, hp: f.hpBefore, maxHp: f.maxHpBefore, damage: f.damageTaken, potions: f.potionsBefore, used: f.potionsUsed })),
      boss: boss ? { floor: boss.floor, hpPct: boss.hpPctBefore, hp: boss.hpBefore, maxHp: boss.maxHpBefore, damage: boss.damageTaken, potions: boss.potionsBefore, used: boss.potionsUsed } : null,
      rests: rests.map((f) => ({ floor: f.floor, choice: f.restChoices[0] || null, hpPct: f.hpPctBefore, hp: f.hpBefore, maxHp: f.maxHpBefore })),
      restHighHp: rests.filter((f) => f.restChoices.includes("HEAL") && f.hpPctBefore >= REST_HIGH_HP).map((f) => ({ floor: f.floor, hpPct: f.hpPctBefore })),
      removals: removalsAct,
      transforms: transformsAct,
      shops,
      goldEnd: completed ? last.gold : null,
      combats: combats.length,
      fullSlotCombats: combats.filter((f) => f.potionsBefore >= f.potionSlots).length,
      idleBigFights: [...elites, ...(boss ? [boss] : [])]
        .filter((f) => f.potionsBefore > 0 && f.potionsUsed === 0)
        .map((f) => ({ floor: f.floor, type: f.type, potions: f.potionsBefore, damage: f.damageTaken, hpPct: f.hpPctBefore })),
      profileEnd: profileFn ? profileFn(deckEnd, { character, act }) : null
    };
    if (act === 1 && profileFn) {
      // Акт, оборвавшийся раньше середины, не оцениваем; короткий пройденный — по последней точке.
      const mid = actFloors.find((f) => f.pointIndex === MID_ACT_POINT) || (completed ? last : null);
      if (mid) entry.midAct = { floor: mid.floor, profile: profileFn(deckAt(instances, mid.floor), { character, act }) };
    }
    acts.push(entry);
  }
  const smiths = smithChoices(floors, instances, upgradeStats);
  const finalPotions = asArray(player.potions).length;
  return {
    character,
    win: !!run.win,
    ascension: num(run.ascension),
    floors,
    acts,
    smiths,
    potionSlots: floors.length ? floors[0].potionSlots : DEFAULT_POTION_SLOTS,
    diedWithPotions: !run.win && !run.was_abandoned ? finalPotions : null,
    deathFloor: !run.win && lastFloor ? lastFloor.floor : null,
    potionsUsedTotal: floors.reduce((s, f) => s + f.potionsUsed, 0),
    combatsTotal: floors.filter((f) => isCombat(f.type)).length,
    restHealHpPcts: floors.filter((f) => f.restChoices.includes("HEAL")).map((f) => f.hpPctBefore),
    medianEliteHpPct: median(acts.flatMap((a) => a.eliteEntries.map((e) => e.hpPct)))
  };
}

module.exports = {
  REST_HIGH_HP,
  MID_ACT_POINT,
  characterOf,
  pointType,
  isCombat,
  deckInstances,
  deckAt,
  assignUpgradeFloors,
  upgradedAt,
  buildFloors,
  smithChoices,
  computeRunMetrics,
  makeDeckProfiler,
  median
};
