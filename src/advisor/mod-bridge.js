// Mod bridge — читает снимок состояния, который пишет read-only мод StsHudBridge
// (user://sts-hud-state.json, схема sts-hud-bridge/0.2 или 0.3; 0.3 добавляет блок combat), валидирует схему и свежесть по `ts`
// и превращает снимок в точный вход для советника вместо OCR.
//
// Мод пишет через Godot user://, это папка данных игры (где она на каждой системе — platform-paths.js).
// Мы только читаем этот файл; мод ничего не меняет в игре и сейве.

const fs = require("node:fs");
const path = require("node:path");
const { titleFromGameId } = require("./game-save");
const { getAllCards, findCardByName } = require("./card-db");
const { scoreRewardCards } = require("./reward-scorer");
const { scoreRelicChoice } = require("./relic-scorer");
const { adviseShop } = require("./advice/shop");
const { adviseModEvent } = require("./advice/event");
const { findEventById } = require("./event-db");
const { adviseModCombat } = require("./advice/mod-combat");
const { adviseCombatSelect } = require("./advice/combat-select");
const { adviseRest } = require("./advice/rest");
const { adviseRewards, potionCombatNotes } = require("./potion-advice");
const { adviseRoute } = require("./advice/route");
const { adviseCrystalSphere } = require("./advice/crystal-sphere");
const { adviseDeckSelect } = require("./advice/deck-select");
const { pair, tr } = require("./i18n");
const { englishTitle } = require("./localized-names");
const { STATE_FILE, gameDataDirs, newestFile } = require("./platform-paths");

const SCHEMA_PREFIX = "sts-hud-bridge/";
// 0.3 совместима с 0.2: те же поля плюс блок combat на экране боя. 0.3.3 добавляет блоки
// rest (костёр) и rewards (экран наград) и wouldKill у вариантов события; 0.3.4 — блок map
// (граф карты акта) на экране карты; 0.3.5 — блок crystalSphere (мини-игра Crystal Sphere,
// только видимое игроку).
const SUPPORTED_MAJOR_MINOR = new Set(["0.2", "0.3"]);
// Мод перезаписывает файл минимум раз в 2 с (keep-alive). 10 с без записи — игра закрыта,
// мод не загружен или завис: тогда HUD откатывается на OCR.
const DEFAULT_MAX_AGE_MS = 10000;
// Экраны, по которым совет строится целиком из снимка мода (без OCR).
// rest и rewards — только со схемы 0.3.3, map — с 0.3.4 (без их блоков совета нет — строка состояния).
const MOD_ADVICE_SCREENS = new Set(["card_reward", "card_choice", "relic_choice", "shop", "event", "combat", "rest", "rewards", "map", "crystal_sphere", "deck_select", "combat_card_select"]);

const DEFAULT_STATE_PATHS = gameDataDirs().map((dir) => path.join(dir, STATE_FILE));

function resolveStatePath(explicit) {
  if (explicit) return explicit;
  // Несколько папок бывает только на Linux (игра для Linux и под Proton): живая — самая свежая.
  if (DEFAULT_STATE_PATHS.length === 1) return DEFAULT_STATE_PATHS[0];
  return newestFile(DEFAULT_STATE_PATHS) || DEFAULT_STATE_PATHS[0];
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

// ts в схеме 0.2 — Unix-время в миллисекундах. Старый спайк (0.1) писал секунды:
// значение меньше 1e12 считаем секундами, чтобы не принять его за 1970 год.
function tsToMs(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return ts < 1e12 ? ts * 1000 : ts;
}

function validateSnapshot(snap) {
  const errors = [];
  if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
    return { ok: false, errors: ["snapshot is not an object"] };
  }
  const schema = typeof snap.schema === "string" ? snap.schema : "";
  if (!schema.startsWith(SCHEMA_PREFIX)) {
    errors.push(`unknown schema: ${schema || "(none)"}`);
  } else {
    const version = schema.slice(SCHEMA_PREFIX.length);
    const majorMinor = version.split(".").slice(0, 2).join(".");
    if (!SUPPORTED_MAJOR_MINOR.has(majorMinor)) errors.push(`unsupported schema version: ${version}`);
  }
  if (tsToMs(snap.ts) === null) errors.push("missing or invalid ts");
  if (typeof snap.screenType !== "string" || !snap.screenType) errors.push("missing screenType");
  if (snap.affects_gameplay !== false) errors.push("affects_gameplay must be false");
  if (snap.run !== undefined && (snap.run === null || typeof snap.run !== "object")) {
    errors.push("run must be an object");
  }
  return { ok: errors.length === 0, errors };
}

function snapshotAgeMs(snap, now = Date.now()) {
  const tsMs = tsToMs(snap?.ts);
  return tsMs === null ? null : now - tsMs;
}

const cardsById = new Map();
function cardFromDb(id, name) {
  if (!cardsById.size) {
    for (const card of getAllCards()) {
      if (card?.id) cardsById.set(card.id, card);
    }
  }
  return cardsById.get(id) || (name ? findCardByName(name) : null);
}

// Карта базы для оценщика с улучшением и зачарованием из снимка (объект базы их не несёт).
function scorableCard(card) {
  const db = cardFromDb(card.id, card.name);
  if (!db) return null;
  if (!card.upgraded && !card.enchantment) return db;
  return {
    ...db,
    ...(card.upgraded ? { upgraded: true, upgrades: card.upgrades || 1 } : {}),
    ...(card.enchantment ? { enchantment: card.enchantment } : {})
  };
}

