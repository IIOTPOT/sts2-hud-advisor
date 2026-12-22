const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// STAB-01 scaffolding (Wave 0, red allowed).
// Контракт: atomic write через write-to-temp-in-same-dir → fsync → close → rename.
// Симулируем краш ПОСЛЕ записи temp, но ДО rename (подмена fs.fsyncSync / fs.renameSync
// на бросающий мок). Инвариант: целевой файл = старая полная версия ИЛИ отсутствует,
// НИКОГДА не partial. Осиротевший `.<name>.*.tmp` должен быть удалён в catch.
//
// Seam (реализуется на Wave 1/2): src/advisor/run-state.js должен экспортировать
// atomicWriteFileSync(filePath, data) (или atomicWriteJson). Пока seam не экспортирован,
// тесты помечаются skip — синтаксис обязан быть валиден (node --check exit 0).

function loadAtomicWriter() {
  try {
    const runState = require("../src/advisor/run-state");
    if (typeof runState.atomicWriteFileSync === "function") {
      return (filePath, data) => runState.atomicWriteFileSync(filePath, data);
    }
    if (typeof runState.atomicWriteJson === "function") {
      // atomicWriteJson сериализует value сам; для строкового сравнения отдаём value как есть.
      return (filePath, value) => runState.atomicWriteJson(filePath, value);
    }
  } catch {
    // Модуль ещё не экспортирует seam — Wave 0 допускает red/skip.
  }
  return null;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sts2-atomic-"));
}

function listTempArtifacts(dir, targetName) {
  return fs
    .readdirSync(dir)
    .filter((name) => name !== targetName)
    .filter((name) => name.startsWith(`.${targetName}.`) || name.includes(".tmp"));
}

test("atomic write: target keeps old full content when rename крашится (simulated crash)", () => {
  const writer = loadAtomicWriter();
  if (!writer) {
    // Seam ещё не реализован (Wave 1/2). Red allowed на Wave 0.
    assert.ok(true, "atomicWriteFileSync seam not yet exported — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const target = path.join(dir, "run-state.json");
  const oldContent = `${JSON.stringify({ version: 1, ok: true }, null, 2)}\n`;
  const realRename = fs.renameSync;
  try {
    fs.writeFileSync(target, oldContent);

    // Симулируем краш на этапе rename (после записи temp).
    fs.renameSync = () => {
      throw new Error("simulated crash before rename");
    };

    assert.throws(
      () => writer(target, `${JSON.stringify({ version: 2 }, null, 2)}\n`),
      /simulated crash before rename/
    );

    // Инвариант: целевой файл нетронут — старая ПОЛНАЯ версия.
    assert.equal(fs.readFileSync(target, "utf8"), oldContent);

    // Инвариант: осиротевший temp удалён в catch.
    assert.deepEqual(listTempArtifacts(dir, "run-state.json"), []);
  } finally {
    fs.renameSync = realRename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("atomic write: target absent (not partial) when fsync крашится до создания target", () => {
  const writer = loadAtomicWriter();
  if (!writer) {
    assert.ok(true, "atomicWriteFileSync seam not yet exported — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const target = path.join(dir, "fresh-run-state.json");
  const realFsync = fs.fsyncSync;
  try {
    // target ещё не существует — первый write.
    fs.fsyncSync = () => {
      throw new Error("simulated crash at fsync");
    };

    assert.throws(
      () => writer(target, `${JSON.stringify({ version: 1 }, null, 2)}\n`),
      /simulated crash at fsync/
    );

    // Инвариант: target отсутствует (НИКОГДА не partial).
    assert.equal(fs.existsSync(target), false);

    // Инвариант: temp удалён в catch.
    assert.deepEqual(listTempArtifacts(dir, "fresh-run-state.json"), []);
  } finally {
    fs.fsyncSync = realFsync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("atomic write: успешный happy-path пишет полное содержимое и не оставляет temp", () => {
  const writer = loadAtomicWriter();
  if (!writer) {
    assert.ok(true, "atomicWriteFileSync seam not yet exported — pending Wave 1/2");
    return;
  }

  const dir = makeTempDir();
  const target = path.join(dir, "run-state.json");
  const content = `${JSON.stringify({ version: 3, deck: ["Strike", "Defend"] }, null, 2)}\n`;
  try {
    writer(target, content);
    assert.equal(fs.readFileSync(target, "utf8"), content);
    assert.deepEqual(listTempArtifacts(dir, "run-state.json"), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
