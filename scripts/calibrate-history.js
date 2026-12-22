"use strict";

// Diagnostic-only retrospective reward-advisor calibration harness (260608-igy).
//
// DIAGNOSTIC ONLY — this module is strictly READ-ONLY over every scoring source
// (reward-scorer.js, data/cards*.json, card-priors). It never imports-to-mutate
// and never writes to data/ or src/. Its sole output is a report under the
// gitignored calibration/ directory. It does NOT auto-tune any weight.
//
// It mines the player's historical Godot `.run` files, reconstructs the deck
// state at each reward decision (FLOOR-INDEXED — see <run_schema> in the plan;
// there is NO "starter = floor_added_to_deck===1" rule, that is verified WRONG
// because act0/point0 gains also carry floor 1), replays the project's
// reward-scorer over the actually-offered cards, and reports where the advisor
// agrees/disagrees with the player's real picks — segmented and per-card.
//
// Agreement with winning picks is a PROXY, not ground truth: survivorship +
// selection bias, correlation != causation, and player picks may be suboptimal
// yet still win. Disagreement is a LEAD to inspect, never a verdict.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Ядро воспроизведения и чтение истории вынесены в src/advisor/review/ (общие с
// офлайн-тренером scripts/review-runs.js); поведение не изменилось.
const {
  asArray,
  nameFor,
  keyFromGameId,
  reconstructDeckTimeline,
  replayDecision,
  communityTopId
} = require("../src/advisor/review/run-replay");
const { historyDirs, listRunFiles, readRun } = require("../src/advisor/review/run-history");
const {
  SKIP,
  COMMUNITY_SKIP_MAJORITY,
  COMMUNITY_SKIP_MIN_ACT,
  isRewardScreen,
  makeCommunity,
  normalizeCharacter
} = require("../src/advisor/review/run-review");

const { scoreRewardCards } = require("../src/advisor/reward-scorer");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CODEX_SNAPSHOT_PATH = path.join(PROJECT_ROOT, "data", "codex-metrics.json");
const CALIBRATION_DIR = path.join(PROJECT_ROOT, "calibration");
const STARTER_COUNT_EXPECTED = 10; // STS2 starter deck ~10 cards.
const STARTER_COUNT_VARIANCE = 3;  // allow 7..13 before flagging drift.
const LOW_N = 10;                  // aggregates with n < LOW_N are "insufficient".

function readCodexSnapshot() {
  try {
    return JSON.parse(fs.readFileSync(CODEX_SNAPSHOT_PATH, "utf8"));
  } catch (_error) {
    return null;
  }
}

// --- core: segment aggregation ---------------------------------------------

// aggregate — groups decision-results by keyFn(result) -> segment string and
// returns { [segment]: { n, agreements, agreementRate } }.
function aggregate(results = [], keyFn) {
  const map = {};
  for (const r of asArray(results)) {
    const key = String(keyFn(r));
    if (!map[key]) map[key] = { n: 0, agreements: 0, agreementRate: 0 };
    map[key].n += 1;
    if (r.agree) map[key].agreements += 1;
  }
  for (const key of Object.keys(map)) {
    const seg = map[key];
    seg.agreementRate = seg.n ? seg.agreements / seg.n : 0;
    seg.insufficient = seg.n < LOW_N;
  }
  return map;
}

// --- core: per-card over/under-rating leads (keyed on raw CARD.X id) --------

// perCardLeads — for each offered card id, counts how often the advisor ranked
// it ABOVE the player's actual pick (over-rated) vs BELOW (under-rated). Keyed
// strictly on the raw CARD.X id (titleFromGameId merges distinct cards, so it is
// presentation-only). Returns a list sorted by n DESCENDING (NOT by agreement).
function perCardLeads(results = []) {
  const byId = new Map();
  for (const r of asArray(results)) {
    const playerRank = r.playerPickRank;
    if (playerRank == null) continue;
    const ranks = r.advisorRanksById || {};
    for (const id of asArray(r.offeredIds)) {
      if (id == null || id === r.playerPickId) continue;
      const rank = ranks[id];
      if (rank == null) continue;
      if (!byId.has(id)) {
        byId.set(id, { id, name: nameFor(id), n: 0, overRated: 0, underRated: 0 });
      }
      const lead = byId.get(id);
      lead.n += 1;
      // Lower rank index = ranked higher by advisor. If the advisor put this
      // OTHER card above the player's actual pick, that is an over-rating lead.
      if (rank < playerRank) lead.overRated += 1;
      else if (rank > playerRank) lead.underRated += 1;
    }
  }
  return [...byId.values()].sort((a, b) => b.n - a.n);
}

