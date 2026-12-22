const fs = require("node:fs");
const path = require("node:path");
const { DEFAULT_CARD_REWARD_TELEMETRY_PATH } = require("../src/advisor/telemetry");

// OBS-02: офлайновый, read-only Node CLI для агрегации JSONL-телеметрии решений.
// Zero deps (только node:fs/node:path), без save-мутаций, без сети, без shell.
// Per-line try/catch JSON.parse — толерируем битую/частично записанную строку,
// как game-save (`if (!save) continue;`) / safe-json (try/catch fallback): пропускаем,
// не падаем. Зеркалит структуру test/ocr-smoke.test.js (top-level run + console.log).
// Русские комментарии.

function incrementCount(map, key) {
  if (key === null || key === undefined) return;
  const k = String(key);
  map[k] = (map[k] || 0) + 1;
}

// Агрегатор. Принимает { inputPath } (или строку-путь для удобства CLI).
// Возвращает сводку решений: total, byEventType, byScreenType, byTier, agreement,
// skipped (число пропущенных битых строк). Никогда не пишет во входной файл.
function aggregate(options = {}) {
  const inputPath = typeof options === "string" ? options : options.inputPath;
  if (!inputPath) {
    throw new Error("aggregate: inputPath is required");
  }

  const raw = fs.readFileSync(inputPath, "utf8");
  const lines = raw.split("\n").filter(Boolean);

  const records = [];
  let skipped = 0;
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      // Битая/частично записанная строка — пропускаем (game-save толерантность).
      skipped += 1;
    }
  }

  const byEventType = {};
  const byScreenType = {};
  const byTier = {};
  let agreed = 0;
  let disagreed = 0;

  for (const record of records) {
    incrementCount(byEventType, record.eventType);
    incrementCount(byScreenType, record.screenType);

    const ranked = Array.isArray(record.recommendation?.ranked) ? record.recommendation.ranked : [];
    for (const entry of ranked) {
      incrementCount(byTier, entry?.tier);
    }

    // Agreement: только для accepted-записей с известным acceptedPick.
    if (record.eventType === "accepted" && record.acceptedPick != null) {
      if (record.acceptedPick === record.recommendation?.pick) {
        agreed += 1;
      } else {
        disagreed += 1;
      }
    }
  }

  return {
    total: records.length,
    skipped,
    byEventType,
    byScreenType,
    byTier,
    agreement: { agreed, disagreed }
  };
}

// Валидация пути: должен существовать и быть файлом (Security V5/V12 — pure fs, no shell).
function assertReadableFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} not found: ${filePath}`);
  }
  if (!fs.statSync(filePath).isFile()) {
    throw new Error(`${label} is not a file: ${filePath}`);
  }
}

function parseArgs(argv) {
  const args = { inputPath: null, outPath: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--input") {
      args.inputPath = argv[i + 1];
      i += 1;
    } else if (arg === "--out") {
      args.outPath = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

function run(argv) {
  const args = parseArgs(argv);
  const inputPath = args.inputPath || DEFAULT_CARD_REWARD_TELEMETRY_PATH;

  assertReadableFile(inputPath, "telemetry input");

  if (args.outPath) {
    // --out родительская директория должна существовать (валидируем без shell).
    const outDir = path.dirname(path.resolve(args.outPath));
    if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
      throw new Error(`output directory not found: ${outDir}`);
    }
  }

  const summary = aggregate({ inputPath });
  const json = `${JSON.stringify(summary, null, 2)}\n`;

  if (args.outPath) {
    fs.writeFileSync(args.outPath, json);
  } else {
    process.stdout.write(json);
  }

  return summary;
}

if (require.main === module) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(`aggregate-telemetry: ${error?.message || error}`);
    process.exitCode = 1;
  }
}

module.exports = { aggregate, run };
