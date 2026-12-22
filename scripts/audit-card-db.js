const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-card-db.json");
const ASSEMBLY_PATH = path.join(PROJECT_ROOT, "data", "assembly-card-types.json");
const CURATED_PATH = path.join(PROJECT_ROOT, "data", "cards.json");
const AUTO_PRIORS_PATH = path.join(PROJECT_ROOT, "data", "auto-card-priors.json");

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return fallback;
  }
}

function normalizeKey(value) {
  return String(value || "").replace(/^CARD\./, "");
}

function sortedDifference(left, right) {
  return [...left].filter((value) => !right.has(value)).sort();
}

function sample(items, limit = 20) {
  return items.slice(0, limit);
}

function main() {
  const generated = readJson(GENERATED_PATH, { cards: [], source: {} });
  const assembly = readJson(ASSEMBLY_PATH, { cards: [], typeCount: 0 });
  const curated = readJson(CURATED_PATH, []);
  const autoPriors = readJson(AUTO_PRIORS_PATH, { cards: [] });

  const generatedKeys = new Set(generated.cards.map((card) => normalizeKey(card.key || card.id)));
  const assemblyKeys = new Set(assembly.cards.map((card) => normalizeKey(card.key || card.id)));
  const curatedNames = new Set(curated.map((card) => card.name).filter(Boolean));
  const autoPriorKeys = new Set(autoPriors.cards.map((card) => normalizeKey(card.id)));

  const missingGeneratedKeys = sortedDifference(assemblyKeys, generatedKeys);
  const extraGeneratedKeys = sortedDifference(generatedKeys, assemblyKeys);
  const missingAutoPriorKeys = sortedDifference(generatedKeys, autoPriorKeys);
  const extraAutoPriorKeys = sortedDifference(autoPriorKeys, generatedKeys);
  const generatedUnknownClass = generated.cards
    .filter((card) => !card.class || card.class === "Unknown")
    .map((card) => `${card.key}:${card.name}`)
    .sort();
  const generatedWithoutMechanics = generated.cards
    .filter((card) => !(card.mechanicTags || []).length)
    .map((card) => `${card.key}:${card.name}`)
    .sort();
  const curatedMissingGenerated = curated
    .filter((card) => card.name && !generated.cards.some((generatedCard) => generatedCard.name === card.name))
    .map((card) => card.name)
    .sort();

  const summary = {
    release: generated.source?.release?.version || null,
    assemblyTypes: assembly.typeCount || assembly.cards.length,
    generatedCards: generated.cards.length,
    autoPriorCards: autoPriors.cards.length,
    curatedCards: curatedNames.size,
    missingGeneratedCards: missingGeneratedKeys.length,
    extraGeneratedCards: extraGeneratedKeys.length,
    missingAutoPriorCards: missingAutoPriorKeys.length,
    extraAutoPriorCards: extraAutoPriorKeys.length,
    generatedUnknownClass: generatedUnknownClass.length,
    generatedWithoutMechanics: generatedWithoutMechanics.length,
    samples: {
      missingGeneratedKeys: sample(missingGeneratedKeys),
      extraGeneratedKeys: sample(extraGeneratedKeys),
      missingAutoPriorKeys: sample(missingAutoPriorKeys),
      extraAutoPriorKeys: sample(extraAutoPriorKeys),
      generatedUnknownClass: sample(generatedUnknownClass),
      generatedWithoutMechanics: sample(generatedWithoutMechanics),
      curatedMissingGenerated: sample(curatedMissingGenerated)
    }
  };

  console.log(JSON.stringify(summary, null, 2));

  if (
    missingGeneratedKeys.length
    || extraGeneratedKeys.length
    || missingAutoPriorKeys.length
    || extraAutoPriorKeys.length
    || curatedMissingGenerated.length
  ) {
    process.exitCode = 1;
  }
}

main();