function upgradeSuffix(card) {
  const level = Number.isFinite(card?.upgrades) ? card.upgrades : (card?.upgraded ? 1 : 0);
  return level > 0 ? "+".repeat(level) : "";
}

// Карта из снимка → { id, name (английское имя из базы игры), displayName (с "+"), upgraded, ... }.
function normalizeCard(raw) {
  if (!raw || typeof raw.id !== "string") return null;
  const baseName = titleFromGameId(raw.id);
  return {
    id: raw.id,
    name: baseName,
    displayName: `${baseName}${upgradeSuffix(raw)}`,
    localizedName: typeof raw.name === "string" ? raw.name : null,
    upgraded: raw.upgraded === true || Number(raw.upgrades) > 0,
    upgrades: Number.isFinite(raw.upgrades) ? raw.upgrades : (raw.upgraded ? 1 : 0),
    type: raw.type || null,
    rarity: raw.rarity || null,
    enchantment: raw.enchantment || null
  };
}

function normalizeEntity(raw) {
  if (!raw || typeof raw.id !== "string") return null;
  return {
    id: raw.id,
    name: titleFromGameId(raw.id),
    localizedName: typeof raw.name === "string" ? raw.name : null
  };
}

function withShopFields(entry, raw) {
  if (!entry) return null;
  return {
    ...entry,
    cost: finiteOrNull(raw.cost),
    affordable: typeof raw.affordable === "boolean" ? raw.affordable : null,
    ...(raw.onSale !== undefined ? { onSale: raw.onSale === true } : {}),
    ...(raw.colorless !== undefined ? { colorless: raw.colorless === true } : {})
  };
}

// Контекст забега в той же форме, что parseGameSaveState() (game-save.js), чтобы его можно
// было подставить вместо данных сейва.
function normalizeRun(run) {
  if (!run || typeof run !== "object") return null;
  const deck = asArray(run.deck).map(normalizeCard).filter(Boolean);
  const relics = asArray(run.relics).map(normalizeEntity).filter(Boolean);
  const potions = asArray(run.potions).map(normalizeEntity).filter(Boolean);
  const characterId = typeof run.characterId === "string" ? run.characterId : null;
  return {
    character: characterId ? titleFromGameId(characterId).replace(/^The\s+/i, "") : null,
    characterId,
    act: finiteOrNull(run.act),
    floor: finiteOrNull(run.floor),
    totalFloor: finiteOrNull(run.totalFloor),
    ascension: finiteOrNull(run.ascension),
    room: run.room || null,
    hp: finiteOrNull(run.hp),
    maxHp: finiteOrNull(run.maxHp),
    gold: finiteOrNull(run.gold),
    maxEnergy: finiteOrNull(run.maxEnergy),
    deck: deck.map((card) => card.displayName),
    deckIds: deck.map((card) => card.id),
    // Объекты карт (тип, редкость, улучшение) — нужны совету магазина, чтобы найти
    // проклятие или базовую Strike/Defend для удаления.
    deckCards: deck.map((card) => ({
      id: card.id,
      name: card.name,
      type: card.type,
      rarity: card.rarity,
      upgraded: card.upgraded
    })),
    relics: relics.map((relic) => relic.name),
    relicIds: relics.map((relic) => relic.id),
    potions: potions.map((potion) => potion.name),
    potionIds: potions.map((potion) => potion.id),
    potionSlots: finiteOrNull(run.potionSlots)
  };
}

