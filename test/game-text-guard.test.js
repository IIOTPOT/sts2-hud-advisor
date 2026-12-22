const { test } = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// The repository holds ids, English names and numbers of the game. Its texts and translations are
// built on each Mac (npm run data:local → data/local/) and must not come back with a data rebuild.

const ROOT = path.resolve(__dirname, "..");
// Written by hand for this project, in Russian: notes of the advisor, names of card packages, remarks on the data.
const OWN_RUSSIAN = {
  "data/cards.json": /^\[\]\.notes$/,
  "data/relic-priors.json": /^\[\]\.notes$/,
  "data/review-benchmarks.json": /^\.(groups\.\w+|notes\[\])$/,
  "data/route-stats.json": /^\.notes\[\]$/,
  "data/synergy.json": /^\.(source|method|layout\.\w+|characters\.\w+\.packages\[\]\.name)$/
};
// Golden fixtures keep the advice, which is our own text (src/advisor/strings/).
const OWN_FIXTURE_TEXT = /^\.(notes|expected\.(advice|status|message)\b.*)$/;
const TEXT_KEYS = /^(description|smartDescription|flavor|bodyText|prompt)$/i;
const NON_ENGLISH = /[^\u0000-\u00BF\u00D7\u2000-\u2BFF\uFE0F]/;

function jsonFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return jsonFiles(rel);
    return rel.endsWith(".json") ? [rel] : [];
  });
}

// In git: from git itself; in a copy without .git: all files (there are only committed ones).
function committed(dir) {
  try {
    const out = childProcess.execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", dir], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const files = out.split("\n").filter((file) => file.endsWith(".json") && fs.existsSync(path.join(ROOT, file)));
    if (files.length) return files;
  } catch {
    // Not a git folder.
  }
  return jsonFiles(dir);
}

function eachString(value, visit, at = "", key = "") {
  if (typeof value === "string") visit(value, at, key);
  else if (Array.isArray(value)) value.forEach((item) => eachString(item, visit, `${at}[]`, key));
  else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) eachString(item, visit, `${at}.${name}`, name);
}

function violations(file, json) {
  const found = [];
  const fixture = file.startsWith("test/");
  const synthetic = file === "test/fixtures/local-data/descriptions.json";
  eachString(json, (text, at, key) => {
    if (text.trim() && TEXT_KEYS.test(key) && !synthetic && !(fixture && (text.startsWith("loc:") || key === "bodyText"))) found.push(`${file} ${at}: text of the game?`);
    if (/\{[A-Za-z]+:[a-z]+\(/.test(text) && !synthetic) found.push(`${file} ${at}: text template of the game`);
    if (NON_ENGLISH.test(text) && !OWN_RUSSIAN[file]?.test(at) && !(fixture && OWN_FIXTURE_TEXT.test(at))) found.push(`${file} ${at}: not English: ${text.slice(0, 40)}`);
  });
  return found;
}

test("game text: none in committed data and fixtures", () => {
  const files = [...committed("data"), ...committed("test/fixtures")];
  assert.ok(files.length > 60, "data and fixtures were found");
  assert.ok(!files.some((file) => file.startsWith("data/local/")), "data/local/ must stay out of git");
  const found = files.flatMap((file) => violations(file, JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"))));
  assert.deepEqual([...new Set(found)].slice(0, 20), []);
});

test("game text: the guard sees descriptions, templates and translations", () => {
  assert.equal(violations("data/x.json", { cards: [{ description: "Any text" }] }).length, 1);
  assert.equal(violations("data/x.json", { a: "Deal {Damage:diff()} damage." }).length, 1);
  assert.equal(violations("data/x.json", { names: { A: "Перевод" } }).length, 1);
  assert.equal(violations("test/fixtures/x.json", { run: { deck: [{ name: "Перевод" }] } }).length, 1);
  assert.deepEqual(violations("data/x.json", { name: "Strike", cost: 1 }), []);
});

test("game text: a rebuild of the bases writes facts, not texts", () => {
  const { buildCardDb } = require("../scripts/build-card-db");
  const { buildGameDb } = require("../scripts/build-game-db");
  const entry = { title: "Test", description: "Gain {Block:diff()} Block.", smartDescription: "Gain {Block:diff()} Block." };
  const strings = { sections: { cards: { TEST: entry }, relics: { TEST: entry }, potions: { TEST: entry }, events: { TEST: entry } } };
  const types = [{ key: "TEST", id: "X.TEST", typeName: "Test" }];
  const cards = buildCardDb(strings, { cards: types });
  const game = buildGameDb(strings, { relics: types, potions: types, events: types });
  assert.equal(cards.cards.length, 1);
  assert.deepEqual(cards.cards[0].effectTags, ["block"]);
  assert.deepEqual(violations("data/x.json", { cards, game }), []);
});
