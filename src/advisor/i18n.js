// Тексты интерфейса на двух языках. Словарь — src/advisor/strings/<раздел>.js, ключ «раздел.имя»:
// { ru, en }. Подстановки в шаблоне: {имя}; слово по числу: {n#ход|хода|ходов} / {n#turn|turns}.
//
// Режим модуля: "en" (по умолчанию), "ru" или "both". HUD работает в "both": tr() отдаёт строку сразу с
// обоими переводами (в служебных символах Unicode), их можно склеивать обычными шаблонами, а нужный
// язык выбирает localize() перед отправкой в окно. Поэтому смена языка не пересчитывает совет.
// Всё, что режет строку, меряет её длину или меняет первую букву, — через each(): отдельно на язык.

const fs = require("node:fs");
const path = require("node:path");

const LANGUAGES = ["en", "ru"];
const DEFAULT_LANGUAGE = "en";
const OPEN = "\uE000";
const SEP = "\uE001";
const CLOSE = "\uE002";
const DUAL = /\uE000([^\uE000-\uE002]*)\uE001([^\uE000-\uE002]*)\uE002/g;

// Тексты написаны для macOS. На других системах — их клавиши и команда сборки мода, а где там иначе
// по сути (нет OCR), у строки есть отдельный вариант pc: { ru, en }.
function platformEntry(entry, platform = process.platform) {
  if (platform === "darwin") return entry;
  const adapt = (text) => text.replaceAll("Ctrl+Option", "Ctrl+Alt").replaceAll("./mod/build.sh", "npm run mod");
  const { ru, en } = entry.pc || entry;
  return { ru: adapt(ru), en: adapt(en) };
}

const STRINGS_DIR = path.join(__dirname, "strings");
const STRINGS = {};
for (const file of fs.readdirSync(STRINGS_DIR).filter((f) => f.endsWith(".js")).sort()) {
  const area = path.basename(file, ".js");
  for (const [name, entry] of Object.entries(require(path.join(STRINGS_DIR, file)))) STRINGS[`${area}.${name}`] = platformEntry(entry);
}

let mode = DEFAULT_LANGUAGE;
const compiled = new Map();
// Строки без подстановок — готовыми (их берут в горячем цикле расчёта хода).
const plainCache = { en: new Map(), ru: new Map(), both: new Map() };

function setLanguage(next) {
  if (next !== "both" && !LANGUAGES.includes(next)) throw new Error(`i18n: unknown language ${next}`);
  mode = next;
}

function getLanguage() {
  return mode;
}

function withLanguage(lang, fn) {
  const before = mode;
  setLanguage(lang);
  try {
    return fn();
  } finally {
    mode = before;
  }
}

function pluralForm(n, forms, lang) {
  const abs = Math.abs(Number(n));
  if (lang === "en") return abs === 1 ? forms[0] : forms[1];
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2] ?? forms[1];
}

// Шаблон → чередование текста и подстановок: [текст, {name, forms}, текст, …].
function compile(pattern) {
  let parts = compiled.get(pattern);
  if (!parts) {
    parts = [];
    let last = 0;
    for (const m of pattern.matchAll(/\{([A-Za-z0-9]+)(?:#([^}]*))?\}/g)) {
      parts.push(pattern.slice(last, m.index), { name: m[1], forms: m[2] === undefined ? null : m[2].split("|") });
      last = m.index + m[0].length;
    }
    parts.push(pattern.slice(last));
    compiled.set(pattern, parts);
  }
  return parts;
}

function format(pattern, params, lang) {
  const parts = compile(pattern);
  if (parts.length === 1) return pattern;
  let out = "";
  for (const part of parts) {
    if (typeof part === "string") out += part;
    else if (part.forms) out += pluralForm(params[part.name], part.forms, lang);
    else out += resolve(String(params[part.name]), lang);
  }
  return out;
}

function dual(ru, en) {
  return ru === en ? ru : `${OPEN}${ru}${SEP}${en}${CLOSE}`;
}

// Текст на одном языке из строки с двумя переводами; обычная строка — как есть.
function resolve(text, lang) {
  if (typeof text !== "string" || !text.includes(OPEN)) return text;
  return text.replace(DUAL, lang === "ru" ? "$1" : "$2");
}

function tr(key, params = {}) {
  const plain = plainCache[mode].get(key);
  if (plain !== undefined) return plain;
  const entry = STRINGS[key];
  if (!entry) throw new Error(`i18n: no string "${key}"`);
  const text = mode === "both" ? dual(format(entry.ru, params, "ru"), format(entry.en, params, "en")) : format(entry[mode], params, mode);
  if (!entry.ru.includes("{") && !entry.en.includes("{")) plainCache[mode].set(key, text);
  return text;
}

// Два готовых текста (например название силы на языке игры и английское).
function pair(ru, en) {
  if (mode === "both") return dual(resolve(String(ru), "ru"), resolve(String(en), "en"));
  return mode === "ru" ? ru : en;
}

// fn над готовым текстом (обрезка, длина, регистр, замена) — отдельно для каждого языка.
function each(fn, ...texts) {
  if (!texts.some((text) => typeof text === "string" && text.includes(OPEN))) return fn(...texts);
  return dual(fn(...texts.map((text) => resolve(text, "ru"))), fn(...texts.map((text) => resolve(text, "en"))));
}

function capitalize(text) {
  return each((s) => (s ? s[0].toUpperCase() + s.slice(1) : s), text);
}

// Дробь: «1,5» по-русски, «1.5» по-английски.
function decimal(text) {
  const s = String(text);
  if (mode === "both") return dual(s.replace(".", ","), s);
  return mode === "ru" ? s.replace(".", ",") : s;
}

// Тексты из data/ (заметки реликвий, названия пакетов) написаны по-русски; перевод — в strings/data.js и synergy.js.
let dataIndex = null;
function dataText(ru) {
  if (!dataIndex) {
    dataIndex = new Map(Object.entries(STRINGS).filter(([key]) => /^(data|synergy)\./.test(key)).map(([key, entry]) => [entry.ru, key]));
  }
  const key = dataIndex.get(ru);
  return key ? tr(key) : ru;
}

// Копия payload'а на одном языке. Ветки без двуязычных строк не копируются.
function localize(value, lang) {
  if (typeof value === "string") return resolve(value, lang);
  if (Array.isArray(value)) {
    let out = null;
    for (let i = 0; i < value.length; i += 1) {
      const next = localize(value[i], lang);
      if (next !== value[i] && !out) out = value.slice();
      if (out) out[i] = next;
    }
    return out || value;
  }
  if (value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    let out = null;
    for (const key of Object.keys(value)) {
      const next = localize(value[key], lang);
      if (next !== value[key] && !out) out = { ...value };
      if (out) out[key] = next;
    }
    return out || value;
  }
  return value;
}

module.exports = {
  platformEntry,
  DEFAULT_LANGUAGE,
  LANGUAGES,
  STRINGS,
  capitalize,
  dataText,
  decimal,
  each,
  getLanguage,
  localize,
  pair,
  resolve,
  setLanguage,
  tr,
  withLanguage
};
