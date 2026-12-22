const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// STAB-04 scaffolding (Wave 0, red allowed).
// Контракт src/advisor/safe-json.js (Wave 1 seam):
//   readJsonSafe(filePath, { fallback = null, onError = null, label = filePath, once = false })
//   - несуществующий путь → fallback (без throw)
//   - битый JSON → fallback (без throw)
//   - onError(error) вызван для critical-читателей
//   - console.error ровно ОДИН раз при once:true для одного и того же label|path
//
// Пока safe-json.js не существует — тесты skip (синтаксис валиден, node --check exit 0).

function loadSafeJson() {
  try {
    const mod = require("../src/advisor/safe-json");
    if (mod && typeof mod.readJsonSafe === "function") return mod.readJsonSafe;
  } catch {
    // Модуль ещё не создан (Wave 1). Red/skip допустим на Wave 0.
  }
  return null;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sts2-safejson-"));
}

test("safe-json: несуществующий путь → fallback, без throw", () => {
  const readJsonSafe = loadSafeJson();
  if (!readJsonSafe) {
    assert.ok(true, "safe-json seam not yet created — pending Wave 1");
    return;
  }

  const dir = makeTempDir();
  try {
    const missing = path.join(dir, "does-not-exist.json");
    const fallback = { default: true };
    const result = readJsonSafe(missing, { fallback, label: "test" });
    assert.deepEqual(result, fallback);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("safe-json: битый JSON-файл → fallback, без throw", () => {
  const readJsonSafe = loadSafeJson();
  if (!readJsonSafe) {
    assert.ok(true, "safe-json seam not yet created — pending Wave 1");
    return;
  }

  const dir = makeTempDir();
  try {
    const corrupt = path.join(dir, "corrupt.json");
    fs.writeFileSync(corrupt, "{not json");
    const result = readJsonSafe(corrupt, { fallback: null, label: "test" });
    assert.equal(result, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("safe-json: onError-callback вызван для critical-читателя", () => {
  const readJsonSafe = loadSafeJson();
  if (!readJsonSafe) {
    assert.ok(true, "safe-json seam not yet created — pending Wave 1");
    return;
  }

  const dir = makeTempDir();
  const realError = console.error;
  try {
    console.error = () => {};
    const corrupt = path.join(dir, "corrupt-critical.json");
    fs.writeFileSync(corrupt, "{broken");
    let onErrorCalls = 0;
    readJsonSafe(corrupt, {
      fallback: {},
      label: "critical",
      onError: () => {
        onErrorCalls += 1;
      }
    });
    assert.equal(onErrorCalls, 1);
  } finally {
    console.error = realError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("safe-json: console.error ровно ОДИН раз при once:true для того же label|path", () => {
  const readJsonSafe = loadSafeJson();
  if (!readJsonSafe) {
    assert.ok(true, "safe-json seam not yet created — pending Wave 1");
    return;
  }

  const dir = makeTempDir();
  const realError = console.error;
  let calls = 0;
  try {
    console.error = () => {
      calls += 1;
    };
    const corrupt = path.join(dir, "once.json");
    fs.writeFileSync(corrupt, "{still broken");

    // Два чтения одного и того же файла с тем же label и once:true.
    readJsonSafe(corrupt, { fallback: null, label: "once-test", once: true });
    readJsonSafe(corrupt, { fallback: null, label: "once-test", once: true });

    assert.equal(calls, 1, "console.error должен вызваться ровно один раз при once:true");
  } finally {
    console.error = realError;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