// --- core: skip advice vs community / player ---------------------------------

// skipComparison — выбор с учётом пропуска для одного решения. Пропуск
// сообщества оценивается как у офлайн-тренера: 1 − сумма долей взятия
// показанных карт (на экране берут не больше одной). «Выбор сообщества» —
// пропуск, если такой набор пропускают ≥50% и это акт 2+ (доля взятия Codex
// не разделена по этажам, а в акте 1 карты берут заметно чаще среднего),
// иначе карта с наибольшим Elo. Ничего не меняет в оценщике.
function skipComparison({ decision = {}, replay = {}, full = {}, community = null }) {
  const act = Number(decision.actIndex) + 1;
  const offeredIds = asArray(decision.offeredIds);
  const advisorSkip = !full || full.pick === null || full.pick === undefined;
  const playerSkip = !decision.playerPickId;
  const advisorChoice = advisorSkip ? SKIP : replay.advisorTopId;
  const playerChoice = playerSkip ? SKIP : decision.playerPickId;
  const cmp = community && community.available
    ? community.compare(offeredIds, normalizeCharacter(decision.character))
    : null;
  let communityChoice = null;
  if (cmp) {
    let bestCard = offeredIds[0];
    for (const id of offeredIds) if (cmp.elos[id] > cmp.elos[bestCard]) bestCard = id;
    communityChoice = cmp.skipShare >= COMMUNITY_SKIP_MAJORITY && act >= COMMUNITY_SKIP_MIN_ACT
      ? SKIP
      : bestCard;
  }
  return {
    rewardScreen: isRewardScreen(decision),
    advisorSkip,
    playerSkip,
    advisorChoice,
    playerChoice,
    communityChoice,
    communitySkipShare: cmp ? cmp.skipShare : null,
    choiceAgreePlayer: advisorChoice === playerChoice,
    choiceAgreeCommunity: communityChoice === null ? null : advisorChoice === communityChoice
  };
}

// skipAggregate — доли пропуска и согласие выбора (с учётом пропуска) по
// сегментам. Только обычные экраны наград (без магазина/Ancient).
function skipAggregate(results = [], keyFn) {
  const map = {};
  for (const r of asArray(results)) {
    if (!r.rewardScreen) continue;
    const key = String(keyFn(r));
    if (!map[key]) {
      map[key] = {
        n: 0, advisorSkips: 0, playerSkips: 0,
        communityKnown: 0, communitySkipShareSum: 0, communityChoiceSkips: 0,
        agreeCommunity: 0, agreePlayer: 0
      };
    }
    const seg = map[key];
    seg.n += 1;
    if (r.advisorSkip) seg.advisorSkips += 1;
    if (r.playerSkip) seg.playerSkips += 1;
    if (r.choiceAgreePlayer) seg.agreePlayer += 1;
    if (r.communityChoice !== null && r.communityChoice !== undefined) {
      seg.communityKnown += 1;
      seg.communitySkipShareSum += Number(r.communitySkipShare) || 0;
      if (r.communityChoice === SKIP) seg.communityChoiceSkips += 1;
      if (r.choiceAgreeCommunity) seg.agreeCommunity += 1;
    }
  }
  for (const seg of Object.values(map)) {
    seg.advisorSkipRate = seg.n ? seg.advisorSkips / seg.n : 0;
    seg.playerSkipRate = seg.n ? seg.playerSkips / seg.n : 0;
    seg.communitySkipShare = seg.communityKnown ? seg.communitySkipShareSum / seg.communityKnown : null;
    seg.communityChoiceSkipRate = seg.communityKnown ? seg.communityChoiceSkips / seg.communityKnown : null;
    seg.choiceAgreementCommunity = seg.communityKnown ? seg.agreeCommunity / seg.communityKnown : null;
    seg.choiceAgreementPlayer = seg.n ? seg.agreePlayer / seg.n : 0;
    seg.insufficient = seg.n < LOW_N;
  }
  return map;
}

