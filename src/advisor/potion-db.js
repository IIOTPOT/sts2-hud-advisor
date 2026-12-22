const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-potions-db.json");

function readJson(filePath) {
  return readJsonSafe(filePath, { fallback: null, label: "potion-db", once: true });
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

let cachedPotions = null;
let cachedMtime = 0;

function getMtime() {
  try { return fs.statSync(GENERATED_PATH).mtimeMs; } catch { return 0; }
}

function loadPotions() {
  const db = readJson(GENERATED_PATH);
  return (db?.potions || []).map((p) => ({ ...p, _key: normalizeName(p.name) }));
}

function getAllPotions() {
  const mtime = getMtime();
  if (!cachedPotions || mtime > cachedMtime) {
    cachedPotions = loadPotions();
    cachedMtime = mtime;
  }
  return cachedPotions;
}

function findPotionByName(name) {
  const key = normalizeName(name);
  return getAllPotions().find((p) => p._key === key) || null;
}

function getPotionTags(name) {
  const potion = findPotionByName(name);
  return potion?.tags || null;
}

function invalidatePotionCache() {
  cachedPotions = null;
  cachedMtime = 0;
}

module.exports = {
  getAllPotions,
  findPotionByName,
  getPotionTags,
  invalidatePotionCache
};
