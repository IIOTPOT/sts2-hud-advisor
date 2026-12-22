const fs = require("node:fs");
const path = require("node:path");
const { potionTextFacts } = require("../src/advisor/text-signals");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const EXTRACTED_PATH = path.join(PROJECT_ROOT, "data", "extracted-game-strings.json");
const ASSEMBLY_PATH = path.join(PROJECT_ROOT, "data", "assembly-game-types.json");
const DATA_DIR = path.join(PROJECT_ROOT, "data");
const OLD_CARD_DB_PATH = path.join(DATA_DIR, "generated-card-db.json");

const TAG_INFERENCE_RULES = {
  relics: [
    ["heal", /\bheal\b|\brecover\b|\bregenerate\b/],
    ["block", /\bblock\b/],
    ["strength", /\bstrength\b/],
    ["draw", /\bdraw\b/],
    ["energy", /\benergy\b/],
    ["dexterity", /\bdexterity\b/],
    ["max-hp", /\bmax hp\b|\bmaximum hp\b/],
    ["gold", /\bgold\b/],
    ["potion", /\bpotion\b/],
    ["hp-cost", /\bhp\b.*\bcost\b|\blose\b.*\bhp\b/],
    ["damage", /\bdamage\b/],
    ["combat-start", /\bstart of each combat\b|\bbeginning of combat\b/],
    ["thorns", /\bthorns\b/],
    ["retain", /\bretain\b/],
    ["ethereal", /\bethereal\b/],
    ["exhaust", /\bexhaust\b/]
  ],
  potions: [
    ["strength", /\bstrength\b/],
    ["block", /\bblock\b/],
    ["energy", /\benergy\b/],
    ["damage", /\bdamage\b/],
    ["dexterity", /\bdexterity\b/],
    ["heal", /\bheal\b|\brecover\b/],
    ["poison", /\bpoison\b/],
    ["draw", /\bdraw\b/],
    ["vulnerable", /\bvulnerable\b/],
    ["weak", /\bweak\b/],
    ["hp", /\bhp\b|\bhealth\b/]
  ],
  events: [
    ["gold", /\bgold\b/],
    ["hp", /\bhp\b|\bhealth\b/],
    ["heal", /\bheal\b/],
    ["curse", /\bcurse\b|\bdoubt\b|\bdebt\b/],
    ["damage", /\bdamage\b/],
    ["card", /\bcard\b/],
    ["relic", /\brelic\b/],
    ["potion", /\bpotion\b/],
    ["remove", /\bremove\b|\bdelete\b/],
    ["transform", /\btransform\b/],
    ["upgrade", /\bupgrade\b/],
    ["cost", /\bcost\b/]
  ],
  monsters: [
    ["minion", /\bminion\b/],
    ["elite", /\belite\b/],
    ["boss", /\bboss\b/],
    ["attack", /\battack\b/],
    ["block", /\bblock\b/],
    ["debuff", /\bdebuff\b/],
    ["buff", /\bbuff\b/]
  ]
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function inferTagsFor(section, description) {
  const text = String(description || "").toLowerCase();
  const rules = TAG_INFERENCE_RULES[section] || [];
  return rules.filter(([, pattern]) => pattern.test(text)).map(([tag]) => tag);
}

function descriptionText(entry) {
  return [entry.description, entry.smartDescription, entry.title]
    .filter(Boolean)
    .join(" ");
}

function normalizeKey(key) {
  return String(key || "").replace(/^(CARD|RELIC|POTION|EVENT|MONSTER|ENCOUNTER|POWER|INTENT)\./, "");
}

function assemblyByKey(types) {
  if (!types || !types.length) return new Map();
  return new Map(types.map((t) => [normalizeKey(t.key || t.id), t]));
}

function buildEntityDb({ section, entries, assembly, extracted }) {
  const types = assembly[section] || [];
  const byKey = assemblyByKey(types);

  const entityTypes = Object.entries(entries)
    .filter(([key]) => byKey.has(key))
    .map(([key, entry]) => {
      const assemblyType = byKey.get(key) || null;
      const desc = descriptionText(entry);
      const tags = inferTagsFor(section, desc);
      return {
        id: assemblyType?.id || `${sectionPrefix(section)}.${key}`,
        key,
        name: entry.title || key,
        tags: [...new Set(tags)],
        // Facts instead of the text: the text belongs to the game and must not get into git.
        ...(section === "potions" ? potionTextFacts(entry.description) : {}),
        assemblyType: assemblyType?.typeName || null
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    generatedAt: new Date().toISOString(),
    source: {
      gameVersion: extracted.source?.release?.version || null,
      [section]: entityTypes.length,
      extractedStringsAt: extracted.extractedAt || null,
      assemblyExtractedAt: assembly?.extractedAt || null,
      release: extracted.source?.release || null
    },
    [section]: entityTypes
  };
}

function sectionPrefix(section) {
  const map = {
    cards: "CARD",
    relics: "RELIC",
    potions: "POTION",
    events: "EVENT",
    monsters: "MONSTER",
    encounters: "ENCOUNTER",
    powers: "POWER",
    intents: "INTENT"
  };
  return map[section] || section.toUpperCase();
}

function outputPathFor(section) {
  if (section === "cards") {
    return OLD_CARD_DB_PATH;
  }
  return path.join(DATA_DIR, `generated-${section}-db.json`);
}

function buildGameDb(extracted, assembly) {
  const sections = ["relics", "potions", "events", "monsters", "encounters", "powers", "intents"];
  const results = {};

  for (const section of sections) {
    const db = buildEntityDb({
      section,
      entries: extracted.sections?.[section] || {},
      assembly,
      extracted
    });
    results[section] = db;
  }

  return results;
}

// monsters/encounters с реальными HP и составом боёв собирает
// scripts/extract-monster-stats.py из декомпиляции sts2.dll (ilspycmd).
// Строковая сборка знает только имена, поэтому такие файлы не затираем.
function isDecompiledDb(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const existing = readJson(filePath);
  return /ilspycmd/i.test(String(existing?.source?.from || ""));
}

function writeResults(results) {
  for (const [section, db] of Object.entries(results)) {
    const outputPath = outputPathFor(section);
    if (isDecompiledDb(outputPath)) {
      console.log(`  ${section}: skipped (decompiled DB kept; rebuild via extract-monster-stats.py)`);
      continue;
    }
    writeJson(outputPath, db);
    const count = (db[section] || []).length;
    console.log(`  ${section}: ${count} → ${path.relative(DATA_DIR, outputPath)}`);
  }
}

if (require.main === module) {
  const extracted = readJson(EXTRACTED_PATH);
  const assembly = readJson(ASSEMBLY_PATH);

  const results = buildGameDb(extracted, assembly);
  writeResults(results);

  // Also rebuild cards using the original build-card-db.js for backward compat
  const { buildCardDb } = require("./build-card-db");
  const ASSEMBLY_CARDS_PATH = path.join(PROJECT_ROOT, "data", "assembly-card-types.json");
  const assemblyCards = (() => {
    if (fs.existsSync(ASSEMBLY_CARDS_PATH)) return readJson(ASSEMBLY_CARDS_PATH);
    return null;
  })();
  const cardDb = buildCardDb(extracted, assemblyCards);
  writeJson(OLD_CARD_DB_PATH, cardDb);
  console.log(`  cards: ${cardDb.cards.length} → data/generated-card-db.json`);

  const total = Object.values(results).reduce((sum, db) => {
    const key = Object.keys(db.source).find(k => k !== "gameVersion" && k !== "extractedStringsAt" && k !== "assemblyExtractedAt" && k !== "release");
    return sum + (db[key]?.length || 0);
  }, 0) + cardDb.cards.length;
  console.log(`Total: ${total}`);
}

module.exports = { buildGameDb };
