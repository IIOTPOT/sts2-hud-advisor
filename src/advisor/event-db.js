const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-events-db.json");
const CURATED_PATH = path.join(PROJECT_ROOT, "data", "events.json");

function readJson(filePath) {
  return readJsonSafe(filePath, { fallback: null, label: "event-db", once: true });
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

let cachedEvents = null;
let cachedMtime = 0;

function getMtime() {
  try {
    const generated = fs.statSync(GENERATED_PATH).mtimeMs;
    const curated = fs.statSync(CURATED_PATH).mtimeMs;
    return Math.max(generated, curated);
  } catch { return 0; }
}

function loadEvents() {
  const generated = readJson(GENERATED_PATH);
  const generatedEvents = (generated?.events || []).map((e) => ({
    id: e.id,
    key: e.key,
    title: e.name,
    description: e.description || "",
    tags: e.tags || [],
    aliases: [normalizeName(e.name)],
    strategy: null,
    source: "generated"
  }));

  const curated = readJson(CURATED_PATH);
  const curatedEvents = (curated || []).map((e) => ({
    ...e,
    aliases: (e.aliases || []).map(normalizeName),
    source: "curated"
  }));

  const merged = new Map();
  for (const event of generatedEvents) {
    merged.set(event.id, event);
  }
  for (const event of curatedEvents) {
    const key = event.id || normalizeName(event.title);
    if (key) merged.set(key, { ...merged.get(key), ...event, source: "curated" });
  }

  return [...merged.values()];
}

function getAllEvents() {
  const mtime = getMtime();
  if (!cachedEvents || mtime > cachedMtime) {
    cachedEvents = loadEvents();
    cachedMtime = mtime;
  }
  return cachedEvents;
}

function findEventByTitle(title) {
  const key = normalizeName(title);
  return getAllEvents().find((e) =>
    e.aliases?.some((a) => normalizeName(a) === key) || normalizeName(e.title) === key
  ) || null;
}

// findEventById — точный поиск по id игры ("EVENT.CRYSTAL_SPHERE" или "CRYSTAL_SPHERE"),
// без нечёткого сопоставления: для снимка мода. Курированная запись (data/events.json,
// без id) присоединяется по точному названию сгенерированной записи.
function findEventById(id) {
  const raw = String(id || "").trim();
  if (!raw) return null;
  const fullId = raw.startsWith("EVENT.") ? raw : `EVENT.${raw}`;
  const events = getAllEvents();
  const generated = events.find((e) => e.id === fullId) || null;
  if (!generated) return null;
  const titleKey = normalizeName(generated.title);
  const curated = events.find((e) => e.source === "curated" && e !== generated && normalizeName(e.title) === titleKey);
  return curated ? { ...generated, ...curated, id: generated.id, key: generated.key } : generated;
}

function invalidateEventCache() {
  cachedEvents = null;
  cachedMtime = 0;
}

module.exports = {
  getAllEvents,
  findEventById,
  findEventByTitle,
  invalidateEventCache
};
