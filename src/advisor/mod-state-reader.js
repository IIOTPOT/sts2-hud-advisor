// Дешёвое чтение снимка мода для авто-HUD: stat файла на каждом тике, а чтение и JSON.parse —
// только когда файл сменился (мод пишет через tmp + rename, поэтому новая запись — новый inode).
// Пока файл тот же и снимок свежий, возвращается тот же разобранный результат с новым ageMs;
// при выходе за порог свежести снимок интерпретируется заново (status "stale").

const fs = require("node:fs");
const { interpretSnapshot, resolveStatePath, snapshotAgeMs, DEFAULT_MAX_AGE_MS } = require("./mod-bridge");

function parseFile(statePath, fsImpl) {
  let text;
  try {
    text = fsImpl.readFileSync(statePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { status: "missing" };
    return { status: "invalid", errors: [`read failed: ${error.message}`] };
  }
  try {
    return { status: "read", snap: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { status: "invalid", errors: [`bad JSON: ${error.message}`] };
  }
}

function createModStateReader(options = {}) {
  const fsImpl = options.fs || fs;
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : DEFAULT_MAX_AGE_MS;
  let fileId = null;
  let file = null;
  let interpreted = null;
  const stats = { reads: 0, parses: 0, interprets: 0 };

  function read(now = Date.now()) {
    stats.reads += 1;
    const statePath = resolveStatePath(options.path);
    let st;
    try {
      st = fsImpl.statSync(statePath);
    } catch (error) {
      fileId = null;
      file = null;
      interpreted = null;
      if (error.code === "ENOENT") return { status: "missing", errors: [], statePath };
      return { status: "invalid", errors: [`stat failed: ${error.message}`], statePath };
    }
    const id = `${statePath}|${st.ino}|${st.mtimeMs}|${st.size}`;
    if (id !== fileId) {
      fileId = id;
      file = parseFile(statePath, fsImpl);
      interpreted = null;
      stats.parses += 1;
    }
    if (file.status !== "read") return { ...file, errors: file.errors || [], statePath };
    if (interpreted && interpreted.status === "ok") {
      const ageMs = snapshotAgeMs(file.snap, now);
      if (Number.isFinite(ageMs) && ageMs <= maxAgeMs && ageMs >= -maxAgeMs) return { ...interpreted, ageMs };
    }
    interpreted = { ...interpretSnapshot(file.snap, { now, maxAgeMs }), statePath };
    stats.interprets += 1;
    return interpreted;
  }

  return {
    read,
    stats,
    // Сбросить кэш (например, после ошибки разбора на стороне вызывающего).
    reset() {
      fileId = null;
      file = null;
      interpreted = null;
    }
  };
}

module.exports = { createModStateReader };
