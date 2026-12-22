// Texts and translations of the game. They belong to the game, so they are not in the repository:
// "npm run data:local" (a step of install.sh) reads them from the installed game into data/local/.
// Without these files the HUD works: names stay English only, and OCR recognizes a card by its
// title without help from its description.
//
//   data/local/meta.json                 { format, builtAt, gameVersion, languages }
//   data/local/descriptions.json         { cards: { ID: text } } in English
//   data/local/names.<language>.json     { cards: { ID: name }, relics: …, … }
//
// STS2_LOCAL_DATA_DIR overrides the folder (tests).

const fs = require("node:fs");
const path = require("node:path");

const FORMAT = 1;
const DEFAULT_DIR = path.resolve(__dirname, "..", "..", "data", "local");

function localDataDir() {
  return process.env.STS2_LOCAL_DATA_DIR || DEFAULT_DIR;
}

// A missing file is normal. A broken one is treated as missing: npm run doctor reports it.
function readLocal(name) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(localDataDir(), name), "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function localMeta() {
  const meta = readLocal("meta.json");
  return meta?.format === FORMAT ? meta : null;
}

function localNames(lang) {
  return /^[a-z]{2,4}$/.test(String(lang || "")) ? readLocal(`names.${lang}.json`) : null;
}

function localDescriptions() {
  return readLocal("descriptions.json") || {};
}

function descriptionsMtime() {
  try {
    return fs.statSync(path.join(localDataDir(), "descriptions.json")).mtimeMs;
  } catch {
    return 0;
  }
}

module.exports = { DEFAULT_DIR, FORMAT, descriptionsMtime, localDataDir, localDescriptions, localMeta, localNames };