// --- data-quality signals (never throw) ------------------------------------

// replayedDeckMatchesFinal — compares the fully-replayed deck (all final-deck
// card names, multiset) against players[0].deck. Trivially true here because the
// timeline is reconstructed FROM the final deck; it exists as an explicit
// data-quality assertion so corruption (e.g. a filter that drops cards) surfaces.
function replayedDeckMatchesFinal(run = {}) {
  const player = asArray(run.players)[0] || {};
  const finalDeck = asArray(player.deck);
  const expected = finalDeck.map((c) => nameFor(c.id)).sort();
  // Replayed = every card with floor < (maxFloor + 1) = the whole deck.
  const replayed = finalDeck
    .filter((c) => Number.isFinite(Number(c.floor_added_to_deck)))
    .map((c) => nameFor(c.id))
    .sort();
  if (expected.length !== replayed.length) return false;
  return expected.every((name, i) => name === replayed[i]);
}

// starterSanityFlag — true when the deck-reconstruction looks SANE (so a TRUE
// here is "no anomaly"). It detects the BLOCKER failure mode: (a) the earliest
// reconstructed deck is within variance of the expected starter count, AND
// (b) there is NO overlap between act0/point0 cards_gained and cards counted as
// "pre-floor-1" (which must be the empty set). Returns false when an anomaly is
// detected so the report can surface the flag rate. Never throws.
function starterSanityFlag(run = {}) {
  try {
    const player = asArray(run.players)[0] || {};
    const finalDeck = asArray(player.deck);
    // (b) pre-floor-1 set must be empty (floor < 1 never matches a floor-1 gain).
    const preFloor1 = finalDeck.filter((c) => Number(c.floor_added_to_deck) < 1);
    if (preFloor1.length > 0) return false;
    // act0/point0 cards_gained must NOT appear in any pre-floor-1 set (it is
    // empty, so any overlap is impossible — this proves the BLOCKER is detectable).
    const firstPoint = asArray(asArray(run.map_point_history)[0])[0];
    const firstStat = asArray(firstPoint?.player_stats)[0] || {};
    const gainedIds = new Set(
      asArray(firstStat.cards_gained).map((g) => g?.card?.id).filter(Boolean)
    );
    const preFloor1Ids = new Set(preFloor1.map((c) => c.id));
    for (const id of gainedIds) {
      if (preFloor1Ids.has(id)) return false;
    }
    // (a) earliest deck (cards with the minimum floor) within starter variance.
    const floors = finalDeck.map((c) => Number(c.floor_added_to_deck)).filter(Number.isFinite);
    if (!floors.length) return true; // no cards → nothing to flag
    const minFloor = Math.min(...floors);
    const earliestCount = finalDeck.filter((c) => Number(c.floor_added_to_deck) === minFloor).length;
    const drift = Math.abs(earliestCount - STARTER_COUNT_EXPECTED);
    return drift <= STARTER_COUNT_VARIANCE;
  } catch (_error) {
    return false;
  }
}

module.exports = {
  communityTopId,
  reconstructDeckTimeline,
  replayDecision,
  aggregate,
  skipComparison,
  skipAggregate,
  perCardLeads,
  replayedDeckMatchesFinal,
  starterSanityFlag,
  nameFor,
  keyFromGameId,
  PROJECT_ROOT,
  CALIBRATION_DIR,
  LOW_N
};

// --- CLI driver -------------------------------------------------------------

function pct(rate) {
  return `${(Number(rate) * 100).toFixed(1)}%`;
}

// CAVEATS — the full methodology caveat block. Reproduced verbatim in the report
// header AND above every leads table (the plan forbids abbreviating it).
const CAVEATS = [
  "DIAGNOSTIC ONLY — not auto-tuning. This report changes NO scoring weight.",
  "Agreement with the player's winning picks is a PROXY, not ground truth:",
  "  - survivorship bias: only runs that reached each decision are here;",
  "  - selection bias: the offered cards were not randomized;",
  "  - correlation != causation: agreeing with a winning pick does not prove the advice caused the win;",
  "  - the player's pick may be suboptimal yet the run still won.",
  "Low-n aggregates (n < 10) are flagged 'insufficient' and must not be read as signal.",
  "Leads are sorted by n (sample size), NOT by raw agreement.",
  "Segment by build_id: v0.99.1 is OLD balance — do not pool across balance patches.",
  "A disagreement is a LEAD to inspect, NOT a verdict that the advisor is wrong.",
  "Relic modeling: relics-so-far are reconstructed by accumulating relic_choices/",
  "ancient_choice picks in walk order (player_stats has no relics array). If that",
  "accumulation under-credits a relic synergy, the affected leads carry a",
  "systematic under-credit bias."
];

