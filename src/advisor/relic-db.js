const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-relics-db.json");

function readJson(filePath) {
  return readJsonSafe(filePath, { fallback: null, label: "relic-db", once: true });
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

let cachedRelics = null;
let cachedMtime = 0;

function getMtime() {
  try { return fs.statSync(GENERATED_PATH).mtimeMs; } catch { return 0; }
}

function loadRelics() {
  const db = readJson(GENERATED_PATH);
  return (db?.relics || []).map((r) => ({ ...r, _key: normalizeName(r.name) }));
}

function getAllRelics() {
  const mtime = getMtime();
  if (!cachedRelics || mtime > cachedMtime) {
    cachedRelics = loadRelics();
    cachedMtime = mtime;
  }
  return cachedRelics;
}

function findRelicByName(name) {
  const key = normalizeName(name);
  return getAllRelics().find((r) => r._key === key) || null;
}

function getRelicTags(name) {
  const relic = findRelicByName(name);
  return relic?.tags || null;
}

function getRelicNames() {
  return getAllRelics().map((r) => r.name);
}

function invalidateRelicCache() {
  cachedRelics = null;
  cachedMtime = 0;
}

module.exports = {
  getAllRelics,
  findRelicByName,
  getRelicTags,
  getRelicNames,
  invalidateRelicCache
};
