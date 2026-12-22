const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe: readJsonSafeShared } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const STATE_PATH = path.join(PROJECT_ROOT, "run-state.json");
const DEFAULT_STATE_PATH = path.join(PROJECT_ROOT, "data", "default-run-state.json");

// Critical run-state reader: delegates to the shared safe-json helper with
// label "run-state" so the console.error-format ("run-state: failed to read
// ...") stays byte-identical. onError is the warn-HUD seam wired from main.js
// (plan 04); default null preserves current behavior exactly.
function readJsonSafe(filePath, fallback = null, onError = null) {
  return readJsonSafeShared(filePath, { fallback, label: "run-state", onError });
}

function atomicWriteFileSync(filePath, data) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  );
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, "w");
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failures during cleanup.
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Orphan temp may not exist; ignore.
    }
    throw error;
  }
}

function writeJson(filePath, value) {
  atomicWriteFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function ensureRunState(onWarn = null) {
  if (!fs.existsSync(STATE_PATH)) {
    const defaultState = readJsonSafe(DEFAULT_STATE_PATH);
    if (defaultState) writeJson(STATE_PATH, defaultState);
    return defaultState || {};
  }
  const state = readJsonSafe(STATE_PATH, null, onWarn);
  if (state) return state;
  // Если run-state.json повреждён — перезаписать дефолтом
  console.error("run-state.json is corrupted, resetting to defaults.");
  const defaultState = readJsonSafe(DEFAULT_STATE_PATH) || {};
  writeJson(STATE_PATH, defaultState);
  return defaultState;
}

function saveRunState(state) {
  try {
    writeJson(STATE_PATH, state);
  } catch (error) {
    console.error(`run-state: failed to write ${STATE_PATH}: ${error.message}`);
  }
  return state;
}

function addAcceptedCard(cardName, source = "hud") {
  const state = ensureRunState();
  state.deck = Array.isArray(state.deck) ? state.deck : [];
  state.acceptedRewards = Array.isArray(state.acceptedRewards) ? state.acceptedRewards : [];
  state.deck.push(cardName);
  state.acceptedRewards.push({
    card: cardName,
    source,
    acceptedAt: new Date().toISOString()
  });
  return saveRunState(state);
}

function updateObservedBasics(observed = {}) {
  const state = ensureRunState();
  for (const key of ["hp", "maxHp", "gold", "floor", "act"]) {
    if (observed[key] !== undefined && observed[key] !== null) {
      state[key] = observed[key];
    }
  }
  return saveRunState(state);
}

module.exports = {
  STATE_PATH,
  atomicWriteFileSync,
  ensureRunState,
  saveRunState,
  addAcceptedCard,
  updateObservedBasics
};
