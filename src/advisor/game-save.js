const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");
const { englishTitles } = require("./localized-names");
const { STEAM_APP_ID, gameDataDirs, steamRoots } = require("./platform-paths");

function readJson(filePath) {
  return readJsonSafe(filePath, { fallback: null, label: "game-save", once: true });
}

const ENGLISH_TITLES = englishTitles();

function safeReadDir(dirPath, options = {}) {
  try {
    return fs.readdirSync(dirPath, options);
  } catch (_error) {
    return [];
  }
}

function safeStat(filePath) {
  try {
    return fs.statSync(filePath);
  } catch (_error) {
    return null;
  }
}

function titleCase(value) {
  return String(value || "")
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function keyFromGameId(id) {
  return String(id || "").replace(/^(CARD|RELIC|POTION|CHARACTER|MONSTER|ENCOUNTER|EVENT)\./, "");
}

function titleFromGameId(id) {
  const key = keyFromGameId(id);
  return ENGLISH_TITLES.get(key) || titleCase(key);
}

function normalizeNumber(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function formatCardName(card = {}) {
  const name = titleFromGameId(card.id);
  const upgradeLevel = Math.max(0, normalizeNumber(card.current_upgrade_level) || 0);
  return upgradeLevel > 0 ? `${name}${"+".repeat(upgradeLevel)}` : name;
}

function characterNameFromId(id) {
  return titleCase(keyFromGameId(id)).replace(/^The\s+/i, "");
}

// [{ act, index, type, damage }] — бои (обычный, элита, босс, бой на «?») из map_point_history;
// index — номер точки в истории акта (Ancient = 0), как в data/route-stats.json.
function fightHistoryFromSave(save = {}) {
  const fights = [];
  const history = Array.isArray(save.map_point_history) ? save.map_point_history : [];
  history.forEach((points, actIndex) => {
    (Array.isArray(points) ? points : []).forEach((point, index) => {
      const roomType = Array.isArray(point?.rooms) ? point.rooms[0]?.room_type : null;
      const kind = point?.map_point_type === "unknown" ? (roomType === "monster" ? "unknown_monster" : null) : point?.map_point_type;
      if (!["monster", "elite", "boss", "unknown_monster"].includes(kind)) return;
      const stats = Array.isArray(point.player_stats) ? point.player_stats[0] : null;
      const damage = normalizeNumber(stats?.damage_taken);
      if (damage === null) return;
      fights.push({ act: actIndex + 1, index, type: kind, damage });
    });
  });
  return fights;
}

function parseGameSaveState(save = {}) {
  const player = Array.isArray(save.players) ? save.players[0] || {} : {};
  const visitedMapCoords = Array.isArray(save.visited_map_coords) ? save.visited_map_coords : [];
  const currentActIndex = normalizeNumber(save.current_act_index);
  const saveTime = normalizeNumber(save.save_time);
  const deckCards = Array.isArray(player.deck) ? player.deck : [];
  const relics = Array.isArray(player.relics) ? player.relics : [];
  const potions = Array.isArray(player.potions) ? player.potions : [];

  return {
    character: characterNameFromId(player.character_id),
    characterId: player.character_id || null,
    act: currentActIndex === null ? null : currentActIndex + 1,
    floor: visitedMapCoords.length || null,
    hp: normalizeNumber(player.current_hp),
    maxHp: normalizeNumber(player.max_hp),
    gold: normalizeNumber(player.gold),
    maxEnergy: normalizeNumber(player.max_energy),
    deck: deckCards.map(formatCardName),
    deckIds: deckCards.map((card) => card.id).filter(Boolean),
    relics: relics.map((relic) => titleFromGameId(relic.id)),
    relicIds: relics.map((relic) => relic.id).filter(Boolean),
    potions: potions.map((potion) => titleFromGameId(potion.id)),
    potionIds: potions.map((potion) => potion.id).filter(Boolean),
    ascension: normalizeNumber(save.ascension),
    // Бои забега по истории этажей: сколько HP стоил каждый (для оценки силы колоды в совете по карте).
    fightHistory: fightHistoryFromSave(save),
    gameSave: {
      saveTime,
      savedAt: saveTime === null ? null : new Date(saveTime * 1000).toISOString(),
      runTime: normalizeNumber(save.run_time),
      schemaVersion: normalizeNumber(save.schema_version)
    }
  };
}

function addProfileCandidates(profileRoot, candidates) {
  for (const entry of safeReadDir(profileRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^profile\d+$/i.test(entry.name)) continue;
    const savePath = path.join(profileRoot, entry.name, "saves", "current_run.save");
    const stat = safeStat(savePath);
    if (stat?.isFile()) {
      candidates.push({
        path: savePath,
        mtimeMs: stat.mtimeMs,
        size: stat.size
      });
    }
  }
}

function listCurrentRunSaveCandidates(options = {}) {
  const where = options.homeDir ? { home: options.homeDir } : {};
  const candidates = [];

  for (const steamRoot of steamRoots(where)) {
    const steamUserdata = path.join(steamRoot, "userdata");
    for (const account of safeReadDir(steamUserdata, { withFileTypes: true })) {
      if (!account.isDirectory()) continue;
      addProfileCandidates(path.join(steamUserdata, account.name, STEAM_APP_ID, "remote"), candidates);
    }
  }

  for (const gameSupport of gameDataDirs(where)) addGameDataCandidates(gameSupport, candidates);

  return candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function addGameDataCandidates(gameSupport, candidates) {
  const gameSupportSteam = path.join(gameSupport, "steam");
  for (const steamId of safeReadDir(gameSupportSteam, { withFileTypes: true })) {
    if (!steamId.isDirectory()) continue;
    addProfileCandidates(path.join(gameSupportSteam, steamId.name), candidates);
    // С включёнными модами игра пишет сейвы в отдельный каталог <steamId>/modded/profileN
    // (UserDataPathProvider.GetAccountDir). Кандидаты сортируются по mtime ниже.
    addProfileCandidates(path.join(gameSupportSteam, steamId.name, "modded"), candidates);
  }

  const gameSupportDefault = path.join(gameSupport, "default");
  for (const profileGroup of safeReadDir(gameSupportDefault, { withFileTypes: true })) {
    if (!profileGroup.isDirectory()) continue;
    addProfileCandidates(path.join(gameSupportDefault, profileGroup.name), candidates);
  }
}

function readLatestGameSaveState(options = {}) {
  const candidates = options.candidates || listCurrentRunSaveCandidates(options);
  for (const candidate of candidates) {
    const save = readJson(candidate.path);
    // Keep looking; stale cloud entries can be partially written (readJson now
    // returns null on corrupt instead of throwing — skip explicitly, Pitfall 2).
    if (!save) continue;
    return {
      path: candidate.path,
      mtimeMs: candidate.mtimeMs,
      size: candidate.size,
      state: parseGameSaveState(save)
    };
  }
  return null;
}

function acceptedAfterGameSave(acceptedReward, gameSaveState) {
  const acceptedAt = Date.parse(acceptedReward?.acceptedAt || "");
  const savedAt = Date.parse(gameSaveState?.gameSave?.savedAt || "");
  return Number.isFinite(acceptedAt) && Number.isFinite(savedAt) && acceptedAt > savedAt;
}

function mergeRunStateWithGameSave(localState = {}, gameSaveState = null) {
  if (!gameSaveState) return localState;

  const acceptedRewards = Array.isArray(localState.acceptedRewards)
    ? localState.acceptedRewards
    : [];
  const deck = Array.isArray(gameSaveState.deck) ? [...gameSaveState.deck] : [];

  for (const reward of acceptedRewards) {
    if (!reward?.card || !acceptedAfterGameSave(reward, gameSaveState)) continue;
    if (!deck.includes(reward.card)) deck.push(reward.card);
  }

  return {
    ...localState,
    ...gameSaveState,
    deck,
    acceptedRewards,
    notes: Array.isArray(localState.notes) ? localState.notes : []
  };
}

module.exports = {
  STEAM_APP_ID,
  keyFromGameId,
  titleFromGameId,
  parseGameSaveState,
  listCurrentRunSaveCandidates,
  readLatestGameSaveState,
  mergeRunStateWithGameSave
};