function caveatBlock(prefix = "> ") {
  return CAVEATS.map((line) => `${prefix}${line}`).join("\n");
}

function parseArgs(argv) {
  const opts = { scanDir: null, build: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--build") {
      opts.build = argv[i + 1];
      i += 1;
    } else if (!arg.startsWith("--") && !opts.scanDir) {
      opts.scanDir = arg;
    }
  }
  return opts;
}

// processRuns — parse + replay each run, returning all decision-results plus
// run-level data-quality counters and a skipped-file count.
function processRuns(files, opts) {
  const results = [];
  const seen = new Set();
  let skipped = 0;
  let runs = 0;
  let deckMismatch = 0;
  let starterFlagged = 0;
  const codexSnapshot = opts.codexSnapshot === undefined ? readCodexSnapshot() : opts.codexSnapshot;
  const community = makeCommunity(codexSnapshot);

  for (const filePath of files) {
    const run = readRun(filePath);
    if (!run || !Array.isArray(run.players)) { skipped += 1; continue; }
    if (opts.build && run.build_id !== opts.build) continue;
    const dedupeKey = run.seed != null ? `${run.seed}:${run.build_id}` : filePath;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    runs += 1;

    if (!replayedDeckMatchesFinal(run)) deckMismatch += 1;
    if (!starterSanityFlag(run)) starterFlagged += 1;

    const player = run.players[0] || {};
    const outcome = run.win ? "win" : run.was_abandoned ? "abandoned" : "loss";
    const character = nameFor(player.character);
    const buildId = run.build_id || "unknown";

    for (const decision of reconstructDeckTimeline(run)) {
      let full = null;
      const replay = replayDecision(decision, {
        scoreRewardCards: (names, state) => {
          full = scoreRewardCards(names, state) || {};
          return full;
        }
      });
      const communityTop = communityTopId(replay.offeredIds, decision.character, codexSnapshot);
      results.push({
        ...replay,
        ...skipComparison({ decision, replay, full, community }),
        communityTopId: communityTop,
        communityAgree: communityTop && replay.advisorTopId ? replay.advisorTopId === communityTop : null,
        outcome,
        build_id: buildId,
        character,
        act: decision.actIndex + 1
      });
    }
  }
  return { results, skipped, runs, deckMismatch, starterFlagged };
}

// renderSegment — markdown table for one aggregate dimension.
function renderSegment(title, map) {
  const lines = [`### ${title}`, "", "| segment | n | agree | rate |", "| --- | --- | --- | --- |"];
  for (const key of Object.keys(map).sort()) {
    const s = map[key];
    const flag = s.insufficient ? " (insufficient n<10)" : "";
    lines.push(`| ${key} | ${s.n} | ${s.agreements} | ${pct(s.agreementRate)}${flag} |`);
  }
  return lines.join("\n") + "\n";
}

// renderLeads — markdown table for over/under-rated leads (caveat-prefixed).
function renderLeads(title, leads) {
  const lines = [`### ${title}`, "", caveatBlock(), "", "| CARD.X id | name | n | over-rated | under-rated |", "| --- | --- | --- | --- | --- |"];
  for (const l of leads) {
    lines.push(`| ${l.id} | ${l.name} | ${l.n} | ${l.overRated} | ${l.underRated} |`);
  }
  return lines.join("\n") + "\n";
}

function pctOrNa(rate) {
  return rate === null || rate === undefined ? "n/a" : pct(rate);
}

