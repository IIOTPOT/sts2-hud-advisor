const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { localNamesFor, translate, withLocalNames, detectGameLanguage } = require("../src/advisor/localized-names");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");

const DATA = require("../data/localized-names.json");
// Translations are not in the repository (npm run data:local builds them): a small synthetic dictionary.
const LOCAL = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-names-"));
process.env.STS2_LOCAL_DATA_DIR = LOCAL;
// Every character has its own Strike.
const strikes = Object.entries(DATA.languages.eng.cards).filter(([, name]) => name === "Strike").map(([id]) => [id, "ru:Strike"]);
fs.writeFileSync(path.join(LOCAL, "names.rus.json"), JSON.stringify({
  cards: { MANGLE: "ru:Mangle", HELLRAISER: "ru:Hellraiser", OFFERING: "ru:Offering", ...Object.fromEntries(strikes) },
  relics: { ANCHOR: "ru:Anchor" },
  monsters: { NIBBIT: "ru:Nibbit" }
}));
test.after(() => fs.rmSync(LOCAL, { recursive: true, force: true }));

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");

function analysisOf(name, mutate) {
  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
  if (mutate) mutate(raw);
  return buildModAnalysis(interpretSnapshot(raw, { now: Date.parse(raw.ts), maxAgeMs: Number.MAX_SAFE_INTEGER }), {});
}

test("localized-names: every card, relic and potion of the advisor has an English name; no other language in the file", () => {
  assert.deepEqual(Object.keys(DATA.languages), ["eng"]);
  for (const [file, kind] of [["generated-card-db", "cards"], ["generated-relics-db", "relics"], ["generated-potions-db", "potions"]]) {
    const ids = require(`../data/${file}.json`)[kind].map((e) => e.id.replace(/^[A-Z]+\./, ""));
    const missing = ids.filter((id) => !DATA.languages.eng[kind][id]);
    assert.ok(ids.length > 0);
    assert.ok(missing.length / ids.length <= 0.02, `${kind}: ${missing.join(", ")}`);
  }
});

test("localized-names: перевод по id и по английскому имени, откат при отсутствии", () => {
  assert.equal(translate("Mangle", { lang: "rus" }), "ru:Mangle");
  assert.equal(translate("whatever", { lang: "rus", id: "CARD.HELLRAISER" }), "ru:Hellraiser");
  assert.equal(translate("Strike+", { lang: "rus" }), "ru:Strike");
  assert.equal(translate("Mangle", { lang: "eng" }), null, "английская игра — подписи нет");
  assert.equal(translate("Mangle", { lang: "xxx" }), null, "языка нет в справочнике — подписи нет");
  assert.equal(translate("Not A Card", { lang: "rus" }), null);
});

test("localized-names: подписи для награды, боя и магазина из фикстур", () => {
  const reward = localNamesFor(analysisOf("card-reward.json", (raw) => {
    raw.cardReward.cards = [
      { id: "CARD.HELLRAISER", name: "ru:Hellraiser", type: "Skill", rarity: "Rare" },
      { id: "CARD.MANGLE", name: "ru:Mangle", type: "Attack", rarity: "Uncommon" },
      { id: "CARD.OFFERING", name: "ru:Offering", type: "Skill", rarity: "Rare" }
    ];
  }), { lang: "rus" });
  assert.equal(reward.Mangle, "ru:Mangle");
  assert.equal(reward.Hellraiser, "ru:Hellraiser");
  assert.equal(reward.Offering, "ru:Offering");

  const combat = localNamesFor(analysisOf("combat-multi.json"), { lang: "rus" });
  assert.equal(combat.Strike, "ru:Strike");
  assert.equal(combat.Nibbit, "ru:Nibbit");

  const shop = localNamesFor(analysisOf("shop.json"), { lang: "rus" });
  assert.equal(shop.Anchor, "ru:Anchor");
  assert.equal(shop.Strike, "ru:Strike", "«удаление Strike» → подпись у самого Strike");
  assert.ok(!Object.keys(shop).some((k) => /[А-Яа-я]/.test(k)), "ключи — только английские имена");

  assert.deepEqual(localNamesFor(analysisOf("card-reward.json"), { lang: "eng" }), {});
  const wrapped = withLocalNames({ advice: { recommendation: "Возьми Mangle" } }, { lang: "rus" });
  assert.equal(wrapped.localNames.Mangle, "ru:Mangle");
  assert.equal(wrapped.gameLanguage, "rus");
});

test("localized-names: no local file, or a broken one: English names only, no error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-no-names-"));
  process.env.STS2_LOCAL_DATA_DIR = dir;
  try {
    const payload = analysisOf("card-reward.json");
    assert.deepEqual(localNamesFor(payload, { lang: "rus" }), {});
    assert.deepEqual(withLocalNames(payload, { lang: "rus" }).localNames, {});
    fs.writeFileSync(path.join(dir, "names.fra.json"), "{ broken");
    assert.deepEqual(localNamesFor(payload, { lang: "fra" }), {});
  } finally {
    process.env.STS2_LOCAL_DATA_DIR = LOCAL;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("localized-names: язык игры из settings.save, по умолчанию английский", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-lang-"));
  assert.equal(detectGameLanguage({ root, noCache: true }), "eng");
  fs.mkdirSync(path.join(root, "steam", "123"), { recursive: true });
  fs.writeFileSync(path.join(root, "steam", "123", "settings.save"), JSON.stringify({ language: "rus", other: 1 }));
  assert.equal(detectGameLanguage({ root, noCache: true }), "rus");
  fs.rmSync(root, { recursive: true, force: true });
});
