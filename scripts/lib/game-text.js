// Reads names and texts of the game from its .pck file. Read-only, plain Node, no extra tools.
//
// The .pck is a Godot 4 archive (GDPC v2/v3). It holds localization/<language>/<file>.json,
// plain JSON: { "ID.title": "…", "ID.description": "…" }.

const fs = require("node:fs");
const path = require("node:path");
const { findGameContents, readJson } = require("./game-paths");

const PCK_NAME = "Slay the Spire 2.pck";

// Localization file → section and the key to take (ID.<suffix>).
const SOURCES = [
  { file: "cards.json", kind: "cards", suffix: "title" },
  { file: "relics.json", kind: "relics", suffix: "title" },
  { file: "potions.json", kind: "potions", suffix: "title" },
  { file: "powers.json", kind: "powers", suffix: "title" },
  { file: "monsters.json", kind: "monsters", suffix: "name" },
  { file: "monsters.json", kind: "moves", pattern: /^([A-Z0-9_]+)\.moves\.([A-Z0-9_]+)\.title$/ },
  { file: "events.json", kind: "events", suffix: "title" },
  { file: "ancients.json", kind: "ancients", suffix: "title" },
  { file: "characters.json", kind: "characters", suffix: "title" },
  { file: "encounters.json", kind: "encounters", suffix: "title" },
  { file: "enchantments.json", kind: "enchantments", suffix: "title" }
];

function openPck(pckPath) {
  const name = path.basename(pckPath);
  const fd = fs.openSync(pckPath, "r");
  const read = (pos, len) => {
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, pos);
    return buf;
  };
  const header = read(0, 48);
  if (header.toString("ascii", 0, 4) !== "GDPC") throw new Error(`${name}: not a Godot .pck file`);
  const version = header.readUInt32LE(4);
  if (version < 2) throw new Error(`${name}: .pck format v${version} is not supported`);
  const flags = header.readUInt32LE(20);
  const fileBase = Number(header.readBigUInt64LE(24));
  let pos;
  if (version >= 3) pos = Number(header.readBigUInt64LE(32));
  else pos = 24 + 8 + 16 * 4; // v2: the list follows the reserved bytes
  if (flags & 1) throw new Error(`${name}: the file list is encrypted`);
  const count = read(pos, 4).readUInt32LE(0);
  pos += 4;
  const files = new Map();
  for (let i = 0; i < count; i += 1) {
    const len = read(pos, 4).readUInt32LE(0);
    pos += 4;
    const file = read(pos, len).toString("utf8").replace(/\0+$/, "");
    pos += len;
    const meta = read(pos, 36);
    pos += 36;
    const offset = Number(meta.readBigUInt64LE(0));
    const size = Number(meta.readBigUInt64LE(8));
    const fileFlags = meta.readUInt32LE(32);
    files.set(file.replace(/^res:\/\//, ""), { offset: (flags & 2 ? fileBase : 0) + offset, size, encrypted: Boolean(fileFlags & 1) });
  }
  return { files, readFile: (entry) => read(entry.offset, entry.size), close: () => fs.closeSync(fd) };
}

function readLocalization(pck, lang, file) {
  const entry = pck.files.get(`localization/${lang}/${file}`);
  if (!entry || entry.encrypted) return null;
  try {
    return JSON.parse(pck.readFile(entry).toString("utf8"));
  } catch {
    return null;
  }
}

function gameLanguages(pck) {
  const found = [...pck.files.keys()].map((file) => file.match(/^localization\/([a-z]{2,4})\/cards\.json$/)?.[1]);
  return [...new Set(found.filter(Boolean))].sort();
}

function cleanTitle(value) {
  return String(value || "").replace(/\[\/?[a-z]+[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
}

// Without the colour marks: "[gold]Block[/gold]" → "Block".
function cleanText(value) {
  return String(value || "").replace(/\[\/?[a-z]+\]/g, "").replace(/\s+\n/g, "\n").trim();
}

// { cards: { STRIKE_IRONCLAD: "Strike" }, relics: …, moves: { "MONSTER.MOVE": … }, … }
function extractNames(pck, lang) {
  const result = {};
  for (const source of SOURCES) {
    const json = readLocalization(pck, lang, source.file);
    if (!json) continue;
    const section = (result[source.kind] ||= {});
    for (const [key, value] of Object.entries(json)) {
      if (typeof value !== "string") continue;
      let id = null;
      if (source.pattern) {
        const m = key.match(source.pattern);
        if (m) id = `${m[1]}.${m[2]}`;
      } else if (key.endsWith(`.${source.suffix}`) && key.split(".").length === 2) {
        id = key.slice(0, -(source.suffix.length + 1));
      }
      const title = cleanTitle(value);
      if (id && title) section[id] = title;
    }
  }
  return result;
}

// { ID: text } from one localization file.
function extractTexts(pck, lang, file, suffix = "description") {
  const out = {};
  for (const [key, value] of Object.entries(readLocalization(pck, lang, file) || {})) {
    const parts = key.split(".");
    if (parts.length === 2 && parts[1] === suffix && cleanText(value)) out[parts[0]] = cleanText(value);
  }
  return out;
}

// Finds and opens the .pck: a path, STS2_RESOURCES_PATH, or the Steam library. null: no game.
function openGame(pckPath = null) {
  const contents = findGameContents();
  const resources = process.env.STS2_RESOURCES_PATH || (contents && path.join(contents, "Resources"));
  const file = pckPath || (resources && path.join(resources, PCK_NAME));
  if (!file || !fs.existsSync(file)) return null;
  const pck = openPck(file);
  return { ...pck, path: file, release: readJson(path.join(path.dirname(file), "release_info.json")) };
}

module.exports = { cleanText, extractNames, extractTexts, gameLanguages, openGame, openPck, readLocalization };