function normalizeOffer(snap) {
  switch (snap.screenType) {
    case "card_reward": {
      const block = snap.cardReward || {};
      return {
        cards: asArray(block.cards).map(normalizeCard).filter(Boolean),
        canSkip: typeof block.canSkip === "boolean" ? block.canSkip : null,
        canReroll: typeof block.canReroll === "boolean" ? block.canReroll : null
      };
    }
    case "card_choice": {
      const block = snap.cardChoice || {};
      return {
        cards: asArray(block.cards).map(normalizeCard).filter(Boolean),
        canSkip: typeof block.canSkip === "boolean" ? block.canSkip : null,
        room: block.room || null
      };
    }
    case "relic_choice": {
      const block = snap.relicChoice || {};
      return {
        source: block.source || null,
        relics: asArray(block.relics).map(normalizeEntity).filter(Boolean),
        canSkip: typeof block.canSkip === "boolean" ? block.canSkip : null,
        room: block.room || null
      };
    }
    case "deck_select": {
      // Мод 0.3.8: выбор карты из колоды (зачарование/улучшение/удаление/трансформация).
      const block = snap.deckSelect || {};
      return {
        kind: block.kind || null,
        purpose: block.purpose || null,
        minSelect: finiteOrNull(block.minSelect),
        maxSelect: finiteOrNull(block.maxSelect),
        cancelable: typeof block.cancelable === "boolean" ? block.cancelable : null,
        room: block.room || null,
        eventId: block.eventId || null,
        enchantment: block.enchantment || null,
        enchantmentName: typeof block.enchantmentName === "string" ? block.enchantmentName : null,
        enchantmentAmount: finiteOrNull(block.enchantmentAmount),
        cards: asArray(block.cards).map((raw) => {
          const card = normalizeCard(raw);
          if (!card) return null;
          return {
            ...card,
            cost: finiteOrNull(raw.cost),
            costsX: raw.costsX === true,
            keywords: asArray(raw.keywords).filter((k) => typeof k === "string"),
            vars: raw.vars && typeof raw.vars === "object" ? raw.vars : {}
          };
        }).filter(Boolean)
      };
    }
    case "combat_card_select": {
      // Мод 0.3.14: выбор карт в бою (из колоды добора/сброса, из предложенных, в руке).
      const block = snap.combatSelect || {};
      return {
        kind: typeof block.kind === "string" ? block.kind : null,
        pile: typeof block.pile === "string" ? block.pile : null,
        promptTable: typeof block.promptTable === "string" ? block.promptTable : null,
        purpose: typeof block.purpose === "string" ? block.purpose : null,
        prompt: typeof block.prompt === "string" ? block.prompt : null,
        minSelect: finiteOrNull(block.minSelect),
        maxSelect: finiteOrNull(block.maxSelect),
        canSkip: typeof block.canSkip === "boolean" ? block.canSkip : null,
        mode: typeof block.mode === "string" ? block.mode : null,
        selected: asArray(block.selected).filter((id) => typeof id === "string"),
        resolving: asArray(block.resolving).filter((id) => typeof id === "string"),
        cards: asArray(block.cards).map(normalizeCombatCard).filter(Boolean)
      };
    }
    case "shop": {
      const block = snap.shop || {};
      return {
        cards: asArray(block.cards).map((raw) => withShopFields(normalizeCard(raw), raw)).filter(Boolean),
        relics: asArray(block.relics).map((raw) => withShopFields(normalizeEntity(raw), raw)).filter(Boolean),
        potions: asArray(block.potions).map((raw) => withShopFields(normalizeEntity(raw), raw)).filter(Boolean),
        cardRemoval: block.cardRemoval
          ? { available: block.cardRemoval.available === true, cost: finiteOrNull(block.cardRemoval.cost) }
          : null
      };
    }
    case "event": {
      const block = snap.event || {};
      return {
        id: typeof block.id === "string" ? block.id : null,
        name: typeof block.id === "string" ? titleFromGameId(block.id) : null,
        localizedName: typeof block.name === "string" ? block.name : null,
        finished: block.finished === true,
        options: asArray(block.options).map((option) => ({
          index: finiteOrNull(option?.index),
          key: option?.key || null,
          title: option?.title || null,
          description: option?.description || null,
          locked: option?.locked === true,
          proceed: option?.proceed === true,
          relic: typeof option?.relic === "string" && option.relic
            ? { id: option.relic, name: titleFromGameId(option.relic) }
            : null,
          // 0.3.3: игра подсветила бы вариант красным — при текущем HP он смертелен.
          wouldKill: option?.wouldKill === true
        }))
      };
    }
    case "rest": {
      const block = snap.rest;
      if (!block || typeof block !== "object") return null;
      const ahead = block.ahead && typeof block.ahead === "object" ? block.ahead : null;
      return {
        options: asArray(block.options)
          .filter((option) => option && typeof option.id === "string")
          .map((option) => ({
            id: option.id.toUpperCase(),
            title: typeof option.title === "string" ? option.title : null,
            description: typeof option.description === "string" ? option.description : null,
            enabled: option.enabled !== false
          })),
        healAmount: finiteOrNull(block.healAmount),
        upgradable: Array.isArray(block.upgradable) ? block.upgradable.filter(Number.isFinite) : null,
        ahead: ahead
          ? {
            row: finiteOrNull(ahead.row),
            bossIn: finiteOrNull(ahead.bossIn),
            eliteIn: finiteOrNull(ahead.eliteIn),
            restIn: finiteOrNull(ahead.restIn),
            shopIn: finiteOrNull(ahead.shopIn),
            eliteAvoidable: typeof ahead.eliteAvoidable === "boolean" ? ahead.eliteAvoidable : null,
            next: asArray(ahead.next).map(String)
          }
          : null
      };
    }
    case "map": {
      // 0.3.4: граф карты текущего акта. Координаты — [col, row].
      const block = snap.map;
      if (!block || typeof block !== "object") return null;
      const coord = (raw) => (Array.isArray(raw) && raw.length >= 2 && raw.every(Number.isFinite) ? [raw[0], raw[1]] : null);
      const encounter = (raw) => (raw && typeof raw.id === "string"
        ? { id: raw.id, name: typeof raw.name === "string" ? raw.name : titleFromGameId(raw.id) }
        : null);
      return {
        act: finiteOrNull(block.act),
        actId: typeof block.actId === "string" ? block.actId : null,
        boss: encounter(block.boss),
        secondBoss: encounter(block.secondBoss),
        rows: finiteOrNull(block.rows),
        current: coord(block.current),
        start: coord(block.start),
        bossPoint: coord(block.bossPoint),
        secondBossPoint: coord(block.secondBossPoint),
        freeTravel: block.freeTravel === true,
        available: asArray(block.available).map(coord).filter(Boolean),
        nodes: asArray(block.nodes)
          .filter((node) => node && Number.isFinite(node.col) && Number.isFinite(node.row))
          .map((node) => ({
            col: node.col,
            row: node.row,
            type: typeof node.type === "string" ? node.type : "Unknown",
            visited: node.visited === true,
            children: asArray(node.children).map(coord).filter(Boolean)
          }))
      };
    }
    case "crystal_sphere": {
      // 0.3.5: только видимое — туман по плиткам, части предметов на открытых плитках.
      const block = snap.crystalSphere;
      if (!block || typeof block !== "object") return null;
      const width = finiteOrNull(block.width);
      const height = finiteOrNull(block.height);
      const rows = asArray(block.rows).filter((row) => typeof row === "string");
      if (!width || !height || rows.length !== height) return null;
      return {
        width,
        height,
        rows,
        parts: asArray(block.parts)
          .filter((p) => [p?.x, p?.y, p?.item, p?.dx, p?.dy].every(Number.isFinite))
          .map((p) => ({ x: p.x, y: p.y, item: p.item, dx: p.dx, dy: p.dy })),
        items: asArray(block.items).map((item) => ({
          item: finiteOrNull(item?.item),
          type: typeof item?.type === "string" ? item.type : null,
          rarity: typeof item?.rarity === "string" ? item.rarity : null,
          bigGold: item?.bigGold === true,
          good: item?.good === true,
          w: finiteOrNull(item?.w),
          h: finiteOrNull(item?.h),
          revealed: item?.revealed === true
        })),
        divinationsLeft: finiteOrNull(block.divinationsLeft),
        tool: block.tool === "small" ? "small" : "big",
        finished: block.finished === true
      };
    }
    case "rewards": {
      const block = snap.rewards;
      if (!block || typeof block !== "object") return null;
      const item = (raw) => ({
        type: typeof raw?.type === "string" ? raw.type : null,
        skipped: raw?.skipped === true,
        potion: normalizeEntity(raw?.potion),
        relic: normalizeEntity(raw?.relic),
        amount: finiteOrNull(raw?.amount),
        linked: asArray(raw?.linked).map((sub) => ({
          type: typeof sub?.type === "string" ? sub.type : null,
          skipped: sub?.skipped === true,
          potion: normalizeEntity(sub?.potion),
          relic: normalizeEntity(sub?.relic),
          amount: finiteOrNull(sub?.amount)
        }))
      });
      return { items: asArray(block.items).filter((raw) => raw && typeof raw === "object").map(item) };
    }
    default:
      return null;
  }
}

