// Ценность вариантов событий и Древних по забегам Spire Codex (data/event-options.json,
// строит scripts/analyze-event-options.js) и выводы гайдов (data/event-guides.json).
// Число — на сколько п.п. вариант меняет шанс победы против среднего выбора той же страницы.

const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const DATA_PATH = path.resolve(__dirname, "..", "..", "data", "event-options.json");
const GUIDES_PATH = path.resolve(__dirname, "..", "..", "data", "event-guides.json");

let cached = null;

function load() {
  if (!cached) {
    cached = {
      data: readJsonSafe(DATA_PATH, { fallback: null, label: "event-options", once: true }) || { pages: {}, characters: [], curses: { price: {} } },
      guides: readJsonSafe(GUIDES_PATH, { fallback: null, label: "event-options", once: true }) || { picks: {}, sources: {}, neow: {} }
    };
  }
  return cached;
}

function invalidateEventOptionsCache() {
  cached = null;
}

function bare(id) {
  return String(id || "").replace(/^[A-Z]+\./, "").toUpperCase();
}

// "BRAIN_LEECH.pages.INITIAL.options.RIP" → { page: "INITIAL", option: "RIP" }
function parseOptionKey(key) {
  const m = String(key || "").match(/\.pages\.(.+)\.options\.(.+)$/);
  return m ? { page: m[1], option: m[2] } : { page: null, option: String(key || "").split(".").pop() };
}

function optionKey(option) {
  return option.relic?.id ? bare(option.relic.id) : parseOptionKey(option.key).option;
}

// Страница события: у Древних одна; у цепочек выход записан под ключом другой страницы,
// поэтому берём страницу, где знакомо больше всего вариантов с экрана.
function findPage(eventId, options) {
  const { data } = load();
  const event = bare(eventId);
  const keys = options.map(optionKey);
  const named = new Set(options.map((o) => parseOptionKey(o.key).page).filter(Boolean));
  let best = null;
  for (const [id, page] of Object.entries(data.pages)) {
    if (!id.startsWith(`${event}|`)) continue;
    const hits = keys.filter((key) => page.options[key]).length;
    if (!hits) continue;
    const name = id.slice(event.length + 1);
    const rank = hits + (named.has(name) ? 0.5 : 0) + (name !== "INITIAL" ? 0.1 : 0);
    if (!best || rank > best.rank) best = { id, page, rank };
  }
  return best;
}

function guidePicks(pageId) {
  const { guides } = load();
  return Object.entries(guides.picks[pageId] || {}).map(([source, option]) => ({ source, option, ...guides.sources[source] }));
}

module.exports = { bare, findPage, guidePicks, invalidateEventOptionsCache, load, optionKey, parseOptionKey };
