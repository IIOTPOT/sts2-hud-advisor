// English names of cards, relics, potions, enemies and their moves, powers, events → data/localized-names.json.
// Only English names go into the repository. Other languages: npm run data:local → data/local/.
//
//   node scripts/extract-localized-names.js [path to the .pck]

const fs = require("node:fs");
const path = require("node:path");
const { extractNames, openGame } = require("./lib/game-text");
const { GAME_PATH_EXAMPLE } = require("./lib/game-paths");

const OUTPUT_PATH = path.resolve(__dirname, "..", "data", "localized-names.json");

function main() {
  const game = openGame(process.argv[2]);
  if (!game) throw new Error(`The game was not found. Set STS2GamePath to ${GAME_PATH_EXAMPLE} or pass the path of the .pck.`);
  const eng = extractNames(game, "eng");
  game.close();
  if (!Object.keys(eng.cards || {}).length) throw new Error("No English card names in the .pck: the format has changed.");
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify({ extractedAt: new Date().toISOString(), release: game.release, languages: { eng } })}\n`);
  console.log(`eng: ${Object.entries(eng).map(([kind, names]) => `${kind} ${Object.keys(names).length}`).join(", ")}`);
  console.log(`→ ${path.relative(process.cwd(), OUTPUT_PATH)}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
