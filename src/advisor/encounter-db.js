const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-encounters-db.json");

function readJson(filePath) {
  return readJsonSafe(filePath, { fallback: null, label: "encounter-db", once: true });
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

let cachedEncounters = null;
let cachedMtime = 0;

function getMtime() {
  try { return fs.statSync(GENERATED_PATH).mtimeMs; } catch { return 0; }
}

function loadEncounters() {
  const db = readJson(GENERATED_PATH);
  const encounters = db?.encounters || [];
  return encounters.map((e) => ({
    ...e,
    _key: normalizeName(e.name),
    _monsterKeys: (e.monsters || []).map(normalizeName)
  }));
}

function getAllEncounters() {
  const mtime = getMtime();
  if (!cachedEncounters || mtime > cachedMtime) {
    cachedEncounters = loadEncounters();
    cachedMtime = mtime;
  }
  return cachedEncounters;
}

function findEncounterByName(name) {
  const key = normalizeName(name);
  if (!key) return null;
  return getAllEncounters().find((e) => e._key === key) || null;
}

// findEncounterByMonsterNames — сопоставляет ростер (массив имён монстров) с
// энкаунтером по НОРМАЛИЗОВАННОМУ множеству имён. Первый проход — точное
// равенство множеств; второй — первый энкаунтер-надмножество (содержит все имена
// ростера). Любой не-массив / пустой / неизвестный ростер -> null. Throw-free.
function findEncounterByMonsterNames(roster) {
  if (!Array.isArray(roster)) return null;
  const rosterKeys = roster.map(normalizeName).filter(Boolean);
  if (!rosterKeys.length) return null;
  const rosterSet = new Set(rosterKeys);

  const encounters = getAllEncounters();

  // Первый проход: точное равенство множеств (тот же размер + каждый ключ присутствует).
  for (const enc of encounters) {
    const encKeys = enc._monsterKeys || [];
    if (encKeys.length !== rosterSet.size) continue;
    const encSet = new Set(encKeys);
    if (encSet.size !== rosterSet.size) continue;
    let equal = true;
    for (const key of rosterSet) {
      if (!encSet.has(key)) { equal = false; break; }
    }
    if (equal) return enc;
  }

  // Второй проход: первый энкаунтер, чьё множество монстров содержит весь ростер.
  for (const enc of encounters) {
    const encSet = new Set(enc._monsterKeys || []);
    let superset = true;
    for (const key of rosterSet) {
      if (!encSet.has(key)) { superset = false; break; }
    }
    if (superset) return enc;
  }

  return null;
}

function invalidateEncounterCache() {
  cachedEncounters = null;
  cachedMtime = 0;
}

module.exports = {
  getAllEncounters,
  findEncounterByName,
  findEncounterByMonsterNames,
  invalidateEncounterCache
};
