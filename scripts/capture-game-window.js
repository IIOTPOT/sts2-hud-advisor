const fs = require("node:fs");
const path = require("node:path");
const { captureMacWindow } = require("../src/advisor/window-capture");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CAPTURE_DIR = path.join(PROJECT_ROOT, "captures");
const TARGET_NAME = process.env.STS2_GAME_PROCESS || "Slay the Spire 2";

async function main() {
  const capture = await captureMacWindow(TARGET_NAME, CAPTURE_DIR);
  const manualPath = path.join(CAPTURE_DIR, "manual-window.png");
  fs.copyFileSync(capture.capturePath, manualPath);

  console.log(JSON.stringify({
    sourceName: capture.sourceName,
    sourceId: capture.sourceId,
    sourceType: capture.sourceType,
    bounds: capture.bounds,
    capturePath: manualPath,
    bytes: capture.png.length
  }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
