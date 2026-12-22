// Названия на языке игры для подписи английских имён в HUD: «Mangle (перевод)».
// Английские названия по id — data/localized-names.json (scripts/extract-localized-names.js).
// Переводы принадлежат игре, в репозитории их нет: data/local/names.<язык>.json собирает
// npm run data:local (см. local-data.js). Язык — из settings.save игры (только чтение); нет файла,
// языка или перевода — подписи нет (остаётся английское имя).
//
// localNamesFor(payload) → { "Mangle": "перевод", … } только для имён, встречающихся в payload:
// по id у сущностей на экране (ranked[].card.id, detectedCards[].id, plan.incomingBy[].id …) и,
// для свободного текста причин и планов, по известным английским названиям целыми словами.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { localDataDir, localNames } = require("./local-data");

const DATA_PATH = path.resolve(__dirname, "..", "..", "data", "localized-names.json");
// Порядок важен при совпадении английских имён в разных разделах.
const KINDS = ["cards", "relics", "potions", "monsters", "events", "ancients", "powers", "moves", "enchantments", "encounters", "characters"];
// Слишком общие слова — не подписываем при поиске по тексту (по id — подписываем).
const TEXT_STOP = new Set(["strength", "dexterity", "block", "energy", "gold", "vulnerable", "weak", "frail", "proceed", "locked", "nothing", "attack", "skill", "power", "curse", "status"]);

let cache = null;
let languageCache = { value: null, at: 0 };

function loadData(dataPath = DATA_PATH) {
  if (cache && cache.path === dataPath) return cache.data;
  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  } catch {
    data = { languages: {} };
  }
  cache = { path: dataPath, data, indexes: new Map() };
  return data;
}

// Английские названия по ключу без префикса: STRIKE_IRONCLAD → «Strike». Один ключ в разных
// разделах — берётся первый раздел из списка.
const TITLE_KINDS = ["cards", "relics", "potions", "powers", "enchantments", "characters", "events", "ancients"];

function englishTitles(dataPath) {
  const eng = loadData(dataPath).languages?.eng || {};
  const titles = new Map();
  for (const kind of TITLE_KINDS) {
    for (const [key, title] of Object.entries(eng[kind] || {})) if (!titles.has(key)) titles.set(key, title);
  }
  return titles;
}

// Язык игры: самый свежий settings.save (steam/<id>/ или default/<n>/), поле "language".
function detectGameLanguage(options = {}) {
  const now = Date.now();
  if (!options.noCache && languageCache.value && now - languageCache.at < 60000) return languageCache.value;
  const root = options.root || path.join(os.homedir(), "Library", "Application Support", "SlayTheSpire2");
  let best = null;
  for (const group of ["steam", "default"]) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(path.join(root, group));
    } catch {
      continue;
    }
    for (const dir of dirs) {
      const file = path.join(root, group, dir, "settings.save");
      try {
        const stat = fs.statSync(file);
        if (!best || stat.mtimeMs > best.mtime) best = { file, mtime: stat.mtimeMs };
      } catch {
        // Нет файла — дальше.
      }
    }
  }
  let lang = "eng";
  if (best) {
    try {
      const match = fs.readFileSync(best.file, "utf8").match(/"language"\s*:\s*"([a-z]{2,4})"/);
      if (match) lang = match[1];
    } catch {
      // Не прочитали — английский.
    }
  }
  languageCache = { value: lang, at: now };
  return lang;
}

function normalizeName(name) {
  return String(name || "").replace(/\+\d*$/, "").trim().toLowerCase();
}

// Индекс для языка: английское имя → { kind, id }, и id-таблицы.
function indexFor(lang, dataPath) {
  const data = loadData(dataPath);
  const key = `${lang}|${localDataDir()}`;
  if (cache.indexes.has(key)) return cache.indexes.get(key);
  const eng = data.languages?.eng || {};
  const local = data.languages?.[lang] || localNames(lang);
  const byEnglish = new Map();
  for (const kind of KINDS) {
    for (const [id, title] of Object.entries(eng[kind] || {})) {
      const norm = normalizeName(title);
      if (!norm || byEnglish.has(norm)) continue;
      byEnglish.set(norm, { kind, id, title });
    }
  }
  // Регулярка по всем английским именам (длинные раньше), целыми словами, с «+» апгрейда.
  const names = [...byEnglish.values()]
    .map((v) => v.title)
    .filter((t) => t.length >= 3 && !TEXT_STOP.has(t.toLowerCase()))
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = names.length ? new RegExp(`(?<![A-Za-z])(${names.join("|")})(?![A-Za-z])`, "g") : null;
  const index = { eng, local, byEnglish, regex };
  cache.indexes.set(key, index);
  return index;
}

function stripGamePrefix(id) {
  // Мод отдаёт id вида CARD.MANGLE / RELIC.ANCHOR / MONSTER.KIN_PRIEST.
  return String(id || "").replace(/^[A-Z]+\./, "");
}