function intOrNull(value) {
  return Number.isFinite(value) ? Math.trunc(value) : null;
}

// Переменная карты: base — из базы игры, value — с учётом сил/реликвий (как на карте в руке),
// vs — урон по каждому врагу (порядок как в enemies). preview не берём: он меняется, когда игрок
// наводит карту на цель, и только дёргал бы пересчёт.
function normalizeCardVar(name, raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { base: intOrNull(raw.base) };
  let value = intOrNull(raw.value);
  // У «вычисляемых» переменных (CalculatedDamage/Block) настоящее число есть только в preview.
  if (value === null && /^Calculated/.test(name)) value = intOrNull(raw.preview);
  if (value !== null) out.value = value;
  if (Array.isArray(raw.vs)) out.vs = raw.vs.map(intOrNull);
  // Мод ≥ 0.3.16: CalculatedDamage от Osty (Unleash, Protector) посчитан с Osty как атакующим.
  if (raw.osty === true) out.osty = true;
  return out;
}

// Название силы мод присылает на языке игры; в английском HUD — английское.
function powerName(p) {
  const own = typeof p.name === "string" && p.name ? p.name : null;
  const english = englishTitle(p.id) || titleFromGameId(p.id).replace(/ Power$/, "");
  return pair(own || english, english);
}

function normalizePowers(list) {
  return asArray(list)
    .filter((p) => p && typeof p.id === "string")
    .map((p) => ({
      id: p.id,
      name: powerName(p),
      amount: intOrNull(p.amount),
      displayAmount: intOrNull(p.displayAmount),
      type: p.type || null,
      // Мод ≥ 0.3.5: Surrounded (Kaiser Crab) — куда смотрит игрок (Left/Right).
      ...(typeof p.facing === "string" ? { facing: p.facing } : {})
    }));
}

function normalizeCombatCard(raw) {
  const card = normalizeCard(raw);
  if (!card) return null;
  const vars = {};
  for (const [name, value] of Object.entries(raw.vars && typeof raw.vars === "object" ? raw.vars : {})) {
    const normalized = normalizeCardVar(name, value);
    if (normalized) vars[name] = normalized;
  }
  return {
    id: card.id,
    name: card.name,
    displayName: card.displayName,
    localizedName: card.localizedName,
    type: card.type,
    upgraded: card.upgraded,
    cost: intOrNull(raw.cost),
    costsX: raw.costsX === true,
    // Regent: цена в звёздах (мод отдаёт starCost; null — без звёзд).
    starCost: Number.isFinite(raw.starCost) ? raw.starCost : null,
    canPlay: typeof raw.canPlay === "boolean" ? raw.canPlay : null,
    // Мод ≥ 0.3.15: цена без глобальных сил (Void Form) и лишние розыгрыши (Transfigure, Glam…).
    localCost: intOrNull(raw.localCost),
    replays: intOrNull(raw.replays) || 0,
    // Мод ≥ 0.3.16: число зачарования и сработало ли оно в этом бою (Swift, Sown — один раз за бой).
    enchantment: card.enchantment || null,
    enchantmentAmount: intOrNull(raw.enchantmentAmount),
    enchantmentActive: typeof raw.enchantmentActive === "boolean" ? raw.enchantmentActive : null,
    // Mad Science (мод ≥ 0.3.12): бонус Tinker Time.
    rider: typeof raw.rider === "string" ? raw.rider : null,
    // Мод ≥ 0.3.13: проклятие карты от силы врага (Bound, Galvanized, Hexed, Ringing, Smog, Tainted, Entangled).
    affliction: typeof raw.affliction === "string" ? raw.affliction : null,
    afflictionAmount: intOrNull(raw.afflictionAmount),
    target: typeof raw.target === "string" ? raw.target : null,
    keywords: asArray(raw.keywords).map(String),
    vars,
    // Мод ≥ 0.3.10: что даст улучшение (база vars, цена, ключевые слова) — Armaments и другие улучшения в бою.
    upgrade: raw.upgrade && typeof raw.upgrade === "object" ? {
      cost: intOrNull(raw.upgrade.cost),
      vars: Object.fromEntries(Object.entries(raw.upgrade.vars && typeof raw.upgrade.vars === "object" ? raw.upgrade.vars : {})
        .filter(([, v]) => Number.isFinite(v))),
      keywords: asArray(raw.upgrade.keywords).map(String)
    } : null
  };
}

