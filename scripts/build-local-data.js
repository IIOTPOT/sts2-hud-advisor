#!/usr/bin/env node
// Builds data/local/ from your copy of the game: texts of the cards (they help OCR to recognize a
// card) and names in all languages of the game (for "Mangle (…)" next to the English name).
//
//   npm run data:local                          finds the game in the Steam libraries
//   npm run data:local -- "<path to the .pck>"
//
// The game is only read. The result stays on this Mac: data/local/ is in .gitignore.
// Exit code 1: nothing was built. The HUD works without these files.

const fs = require("node:fs");
const path = require("node:path");
const { GAME_PATH_EXAMPLE } = require("./lib/game-paths");
const { extractNames, extractTexts, gameLanguages, openGame } = require("./lib/game-text");
const { FORMAT, localDataDir } = require("../src/advisor/local-data");

const WITHOUT = "The HUD works without it: names stay English only, and OCR recognizes cards by title alone.";

function writeJson(file, value) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value)}\n`);
  fs.renameSync(temp, file);
}

function buildLocalData({ pckPath = null, outDir = localDataDir() } = {}) {
  const game = openGame(pckPath);
  if (!game) {
    throw new Error(pckPath
      ? "There is no .pck file at this path."
      : `Slay the Spire 2 was not found. Install it through Steam, or set STS2GamePath to ${GAME_PATH_EXAMPLE}`);
  }
  let cards;
  let names;
  try {
    cards = extractTexts(game, "eng", "cards.json");
    names = new Map(gameLanguages(game).filter((lang) => lang !== "eng").map((lang) => [lang, extractNames(game, lang)]));
  } finally {
    game.close();
  }
  if (!Object.keys(cards).length) throw new Error("The game was found, but its text format is new to this version of the HUD.");

  fs.mkdirSync(outDir, { recursive: true });
  // meta.json goes last: it says that the rest is complete.
  fs.rmSync(path.join(outDir, "meta.json"), { force: true });
  writeJson(path.join(outDir, "descriptions.json"), { cards });
  for (const [lang, value] of names) writeJson(path.join(outDir, `names.${lang}.json`), value);
  const meta = {
    format: FORMAT, builtAt: new Date().toISOString(), gameVersion: game.release?.version || null,
    languages: [...names.keys()], cards: Object.keys(cards).length
  };
  writeJson(path.join(outDir, "meta.json"), meta);
  return meta;
}

function main() {
  try {
    const meta = buildLocalData({ pckPath: process.argv[2] || null });
    console.log(`Game ${meta.gameVersion || "(unknown version)"}: texts of ${meta.cards} cards, names in ${meta.languages.length} languages (${meta.languages.join(", ")}).`);
    console.log("Saved to data/local/. Restart the HUD if it is running.");
  } catch (error) {
    console.error(`${error.message}\n${WITHOUT}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { buildLocalData };
