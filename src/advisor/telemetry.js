const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_CARD_REWARD_TELEMETRY_PATH = path.join(PROJECT_ROOT, "data", "telemetry", "card-rewards.jsonl");

function summarizeRunState(runState = {}) {
  return {
    character: runState.character || null,
    act: runState.act ?? null,
    floor: runState.floor ?? null,
    hp: runState.hp ?? null,
    maxHp: runState.maxHp ?? null,
    gold: runState.gold ?? null,
    deckSize: Array.isArray(runState.deck) ? runState.deck.length : 0,
    relics: Array.isArray(runState.relics) ? runState.relics : [],
    potions: Array.isArray(runState.potions) ? runState.potions : []
  };
}

function buildCardRewardTelemetryRecord(analysis = {}, runState = {}, options = {}) {
  return {
    timestamp: options.timestamp || new Date().toISOString(),
    eventType: options.eventType || "analysis",
    screenType: analysis.screenType || null,
    confidence: analysis.confidence ?? null,
    gameVersion: options.gameVersion || null,
    gameSavePath: options.gameSavePath || null,
    gameSaveSavedAt: runState.gameSave?.savedAt || null,
    run: summarizeRunState(runState),
    offers: (analysis.detectedCards || []).map((card) => ({
      name: card.name,
      id: card.id || null,
      confidence: card.confidence ?? null
    })),
    recommendation: {
      text: analysis.advice?.recommendation || null,
      pick: analysis.advice?.pick || null,
      alternative: analysis.advice?.alternative || null,
      confidence: analysis.advice?.confidence ?? null,
      ranked: (analysis.advice?.ranked || []).map((entry) => ({
        name: entry.card?.name || null,
        id: entry.card?.id || null,
        tier: entry.tier || entry.card?.tier || null,
        score: entry.score ?? null,
        breakdown: entry.breakdown || null,
        reasons: entry.reasons || []
      }))
    },
    acceptedPick: options.acceptedPick || null,
    capturePath: analysis.capture?.capturePath || analysis.imagePath || null,
    ocrImagePath: analysis.imagePath || null
  };
}

function appendCardRewardTelemetry(analysis = {}, runState = {}, options = {}) {
  const outputPath = options.outputPath || DEFAULT_CARD_REWARD_TELEMETRY_PATH;
  const record = buildCardRewardTelemetryRecord(analysis, runState, options);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.appendFileSync(outputPath, `${JSON.stringify(record)}\n`);
  return record;
}

// STAB-05/D-10: сбой записи телеметрии НИКОГДА не рвёт анализ — advice всегда
// отрисовывается (throw не пробрасывается). console.error всегда; warn-статус
// через options.onStatus(level) только на переходе ok→fail (дебаунс через
// options._state.lastOk, D-11/Pitfall 4). Чистый, юнит-тестируемый seam:
// состояние перехода инъектируется вызывающим (main.js держит модульный _state).
function safeAppendTelemetry(analysis = {}, runState = {}, options = {}) {
  // OBS-01: телеметрия — явный opt-in. enabled !== true (в т.ч. omitted) ⇒ no-op,
  // никакой записи и никакого throw (privacy default A2 == OFF). Гейт на самой нижней
  // точке покрывает ОБА call-site'а в main.js (анализ + accepted) одной проверкой.
  if (options.enabled !== true) return null;
  const onStatus = typeof options.onStatus === "function" ? options.onStatus : () => {};
  const state = options._state || { lastOk: true };
  try {
    appendCardRewardTelemetry(analysis, runState, options);
    state.lastOk = true;
  } catch (error) {
    console.error(`telemetry: append failed: ${error?.message || error}`);
    if (state.lastOk !== false) {
      onStatus("warn");
    }
    state.lastOk = false;
  }
  return state.lastOk;
}

module.exports = {
  DEFAULT_CARD_REWARD_TELEMETRY_PATH,
  appendCardRewardTelemetry,
  safeAppendTelemetry,
  buildCardRewardTelemetryRecord,
  summarizeRunState
};