// renderSkipSegment — пропуски и согласие выбора с учётом пропуска.
function renderSkipSegment(title, map) {
  const lines = [
    `### ${title}`,
    "",
    "| segment | n | advisor skip | player skip | community skip (est.) | community-choice skip | choice agree community | choice agree player |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const key of Object.keys(map).sort()) {
    const s = map[key];
    const flag = s.insufficient ? " (insufficient n<10)" : "";
    lines.push(`| ${key}${flag} | ${s.n} | ${pct(s.advisorSkipRate)} | ${pct(s.playerSkipRate)} | ${pctOrNa(s.communitySkipShare)} | ${pctOrNa(s.communityChoiceSkipRate)} | ${pctOrNa(s.choiceAgreementCommunity)} | ${pct(s.choiceAgreementPlayer)} |`);
  }
  return lines.join("\n") + "\n";
}

function buildReport(data) {
  const { results, counters } = data;
  const overall = results.length
    ? results.filter((r) => r.agree).length / results.length
    : 0;
  const byOutcome = aggregate(results, (r) => r.outcome);
  const byBuild = aggregate(results, (r) => r.build_id);
  const byCharacter = aggregate(results, (r) => r.character);
  const byAct = aggregate(results, (r) => `act${r.act}`);
  const leads = perCardLeads(results);
  const communityResults = results.filter((r) => r.communityAgree !== null && r.communityAgree !== undefined);
  const communityOverall = communityResults.length
    ? communityResults.filter((r) => r.communityAgree).length / communityResults.length
    : null;
  const communityByOutcome = aggregate(
    communityResults.map((r) => ({ ...r, agree: r.communityAgree })),
    (r) => r.outcome
  );
  const skipByAct = skipAggregate(results, (r) => `act${r.act}`);
  const skipByCharacter = skipAggregate(results, (r) => r.character);
  const skipOverall = skipAggregate(results, () => "all").all || null;
  const overRated = leads.filter((l) => l.overRated > l.underRated).slice(0, 20);
  const underRated = leads.filter((l) => l.underRated > l.overRated).slice(0, 20);

  const md = [
    "# Reward-Advisor Retrospective Calibration (DIAGNOSTIC)",
    "",
    caveatBlock(),
    "",
    "## Summary",
    "",
    `- runs processed: ${counters.runs}`,
    `- reward decisions replayed: ${results.length}`,
    `- skipped unreadable/non-JSON files: ${counters.skipped}`,
    `- overall advisor-vs-player agreement: ${pct(overall)}`,
    `- advisor-vs-community agreement (top Codex Elo, a10 per character): ${communityOverall === null ? "n/a (no data/codex-metrics.json)" : `${pct(communityOverall)} over ${communityResults.length} decisions`}`,
    `- deck-reconstruction mismatch runs: ${counters.deckMismatch}/${counters.runs}`,
    `- starter-sanity flagged runs: ${counters.starterFlagged}/${counters.runs} (first-point-gain/starter-count detector)`,
    "",
    "## Segmented agreement",
    "",
    renderSegment("By outcome (win/loss/abandoned)", byOutcome),
    renderSegment("By build_id", byBuild),
    renderSegment("By character", byCharacter),
    renderSegment("By act", byAct),
    renderSegment("Advisor vs community (Codex Elo) by outcome", communityByOutcome),
    "## Skip advice (reward screens only: no shop/Ancient, 2–4 cards)",
    "",
    "> community skip (est.) = mean of 1 − Σ pickRate of the offered cards (a10 per character, else all).",
    "> community-choice skip = share of screens where that estimate is ≥50% and act ≥2 (act 1: never).",
    "> choice agreement counts Skip as a choice: advisor (Skip or top card) vs community choice / player choice.",
    "",
    renderSkipSegment("Skip by act", skipByAct),
    renderSkipSegment("Skip by character", skipByCharacter),
    skipOverall ? renderSkipSegment("Skip overall", { all: skipOverall }) : "",
    "## Per-card leads (keyed on raw CARD.X id; display name is presentation-only)",
    "",
    renderLeads("Top over-rated leads (advisor ranked above the player's pick)", overRated),
    renderLeads("Top under-rated leads (advisor ranked below the player's pick)", underRated)
  ].join("\n");

  const json = {
    generatedAt: new Date().toISOString(),
    diagnosticOnly: true,
    caveats: CAVEATS,
    counters: {
      ...counters,
      decisions: results.length,
      overallAgreement: overall,
      communityDecisions: communityResults.length,
      communityAgreement: communityOverall,
      skip: skipOverall
    },
    aggregates: { byOutcome, byBuild, byCharacter, byAct, communityByOutcome, skipByAct, skipByCharacter },
    leads,
    decisions: results
  };
  return { md, json, overall, byOutcome, leads, communityOverall, communityByOutcome, skipByAct, skipOverall };
}

