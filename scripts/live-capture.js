// Live UAT harness — one capture→OCR→analyze cycle against the running game,
// saving a labeled real-screen sample for validation + golden-fixture harvesting.
//
// Local diagnostic tool. Writes to raw-captures/<session>/ (gitignored, private).
// Does NOT mutate the save, does NOT control the game — observation only (safety invariant).
//
// Usage:
//   node scripts/live-capture.js [label]
//   STS2_SESSION=myrun node scripts/live-capture.js neow-screen
//
// Skips the Electron-only reward-crop OCR (full OCR still classifies every screen);
// for full reward-card-name fidelity use the real HUD (npm start). Noted in output.

const fs = require("node:fs");
const path = require("node:path");

const { captureMacWindow } = require("../src/advisor/window-capture");
const { ocrPngBuffer } = require("../src/advisor/ocr");
const { analyzeScreen } = require("../src/advisor/analyzer");
const { ensureRunState } = require("../src/advisor/run-state");
const {
  readLatestGameSaveState,
  mergeRunStateWithGameSave
} = require("../src/advisor/game-save");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const GAME_PROCESS_NAME = process.env.STS2_GAME_PROCESS || "Slay the Spire 2";
const CAPTURE_DIR = path.join(PROJECT_ROOT, "captures");
const SESSION = process.env.STS2_SESSION || "session";
const SESSION_DIR = path.join(PROJECT_ROOT, "raw-captures", SESSION);

function pad(n) {
  return String(n).padStart(3, "0");
}

function nextIndex(dir) {
  try {
    const used = fs
      .readdirSync(dir)
      .map((f) => /^(\d{3})-/.exec(f))
      .filter(Boolean)
      .map((m) => Number(m[1]));
    return used.length ? Math.max(...used) + 1 : 1;
  } catch {
    return 1;
  }
}

function summarizeAdvice(advice = {}) {
  const lines = [];
  if (advice.recommendation) lines.push(`  → ${advice.recommendation}`);
  if (advice.detail) lines.push(`    ${advice.detail}`);
  if (Array.isArray(advice.ranked) && advice.ranked.length) {
    for (const r of advice.ranked.slice(0, 4)) {
      const name = r.card?.name || r.name || "?";
      const tier = r.tier ? `[${r.tier}]` : "";
      const score = Number.isFinite(r.score) ? r.score : "";
      lines.push(`      ${tier} ${name} ${score}`);
    }
  }
  return lines.join("\n");
}

async function main() {
  const label = (process.argv[2] || "").replace(/[^a-z0-9._-]/gi, "-");
  fs.mkdirSync(SESSION_DIR, { recursive: true });

  const localRunState = ensureRunState();
  const gameSave = readLatestGameSaveState();
  const runState = mergeRunStateWithGameSave(localRunState, gameSave?.state);

  const capture = await captureMacWindow(GAME_PROCESS_NAME, CAPTURE_DIR);
  const ocr = await ocrPngBuffer(capture.png, {
    captureDir: CAPTURE_DIR,
    psm: 4,
    extraPsmModes: [6, 11],
    timeoutMs: 15000
  });

  const analysis = analyzeScreen({ fullOcr: ocr, rewardOcr: null, state: runState });

  const idx = pad(nextIndex(SESSION_DIR));
  const stem = `${idx}${label ? `-${label}` : ""}-${analysis.screenType}`;
  const pngPath = path.join(SESSION_DIR, `${stem}.png`);
  fs.copyFileSync(capture.capturePath, pngPath);

  const sample = {
    label: label || null,
    screenType: analysis.screenType,
    confidence: analysis.confidence,
    advice: analysis.advice,
    observed: analysis.observed,
    detectedCards: (analysis.detectedCards || []).map((c) => ({
      name: c.name,
      confidence: c.confidence
    })),
    gameSave: gameSave
      ? {
          character: gameSave.state.character,
          act: gameSave.state.act,
          floor: gameSave.state.floor,
          hp: gameSave.state.hp,
          maxHp: gameSave.state.maxHp,
          deckSize: gameSave.state.deck.length,
          relics: gameSave.state.relics
        }
      : null,
    ocrConfidence: ocr.confidence,
    ocrText: ocr.text,
    capturePng: path.relative(PROJECT_ROOT, pngPath),
    capturedAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(SESSION_DIR, `${stem}.json`), `${JSON.stringify(sample, null, 2)}\n`);

  // Console verdict
  console.log("─".repeat(60));
  console.log(`Sample ${idx}${label ? ` (${label})` : ""}  →  raw-captures/${SESSION}/${stem}.*`);
  console.log(`Window: ${capture.sourceName}   OCR conf: ${ocr.confidence}`);
  console.log(`screenType: ${analysis.screenType}   advisor confidence: ${analysis.confidence}`);
  if (sample.gameSave) {
    const g = sample.gameSave;
    console.log(`save: ${g.character} act${g.act} floor${g.floor} hp ${g.hp}/${g.maxHp} deck ${g.deckSize} relics ${g.relics.length}`);
  } else {
    console.log("save: (no current_run.save found)");
  }
  console.log("advice:");
  console.log(summarizeAdvice(analysis.advice) || "  (none)");
  if (analysis.screenType === "card_reward") {
    console.log("note: reward-crop OCR skipped in headless harness — card-name precision lower than the real HUD.");
  }
  console.log("─".repeat(60));
}

main().catch((error) => {
  console.error(`live-capture failed: ${error.message}`);
  process.exit(1);
});