function normalizeIntents(list) {
  return asArray(list)
    .filter((it) => it && typeof it === "object")
    .map((it) => ({
      type: typeof it.type === "string" ? it.type : "Unknown",
      damage: intOrNull(it.damage),
      hits: intOrNull(it.hits),
      total: intOrNull(it.total)
    }));
}

function normalizeCombat(block) {
  if (!block || typeof block !== "object") return null;
  const player = block.player || {};
  return {
    turn: intOrNull(block.turn),
    side: typeof block.side === "string" ? block.side : null,
    // 0.3.1: player | busy | dealing | ending | enemy (нет в 0.3.0 — тогда по side/phase).
    turnState: typeof block.turnState === "string" ? block.turnState : null,
    phase: typeof block.phase === "string" ? block.phase : null,
    energy: intOrNull(block.energy),
    maxEnergy: intOrNull(block.maxEnergy),
    stars: intOrNull(block.stars),
    // Мод ≥ 0.3.7: сферы Defect (передняя — первой) и ячейки; null — старый мод.
    orbSlots: intOrNull(block.orbSlots),
    orbs: Array.isArray(block.orbs)
      ? block.orbs.filter((o) => o && typeof o.id === "string")
        .map((o) => ({ id: o.id, passive: Number.isFinite(o.passive) ? o.passive : null, evoke: Number.isFinite(o.evoke) ? o.evoke : null }))
      : null,
    // Мод ≥ 0.3.7: Osty Necrobinder (питомец-существо); null — нет или старый мод.
    osty: block.osty && typeof block.osty === "object"
      ? { alive: block.osty.alive === true, hp: intOrNull(block.osty.hp), maxHp: intOrNull(block.osty.maxHp), block: intOrNull(block.osty.block) ?? 0, powers: normalizePowers(block.osty.powers) }
      : null,
    player: {
      hp: intOrNull(player.hp),
      maxHp: intOrNull(player.maxHp),
      block: intOrNull(player.block) ?? 0,
      powers: normalizePowers(player.powers)
    },
    potions: asArray(block.potions)
      .filter((p) => p && typeof p.id === "string")
      .map((p) => {
        const vars = {};
        for (const [name, value] of Object.entries(p.vars && typeof p.vars === "object" ? p.vars : {})) {
          const normalized = normalizeCardVar(name, value);
          if (normalized) vars[name] = normalized;
        }
        return { id: p.id, name: titleFromGameId(p.id), target: typeof p.target === "string" ? p.target : null, vars };
      }),
    // Мод ≥ 0.3.9: реликвии с состоянием боя (счётчик, Active/Disabled, флаги «раз за бой», vars) и сыгранное
    // за ход; null — старый мод (тогда реликвии — по id из run.relics).
    relics: Array.isArray(block.relics)
      ? block.relics.filter((r) => r && typeof r.id === "string").map((r) => ({
        id: r.id,
        name: typeof r.name === "string" ? r.name : titleFromGameId(r.id),
        counter: Number.isFinite(r.counter) ? r.counter : null,
        status: typeof r.status === "string" ? r.status : null,
        stack: Number.isFinite(r.stack) ? r.stack : 1,
        state: r.state && typeof r.state === "object" ? r.state : null,
        vars: r.vars && typeof r.vars === "object" ? r.vars : {}
      }))
      : null,
    playedThisTurn: block.playedThisTurn && typeof block.playedThisTurn === "object"
      ? { cards: intOrNull(block.playedThisTurn.cards) ?? 0, attacks: intOrNull(block.playedThisTurn.attacks) ?? 0,
        skills: intOrNull(block.playedThisTurn.skills) ?? 0, powers: intOrNull(block.playedThisTurn.powers) ?? 0,
        bound: intOrNull(block.playedThisTurn.bound) ?? 0 }
      : null,
    drawPile: intOrNull(block.drawPile),
    discardPile: intOrNull(block.discardPile),
    exhaustPile: intOrNull(block.exhaustPile),
    // Состав колод без порядка (мод ≥ 0.3.4); null — старый мод, состав неизвестен.
    handLimit: intOrNull(block.handLimit),
    drawPileCards: Array.isArray(block.drawPileCards) ? block.drawPileCards.map(normalizeCombatCard).filter(Boolean) : null,
    discardPileCards: Array.isArray(block.discardPileCards) ? block.discardPileCards.map(normalizeCombatCard).filter(Boolean) : null,
    // Мод ≥ 0.3.10: состав сожжённых (Howl from Beyond сыграется в конце хода); null — старый мод.
    exhaustPileCards: Array.isArray(block.exhaustPileCards) ? block.exhaustPileCards.map(normalizeCombatCard).filter(Boolean) : null,
    hand: asArray(block.hand).map(normalizeCombatCard).filter(Boolean),
    enemies: asArray(block.enemies)
      .filter((e) => e && typeof e.id === "string")
      .map((e, index) => ({
        index: Number.isFinite(e.index) ? e.index : index,
        // Мод ≥ 0.3.6: экранная x врага — «левый/правый» в плане; null — порядок по index.
        x: Number.isFinite(e.x) ? e.x : null,
        id: e.id,
        name: titleFromGameId(e.id),
        localizedName: typeof e.name === "string" ? e.name : null,
        hp: intOrNull(e.hp),
        maxHp: intOrNull(e.maxHp),
        block: intOrNull(e.block) ?? 0,
        hittable: e.hittable !== false,
        move: typeof e.move === "string" ? e.move : null,
        powers: normalizePowers(e.powers),
        intents: normalizeIntents(e.intents),
        // Мод ≥ 0.3.5: возможные ходы врага после текущего (certain — ход один и известен);
        // null — старый мод.
        followUp: Array.isArray(e.followUp)
          ? e.followUp
            .filter((m) => m && typeof m === "object")
            .map((m) => ({
              move: typeof m.move === "string" ? m.move : null,
              certain: m.certain === true,
              intents: normalizeIntents(m.intents)
            }))
          : null,
        // Мод ≥ 0.3.15: автомат ходов врага (текущее состояние, лог ходов, поля монстра) — прогноз
        // на несколько ходов (enemy-script.js); null — старый мод.
        script: normalizeScript(e.script)
      }))
  };
}

