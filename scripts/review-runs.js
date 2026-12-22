"use strict";

// npm run review — офлайн-разбор решений по наградам в истории забегов.
//
//   npm run review                      последний забег + привычки за 20 забегов
//   npm run review -- --run 3           третий забег с конца
//   npm run review -- --run path.run    конкретный файл
//   npm run review -- --last 50         окно сводки по привычкам
//   npm run review -- --dir ./runs      искать .run в этом каталоге
//   npm run review -- --lang ru         язык отчёта (en | ru); без флага — язык HUD
//
// Только чтение истории и снимка Codex. Отчёт пишется в gitignored
// calibration/reviews/ — это личные данные игрока, их не коммитят и не шлют.

const fs = require("node:fs");
const path = require("node:path");

const { historyDirs, listRunFiles, readRun } = require("../src/advisor/review/run-history");
const {
  makeCommunity,
  reviewRun,
  summarizeHabits,
  renderReportMarkdown,
  renderTerminal
} = require("../src/advisor/review/run-review");
const { computeRunMetrics, makeDeckProfiler } = require("../src/advisor/review/run-metrics");
const { makeBenchmarks, coachRun, summarizeRunHabits } = require("../src/advisor/review/run-coaching");
const { getUpgradeStats } = require("../src/advisor/codex-extra");
const { LANGUAGES, setLanguage, tr } = require("../src/advisor/i18n");
const { loadSettings } = require("../src/advisor/settings");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const REVIEWS_DIR = path.join(PROJECT_ROOT, "calibration", "reviews");
const CODEX_SNAPSHOT_PATH = path.join(PROJECT_ROOT, "data", "codex-metrics.json");
const BENCHMARKS_PATH = path.join(PROJECT_ROOT, "data", "review-benchmarks.json");
const DEFAULT_LAST = 20;

function parseArgs(argv = []) {
  const opts = { run: null, last: DEFAULT_LAST, dir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--run") { opts.run = argv[i + 1] || null; i += 1; }
    else if (arg === "--last") { opts.last = Math.max(1, Number.parseInt(argv[i + 1], 10) || DEFAULT_LAST); i += 1; }
    else if (arg === "--dir") { opts.dir = argv[i + 1] || null; i += 1; }
    else if (arg === "--lang") { if (LANGUAGES.includes(argv[i + 1])) opts.lang = argv[i + 1]; i += 1; }
  }
  return opts;
}

// loadHistory — все читаемые забеги без дублей (одинаковые seed+build в двух
// каталогах истории), от новых к старым.
function loadHistory(dirs) {
  const seen = new Set();
  const runs = [];
  for (const file of listRunFiles(dirs)) {
    const run = readRun(file);
    if (!run || !Array.isArray(run.players)) continue;
    const key = run.seed != null ? `${run.seed}:${run.build_id}` : file;
    if (seen.has(key)) continue;
    seen.add(key);
    runs.push({ file, run });
  }
  const stamp = (r) => Number(r.run.start_time) || Number(path.basename(r.file).split(".")[0]) || 0;
  return runs.sort((a, b) => stamp(b) - stamp(a) || a.file.localeCompare(b.file));
}

function selectRun(history, runArg) {
  if (!runArg) return history[0] || null;
  if (/^\d+$/.test(runArg)) return history[Number(runArg) - 1] || null;
  const file = path.resolve(runArg);
  const run = readRun(file);
  return run && Array.isArray(run.players) ? { file, run } : null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_error) {
    return null;
  }
}

function readSnapshot() {
  return readJson(CODEX_SNAPSHOT_PATH);
}

function runCli(argv = []) {
  const opts = parseArgs(argv);
  setLanguage(opts.lang || loadSettings().language);
  const dirs = opts.dir ? [opts.dir] : historyDirs();
  const history = loadHistory(dirs);
  const target = selectRun(history, opts.run);
  if (!target) {
    console.log(history.length
      ? tr("review.runNotFound", { run: opts.run, n: history.length })
      : tr("review.noRunsIn", { dirs: dirs.join(", ") || tr("review.noFolders") }));
    process.exitCode = 1;
    return;
  }

  const snapshot = readSnapshot();
  if (!snapshot) console.log(tr("review.noSnapshot"));
  const community = makeCommunity(snapshot);
  const ctx = { community };

  const review = reviewRun(target.run, ctx);
  const window = history.slice(0, opts.last).map((h) => reviewRun(h.run, ctx));
  const summary = summarizeHabits(window, ctx);
  const windowInfo = { requested: opts.last };

  const benchSnapshot = readJson(BENCHMARKS_PATH);
  const bench = makeBenchmarks(benchSnapshot);
  const metricsCtx = { profile: makeDeckProfiler(), upgradeStats: getUpgradeStats };
  const metrics = computeRunMetrics(target.run, metricsCtx);
  const coaching = { metrics, result: coachRun(metrics, { benchmarks: bench }), bench };
  const runHabits = summarizeRunHabits(history.slice(0, opts.last).map((h) => computeRunMetrics(h.run, metricsCtx)), { benchmarks: bench });

  const md = renderReportMarkdown({ review, summary, windowInfo, community, coaching, runHabits });
  fs.mkdirSync(REVIEWS_DIR, { recursive: true });
  const stamp = review.meta.startTime || path.basename(target.file).split(".")[0];
  const name = `review-${stamp}-${review.meta.character.toLowerCase()}.md`;
  const reportPath = path.join(REVIEWS_DIR, name);
  fs.writeFileSync(reportPath, md, "utf8");
  fs.writeFileSync(path.join(REVIEWS_DIR, "latest.md"), md, "utf8");

  if (!benchSnapshot) console.log(tr("review.noBenchmarks"));
  console.log(renderTerminal({ review, summary, windowInfo, coaching, runHabits, reportPath: path.relative(PROJECT_ROOT, reportPath) }));
}

module.exports = { parseArgs, loadHistory, selectRun };

if (require.main === module) {
  runCli(process.argv.slice(2));
}
