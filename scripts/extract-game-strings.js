// English names and texts of the game → data/extracted-game-strings.json (git-ignored).
// Input for build-card-db.js and build-game-db.js, which write facts about the texts, not the texts.
//
//   node scripts/extract-game-strings.js [path to the .pck]

const fs = require("node:fs");
const path = require("node:path");
const { extractNames, extractTexts, openGame } = require("./lib/game-text");
const { GAME_PATH_EXAMPLE } = require("./lib/game-paths");

const OUTPUT_PATH = path.resolve(__dirname, "..", "data", "extracted-game-strings.json");
const SECTIONS = ["cards", "relics", "potions", "events", "monsters", "encounters", "powers"];

// The path goes into committed files: from the app bundle on, without the home folder.
function publicPath(filePath) {
  const index = filePath.indexOf("SlayTheSpire2.app");
  return index >= 0 ? filePath.slice(index) : path.basename(filePath);
}

function main() {
  const game = openGame(process.argv[2]);
  if (!game) throw new Error(`The game was not found. Set STS2GamePath to ${GAME_PATH_EXAMPLE} or pass the path of the .pck.`);
  const names = extractNames(game, "eng");
  const sections = {};
  for (const section of SECTIONS) {
    const descriptions = extractTexts(game, "eng", `${section}.json`);
    const smart = extractTexts(game, "eng", `${section}.json`, "smartDescription");
    sections[section] = Object.fromEntries(Object.entries(names[section] || {}).sort(([a], [b]) => a.localeCompare(b)).map(([id, title]) => (
      [id, { title, description: descriptions[id] || "", smartDescription: smart[id] || "" }]
    )));
  }
  // The game keeps Neow and the other Ancients apart; the advisor treats them as events.
  for (const [id, title] of Object.entries(names.ancients || {})) sections.events[id] ||= { title, description: "", smartDescription: "" };
  game.close();
  if (!Object.keys(sections.cards).length) throw new Error("No English card names in the .pck: the format has changed.");
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify({
    extractedAt: new Date().toISOString(),
    source: { pckPath: publicPath(game.path), release: game.release },
    sections
  }, null, 2)}\n`);
  console.log(`${Object.entries(sections).map(([kind, list]) => `${kind} ${Object.keys(list).length}`).join(", ")} → ${path.relative(process.cwd(), OUTPUT_PATH)}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