// Перевод по id (с префиксом мода или без) или по английскому имени. null — перевода нет.
function translate(nameOrId, options = {}) {
  const lang = options.lang || detectGameLanguage();
  if (!lang || lang === "eng") return null;
  const index = indexFor(lang, options.dataPath);
  if (!index.local) return null;
  const tryId = (id, kind) => {
    const bare = stripGamePrefix(id);
    const kinds = kind ? [kind] : KINDS;
    for (const k of kinds) {
      const value = index.local[k]?.[bare];
      if (value) return value;
    }
    return null;
  };
  if (options.id) {
    const byId = tryId(options.id, options.kind);
    if (byId) return byId;
  }
  const hit = index.byEnglish.get(normalizeName(nameOrId));
  if (!hit) return null;
  return index.local[hit.kind]?.[hit.id] || null;
}

function kindFromId(id) {
  const prefix = String(id || "").split(".")[0];
  return { CARD: "cards", RELIC: "relics", POTION: "potions", MONSTER: "monsters", EVENT: "events", POWER: "powers", ENCHANTMENT: "enchantments" }[prefix] || null;
}

// Тексты payload'а, в которых бывают имена (без глубокого обхода всего объекта).
function collectTexts(payload) {
  const advice = payload.advice || {};
  const texts = [advice.recommendation, advice.detail, advice.alternative];
  for (const r of Array.isArray(advice.reasons) ? advice.reasons : []) texts.push(r);
  for (const r of Array.isArray(advice.skipReasons) ? advice.skipReasons : []) texts.push(r);
  for (const entry of Array.isArray(advice.ranked) ? advice.ranked : []) {
    for (const r of Array.isArray(entry?.reasons) ? entry.reasons : []) texts.push(r);
  }
  for (const step of Array.isArray(advice.plan?.steps) ? advice.plan.steps : []) texts.push(step?.card, step?.target);
  for (const entry of Array.isArray(advice.ranked) ? advice.ranked : []) texts.push(entry?.name, entry?.card?.name);
  for (const note of Array.isArray(payload.potionNotes) ? payload.potionNotes : []) texts.push(note?.name, note?.note);
  return texts.filter((t) => typeof t === "string" && t);
}

// Пары «английское имя → перевод» с id: сущности на экране и цели плана.
function collectEntities(payload) {
  const advice = payload.advice || {};
  const out = [];
  for (const entry of Array.isArray(advice.ranked) ? advice.ranked : []) {
    const name = entry?.card?.name || entry?.name || entry?.relic?.name;
    const id = entry?.card?.id || entry?.id || entry?.relic?.id;
    const kind = entry?.card ? "cards" : entry?.kind === "relic" || entry?.relic ? "relics" : entry?.kind === "potion" ? "potions" : null;
    if (name) out.push({ name, id, kind: kind || kindFromId(id) });
  }
  for (const card of Array.isArray(payload.detectedCards) ? payload.detectedCards : []) {
    if (card?.name) out.push({ name: card.name, id: card.id, kind: kindFromId(card.id) });
  }
  for (const enemy of Array.isArray(advice.plan?.incomingBy) ? advice.plan.incomingBy : []) {
    if (enemy?.name) out.push({ name: enemy.name, id: enemy.id, kind: "monsters" });
  }
  for (const option of Array.isArray(advice.options) ? advice.options : []) {
    if (option?.relic?.name) out.push({ name: option.relic.name, id: option.relic.id, kind: "relics" });
  }
  return out;
}

function localNamesFor(payload, options = {}) {
  if (!payload || typeof payload !== "object") return {};
  const lang = options.lang || detectGameLanguage();
  if (!lang || lang === "eng") return {};
  const index = indexFor(lang, options.dataPath);
  if (!index.local) return {};
  const map = {};
  const add = (name, translated) => {
    const base = String(name || "").replace(/\+\d*$/, "").trim();
    // «удаление Strike» — составная подпись: имя внутри найдёт поиск по тексту.
    if (!base || /[А-Яа-яЁё]/.test(base) || !translated || translated.toLowerCase() === base.toLowerCase()) return;
    map[base] ||= translated;
  };
  for (const entity of collectEntities(payload)) {
    add(entity.name, translate(entity.name, { lang, id: entity.id, kind: entity.kind, dataPath: options.dataPath }));
  }
  if (index.regex) {
    for (const text of collectTexts(payload)) {
      for (const match of text.matchAll(index.regex)) {
        if (map[match[1]]) continue;
        add(match[1], translate(match[1], { lang, dataPath: options.dataPath }));
      }
    }
  }
  return map;
}

// Для main.js: копия payload'а с подписями (исходный объект не меняется).
function withLocalNames(payload, options = {}) {
  if (!payload || typeof payload !== "object") return payload;
  try {
    const lang = options.lang || detectGameLanguage();
    return { ...payload, gameLanguage: lang, localNames: localNamesFor(payload, { ...options, lang }) };
  } catch {
    return payload;
  }
}

// Английское название из локализации игры (по id мода) или null.
function englishTitle(id, kind = kindFromId(id)) {
  return loadData().languages?.eng?.[kind]?.[stripGamePrefix(id)] || null;
}

module.exports = {
  englishTitle,
  englishTitles,
  detectGameLanguage,
  localNamesFor,
  translate,
  withLocalNames
};
