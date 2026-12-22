function errorMessage(error) {
  return String(error?.message || error || "");
}

function isGameWindowMissingError(error) {
  const message = errorMessage(error).toLowerCase();
  return /could not find/.test(message)
    && /slay\s*the\s*spire\s*2/.test(message)
    && /window/.test(message);
}

function createGameWindowLifecycle(options = {}) {
  const quitAfterMs = Number(options.quitAfterMs ?? 5000);
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  let missingSince = null;
  let lastVisibleAt = null;

  function recordVisible() {
    lastVisibleAt = now();
    missingSince = null;
    return {
      shouldQuit: false,
      missingForMs: 0,
      missingSince,
      lastVisibleAt
    };
  }

  function recordMissing(error, options = {}) {
    const processAlive = options.processAlive === true;
    if (processAlive) {
      // Живой процесс при невидимом окне — бессрочная пауза (minimize/move/смена
      // дисплея). grace не накапливается: missingSince сбрасывается, никогда не quit (D-02).
      missingSince = null;
      return {
        paused: true,
        shouldQuit: false,
        missingForMs: 0,
        missingSince,
        lastVisibleAt,
        errorMessage: errorMessage(error)
      };
    }
    const currentTime = now();
    if (missingSince === null) missingSince = currentTime;
    const missingForMs = Math.max(0, currentTime - missingSince);
    return {
      paused: false,
      shouldQuit: missingForMs >= quitAfterMs,
      missingForMs,
      missingSince,
      lastVisibleAt,
      errorMessage: errorMessage(error)
    };
  }

  return {
    recordVisible,
    recordMissing
  };
}

module.exports = {
  createGameWindowLifecycle,
  isGameWindowMissingError
};
