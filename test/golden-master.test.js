require("./helpers/ru");
require("./helpers/local-data");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { analyzeScreen } = require("../src/advisor/analyzer");

// stripVolatile снимает оба volatile-поля payload: analyzedAt (timestamp) и imagePath
// (локальный путь — privacy). Деструктуризация + возврат rest.
function stripVolatile(payload) {
  const { analyzedAt, imagePath, ...rest } = payload;
  // Тексты карт (data/local/) в фикстуры не попадают.
  const ranked = rest.advice?.ranked?.map((entry) => {
    if (!entry?.card?.description) return entry;
    const { description, ...card } = entry.card;
    return { ...entry, card };
  });
  return ranked ? { ...rest, advice: { ...rest.advice, ranked } } : rest;
}

// serialize прогоняет тот же JSON round-trip, что и рантайм (IPC к overlay сериализует payload),
// и тот же путь, что использует генератор фикстур. Это симметрия сериализации (Pitfall 4):
// без неё ключи со значением undefined (например rewardOcr.slots[].candidates) расходятся между
// live-output (ключ присутствует = undefined) и фикстурой (ключ отброшен JSON.stringify).
function serialize(value) {
  return JSON.parse(JSON.stringify(value));
}

const FIXTURES_DIR = path.join(__dirname, "fixtures");

for (const file of fs.readdirSync(FIXTURES_DIR).filter((name) => name.endsWith(".json"))) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, file), "utf8"));
  test(`golden: ${file} — ${fx.notes || ""}`, () => {
    // deepStrictEqual ловит больше дрейфа (различает null/undefined и типы), чем deepEqual.
    assert.deepStrictEqual(serialize(stripVolatile(analyzeScreen(fx.ocrInput))), fx.expected);
  });
}