function normalizeScript(s) {
  if (!s || typeof s !== "object" || typeof s.state !== "string") return null;
  const fields = {};
  if (s.fields && typeof s.fields === "object") {
    for (const [k, v] of Object.entries(s.fields)) {
      if (typeof v === "boolean" || Number.isFinite(v)) fields[k] = v;
    }
  }
  return {
    state: s.state,
    followId: typeof s.followId === "string" ? s.followId : null,
    mustPerformOnce: s.mustPerformOnce === true,
    performedFirst: typeof s.performedFirst === "boolean" ? s.performedFirst : null,
    log: Array.isArray(s.log) ? s.log.filter((x) => typeof x === "string") : [],
    slot: typeof s.slot === "string" ? s.slot : null,
    fields
  };
}

// Чистая функция: сырой снимок → результат с status:
//   "ok" — валидный и свежий; "stale" — валидный, но старый; "invalid" — схема не та.
function interpretSnapshot(snap, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : DEFAULT_MAX_AGE_MS;
  const validation = validateSnapshot(snap);
  if (!validation.ok) {
    return { status: "invalid", errors: validation.errors, schema: snap?.schema || null };
  }
  const ageMs = snapshotAgeMs(snap, now);
  const base = {
    source: "mod",
    schema: snap.schema,
    ts: snap.ts,
    seq: finiteOrNull(snap.seq),
    ageMs,
    screenType: snap.screenType,
    screen: snap.screen || null,
    inRun: snap.inRun === true,
    mod: snap.mod || null,
    debug: asArray(snap.debug).map(String)
  };
  // Будущий ts (часы сдвинулись) терпим в пределах окна, но не дальше.
  if (ageMs > maxAgeMs || ageMs < -maxAgeMs) {
    return { ...base, status: "stale", errors: [`snapshot age ${ageMs} ms exceeds ${maxAgeMs} ms`] };
  }
  const state = normalizeRun(snap.run);
  const offer = normalizeOffer(snap);
  const combat = snap.screenType === "combat" || snap.screenType === "combat_card_select" ? normalizeCombat(snap.combat) : null;
  const offered = offer && Array.isArray(offer.cards) ? offer.cards.map((card) => card.displayName) : [];
  return {
    ...base,
    status: "ok",
    errors: [],
    state,
    offer,
    combat,
    offered,
    offeredIds: offer && Array.isArray(offer.cards) ? offer.cards.map((card) => card.id) : [],
    canSkip: offer && typeof offer.canSkip === "boolean" ? offer.canSkip : null
  };
}