function printHeadline(report, counters) {
  const winSeg = report.byOutcome.win || { n: 0, agreementRate: 0 };
  const lossSeg = report.byOutcome.loss || { n: 0, agreementRate: 0 };
  const over = report.leads.filter((l) => l.overRated > l.underRated).slice(0, 5);
  const under = report.leads.filter((l) => l.underRated > l.overRated).slice(0, 5);
  console.log("=== Calibration headline (DIAGNOSTIC ONLY — not a verdict) ===");
  console.log(`runs=${counters.runs} decisions=${report.json ? report.json.counters.decisions : ""}`);
  console.log(`overall agreement: ${pct(report.overall)}`);
  console.log(`  wins:   n=${winSeg.n} agreement=${pct(winSeg.agreementRate)}`);
  console.log(`  losses: n=${lossSeg.n} agreement=${pct(lossSeg.agreementRate)}`);
  if (report.communityOverall !== null && report.communityOverall !== undefined) {
    const cw = report.communityByOutcome.win || { n: 0, agreementRate: 0 };
    const cl = report.communityByOutcome.loss || { n: 0, agreementRate: 0 };
    console.log(`advisor vs community (Codex Elo a10): ${pct(report.communityOverall)}`);
    console.log(`  wins:   n=${cw.n} agreement=${pct(cw.agreementRate)}`);
    console.log(`  losses: n=${cl.n} agreement=${pct(cl.agreementRate)}`);
  }
  if (report.skipByAct) {
    console.log("skip advice (reward screens): act | n | advisor | player | community est. | community-choice | agree comm. | agree player");
    const rows = { ...report.skipByAct, ...(report.skipOverall ? { all: report.skipOverall } : {}) };
    for (const [key, s] of Object.entries(rows)) {
      console.log(`  ${key}: n=${s.n} ${pct(s.advisorSkipRate)} | ${pct(s.playerSkipRate)} | ${pctOrNa(s.communitySkipShare)} | ${pctOrNa(s.communityChoiceSkipRate)} | ${pctOrNa(s.choiceAgreementCommunity)} | ${pct(s.choiceAgreementPlayer)}`);
    }
  }
  console.log(`deck-match mismatches: ${counters.deckMismatch}/${counters.runs}; starter-sanity flagged: ${counters.starterFlagged}/${counters.runs}`);
  console.log("top 5 over-rated leads (by n):");
  for (const l of over) console.log(`  ${l.id} (${l.name}) n=${l.n} over=${l.overRated} under=${l.underRated}`);
  console.log("top 5 under-rated leads (by n):");
  for (const l of under) console.log(`  ${l.id} (${l.name}) n=${l.n} over=${l.overRated} under=${l.underRated}`);
}

function runCli(argv = []) {
  const opts = parseArgs(argv);
  const dirs = opts.scanDir ? [opts.scanDir] : historyDirs();
  const files = listRunFiles(dirs);
  if (!files.length) {
    console.log(`No .run files found in: ${dirs.join(", ") || "(none)"}`);
    console.log("Pass a directory to scan as the first argument, e.g. node scripts/calibrate-history.js ./my-runs");
    return;
  }
  const { results, skipped, runs, deckMismatch, starterFlagged } = processRuns(files, opts);
  const counters = { runs, skipped, deckMismatch, starterFlagged };
  const report = buildReport({ results, counters });

  // DIAGNOSTIC GUARDRAIL: write ONLY into the gitignored calibration/ dir.
  fs.mkdirSync(CALIBRATION_DIR, { recursive: true });
  fs.writeFileSync(path.join(CALIBRATION_DIR, "agreement-report.md"), report.md, "utf8");
  fs.writeFileSync(
    path.join(CALIBRATION_DIR, "agreement-report.json"),
    JSON.stringify(report.json, null, 2),
    "utf8"
  );
  printHeadline(report, counters);
  console.log(`\nReport written to ${CALIBRATION_DIR}/agreement-report.{md,json} (gitignored).`);
}

if (require.main === module) {
  runCli(process.argv.slice(2));
}