function readSnapshotFile(statePath) {
  let text;
  try {
    text = fs.readFileSync(statePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { status: "missing" };
    return { status: "invalid", errors: [`read failed: ${error.message}`] };
  }
  try {
    return { status: "read", snap: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { status: "invalid", errors: [`bad JSON: ${error.message}`] };
  }
}

// Прочитать живой файл мода. Всегда возвращает объект со status:
// "ok" | "missing" | "invalid" | "stale" и statePath.
function readModState(options = {}) {
  const statePath = resolveStatePath(options.path);
  const file = readSnapshotFile(statePath);
  if (file.status !== "read") return { ...file, errors: file.errors || [], statePath };
  return { ...interpretSnapshot(file.snap, options), statePath };
}

function isModStateUsable(mod) {
  return Boolean(mod && mod.status === "ok" && mod.inRun && mod.state);
}

// Наложить живой контекст мода на состояние из run-state + сейва. Мод свежее сейва
// (сейв пишется только между комнатами), поэтому его поля приоритетнее.
function mergeModState(runState = {}, mod) {
  if (!isModStateUsable(mod)) return runState;
  const live = {};
  for (const [key, value] of Object.entries(mod.state)) {
    if (value !== null && value !== undefined) live[key] = value;
  }
  return { ...runState, ...live, stateSource: "mod" };
}

function scoreOfferedCards(cards, state) {
  const inputs = cards.map((card) => scorableCard(card) || card.displayName || card.name);
  return scoreRewardCards(inputs, state);
}

// Что впереди по карте (для зелий в бою): в бою мод маршрут не пишет, поэтому запоминаем последнее
// «босс через N / элита через N» с экрана карты или отдыха и сдвигаем на пройденные этажи.
let routeMemo = null;

function bfsAhead(offer) {
  if (!offer?.current || !asArray(offer.nodes).length) return null;
  const key = (c) => `${c[0]},${c[1]}`;
  const byKey = new Map(offer.nodes.map((n) => [key([n.col, n.row]), n]));
  const dist = new Map([[key(offer.current), 0]]);
  const queue = [offer.current];
  let eliteIn = null;
  let bossIn = null;
  let restIn = null;
  while (queue.length) {
    const c = queue.shift();
    const d = dist.get(key(c));
    const node = byKey.get(key(c));
    if (d > 0 && node?.type === "Elite" && eliteIn === null) eliteIn = d;
    if (d > 0 && node?.type === "RestSite" && restIn === null) restIn = d;
    if (offer.bossPoint && key(c) === key(offer.bossPoint) && bossIn === null) bossIn = d;
    for (const child of asArray(node?.children)) {
      if (dist.has(key(child))) continue;
      dist.set(key(child), d + 1);
      queue.push(child);
    }
  }
  if (bossIn === null && Number.isFinite(offer.rows)) bossIn = Math.max(1, offer.rows - offer.current[1]);
  return { bossIn, eliteIn, restIn };
}

function rememberRoute(mod, state) {
  let ahead = null;
  if (mod.screenType === "rest" && mod.offer?.ahead) {
    const a = mod.offer.ahead;
    ahead = { bossIn: a.bossIn, eliteIn: a.eliteIn, restIn: a.restIn };
  }
  if (mod.screenType === "map" && mod.offer) ahead = bfsAhead(mod.offer);
  if (ahead) routeMemo = { ...ahead, act: state.act ?? null, floor: state.floor ?? null };
}

function routeAheadFor(state) {
  if (!routeMemo || routeMemo.act !== (state.act ?? null)) return null;
  const moved = Number.isFinite(state.floor) && Number.isFinite(routeMemo.floor) ? Math.max(0, state.floor - routeMemo.floor) : 0;
  const shift = (v) => (Number.isFinite(v) ? v - moved : null);
  const bossIn = shift(routeMemo.bossIn);
  const eliteIn = shift(routeMemo.eliteIn);
  // Ближайший костёр (для цены HP): пройден — о следующих ничего не знаем (restUnknown).
  const restIn = shift(routeMemo.restIn);
  return {
    bossIn: bossIn !== null && bossIn >= 0 ? bossIn : null,
    eliteIn: eliteIn !== null && eliteIn > 0 ? eliteIn : null,
    restIn: restIn !== null && restIn > 0 ? restIn : null,
    restUnknown: restIn !== null && restIn <= 0
  };
}

// Построить анализ в форме analyzeScreen() из снимка мода. Возвращает null, если по этому
// экрану мод не даёт готового совета (тогда main.js идёт по OCR-пути).
function buildModAnalysis(mod, runState = {}) {
  if (!isModStateUsable(mod) || !MOD_ADVICE_SCREENS.has(mod.screenType)) return null;
  const offer = mod.offer || {};
  const state = mergeModState(runState, mod);
  rememberRoute(mod, state);
  let advice;
  let detected = [];
  let detectedEvent = null;

  let potionNotes = null;
  if (mod.screenType === "crystal_sphere") {
    // Мини-игра Crystal Sphere (мод ≥ 0.3.5): куда ставить предсказание.
    if (!mod.offer) return null;
    advice = adviseCrystalSphere(mod.offer);
  } else if (mod.screenType === "map") {
    // Старый мод (до 0.3.4) графа не пишет: строка состояния (ручной OCR-совет — запасной путь).
    if (!mod.offer || !mod.offer.nodes.length) return null;
    advice = adviseRoute(mod.offer, state);
    if (!advice) return null;
  } else if (mod.screenType === "rest") {
    // Старый мод (до 0.3.3) блока rest не пишет: строка состояния с правилом по HP.
    if (!mod.offer) return null;
    advice = adviseRest(mod.offer, state);
  } else if (mod.screenType === "rewards") {
    if (!mod.offer) return null;
    advice = adviseRewards(mod.offer, state);
    // На экране нет зелий — совета нет, строка состояния («открой награду картой…»).
    if (!advice) return null;
  } else if (mod.screenType === "combat") {
    // Схема 0.2 или бой ещё не начался — блока combat нет: совета нет (строка состояния / OCR).
    if (!mod.combat) return null;
    advice = adviseModCombat(mod.combat, { ...state, routeAhead: state.routeAhead || routeAheadFor(state) });
    // Пометки «когда уместно» по зельям игрока — отдельным полем payload (battle.js и
    // mod-combat.js не меняются; HUD может показать их позже).
    potionNotes = potionCombatNotes(mod.combat, state);
    detected = mod.combat.enemies.map((enemy, index) => ({
      id: enemy.id,
      name: enemy.name,
      type: "Enemy",
      class: null,
      confidence: 100,
      source: "mod",
      slotIndex: index,
      matchedText: null
    }));
  } else if (mod.screenType === "combat_card_select") {
    // Выбор карт в бою (мод ≥ 0.3.14): без боя или без карт — совета нет (ничего не выдумываем).
    if (!mod.combat || !asArray(offer.cards).length) return null;
    advice = adviseCombatSelect(mod.combat, offer, { ...state, routeAhead: state.routeAhead || routeAheadFor(state) });
    if (!advice) return null;
    detected = asArray(offer.cards).map((card, index) => ({
      id: card.id,
      name: card.displayName,
      type: card.type,
      class: null,
      confidence: 100,
      source: "mod",
      slotIndex: index,
      matchedText: null
    }));
  } else if (mod.screenType === "card_reward" || mod.screenType === "card_choice") {
    const cards = asArray(offer.cards);
    if (!cards.length) return null;
    advice = scoreOfferedCards(cards, state);
    if (offer.canSkip === false && !advice.pick && advice.ranked?.length) {
      // Пропуск невозможен: берём лучшую карту, даже если она ниже порога.
      const best = advice.ranked[0];
      advice = {
        ...advice,
        pick: best.card.name,
        recommendation: tr("reward.take", { card: best.card.name }),
        skipReasons: [],
        forcedPick: true
      };
    }
    detected = cards.map((card, index) => ({
      id: card.id,
      name: card.displayName,
      type: card.type,
      class: cardFromDb(card.id, card.name)?.class || null,
      confidence: 100,
      source: "mod",
      slotIndex: index,
      matchedText: null
    }));
  } else if (mod.screenType === "relic_choice") {
    const relics = asArray(offer.relics);
    if (!relics.length) return null;
    advice = scoreRelicChoice(relics.map((relic) => ({ id: relic.id, name: relic.name })), state);
    detected = relics.map((relic, index) => ({
      id: relic.id,
      name: relic.name,
      type: "Relic",
      class: null,
      confidence: 100,
      source: "mod",
      slotIndex: index,
      matchedText: null
    }));
  } else if (mod.screenType === "deck_select") {
    const cards = asArray(offer.cards);
    if (!cards.length) return null;
    advice = adviseDeckSelect(offer, state);
    if (!advice) return null;
    detected = cards.map((card, index) => ({
      id: card.id,
      name: card.displayName,
      type: card.type,
      class: null,
      confidence: 100,
      source: "mod",
      slotIndex: index,
      matchedText: null
    }));
  } else if (mod.screenType === "shop") {
    const cards = asArray(offer.cards).map((card) => ({ ...card, dbCard: scorableCard(card) }));
    const relics = asArray(offer.relics);
    const potions = asArray(offer.potions);
    if (!cards.length && !relics.length && !potions.length && !offer.cardRemoval) return null;
    advice = adviseShop({ ...offer, cards }, state);
    detected = [
      ...cards.map((card) => ({ id: card.id, name: card.displayName, type: card.type, cost: card.cost })),
      ...relics.map((relic) => ({ id: relic.id, name: relic.name, type: "Relic", cost: relic.cost })),
      ...potions.map((potion) => ({ id: potion.id, name: potion.name, type: "Potion", cost: potion.cost }))
    ].map((item, index) => ({ ...item, class: null, confidence: 100, source: "mod", slotIndex: index, matchedText: null }));
  } else {
    if (!offer.id || !asArray(offer.options).length) return null;
    const record = findEventById(offer.id);
    advice = adviseModEvent(offer, state, record);
    detectedEvent = {
      id: offer.id,
      title: record?.title || offer.name,
      localizedName: offer.localizedName,
      source: record ? record.source : "mod",
      confidence: 100
    };
  }

  return {
    screenType: mod.screenType === "card_choice" ? "card_reward" : mod.screenType,
    modScreenType: mod.screenType,
    source: "mod",
    confidence: 100,
    advice,
    detectedCards: detected,
    detectedEvent,
    observed: {
      hp: state.hp ?? null,
      maxHp: state.maxHp ?? null,
      gold: state.gold ?? null,
      floor: state.floor ?? null
    },
    canSkip: offer.canSkip ?? null,
    // Бой: структурные поля плана для отрисовки (те же, что advice.plan; см. mod-combat.js).
    combat: mod.screenType === "combat" ? advice.plan || null : null,
    // Бой: [{ id, name, kind, note, useNow }] — когда какое зелье уместно (potion-advice.js).
    potionNotes,
    modBridge: {
      schema: mod.schema,
      ts: mod.ts,
      ageMs: mod.ageMs,
      screen: mod.screen,
      offerSource: offer.source || offer.room || null
    },
    ocrText: "",
    ocrLines: [],
    rewardOcr: null,
    imagePath: null,
    analyzedAt: new Date().toISOString()
  };
}

module.exports = {
  DEFAULT_MAX_AGE_MS,
  DEFAULT_STATE_PATHS,
  MOD_ADVICE_SCREENS,
  buildModAnalysis,
  interpretSnapshot,
  isModStateUsable,
  mergeModState,
  readModState,
  resolveStatePath,
  snapshotAgeMs,
  validateSnapshot
};
