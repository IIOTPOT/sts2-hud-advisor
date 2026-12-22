"use strict";

// Выводы офлайн-тренера по метрикам хода забега (run-metrics.js): 3–5 конкретных пунктов
// с этажами, ориентиры из гайдов сильных игроков и фактические значения победителей A10
// из сводки Spire Codex (data/review-benchmarks.json, scripts/build-review-benchmarks.js).
// Ориентиры подаются как ориентиры: отклонение — повод подумать, а не причина исхода забега.

const { nameFor } = require("./run-replay");
const { capitalize, decimal, tr } = require("../i18n");

const FINDINGS_MAX = 5;
const PER_KIND_MAX = 2;
const KIND_MAX = { smith: 1, elites: 1, gold: 1 };
const LOW_N = 10;

// Ориентиры из гайдов (подаются именно как ориентиры).
const GUIDE = {
  blockShareLow: 0.25,
  blockShareHigh: 0.4,
  upgradedWinLow: 0.33,
  upgradedWinHigh: 0.5,
  fastDamageMid: [2, 3],
  restHighHp: 0.8
};

const ELITE_LOW_HP = 0.4;
const BIG_FIGHT_DAMAGE = 0.25; // потеря ≥25% макс. HP в бою с элитой/боссом — «тяжёлый бой»
const SMITH_ELO_GAP = 250;
const GOLD_UNSPENT_MIN = 250;
const FULL_SLOT_MIN = 3;

function pct(value) {
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : "—";
}

function num(value, digits = 1) {
  if (!Number.isFinite(value)) return "—";
  const r = Math.round(value * 10 ** digits) / 10 ** digits;
  return decimal(r);
}

// --- сводка сильных игроков -------------------------------------------------------------------

// bench(character, scope, metric) → { p25, p50, p75, n, slice } | null.
// scope — номер акта («1», «2», «3») или «run». Сначала срез персонажа, потом ALL.
function makeBenchmarks(snapshot = null, group = "a10win") {
  const data = snapshot?.data?.[group] || null;
  const get = (character, scope, metric) => {
    if (!data) return null;
    for (const slice of [character, "ALL"]) {
      const row = data[slice]?.[String(scope)]?.[metric];
      if (row && row.n >= 30) return { ...row, slice };
    }
    return null;
  };
  return {
    available: !!data,
    group,
    get,
    generatedAt: snapshot?.generatedAt || null,
    runs: snapshot?.runs || null
  };
}

function benchText(b, format = pct) {
  if (!b) return "";
  return tr("coach.a10WinnersMedian", { format: format(b.p50) });
}

// --- выводы по одному забегу ------------------------------------------------------------------

function cardName(id) {
  return nameFor(id) || String(id || "").replace(/^CARD\./, "");
}

function hpText(entry) {
  return `HP ${pct(entry.hpPct)} (${entry.hp}/${entry.maxHp})`;
}

function coachRun(metrics, ctx = {}) {
  const bench = ctx.benchmarks || makeBenchmarks(null);
  const ch = metrics.character;
  const findings = [];
  const add = (kind, priority, floor, text) => findings.push({ kind, priority, floor, text });

  // Смерть с зельями в слотах.
  if (metrics.diedWithPotions > 0) {
    add("potions", 9, metrics.deathFloor, tr("coach.floorDiedWithInYour", { deathFloor: metrics.deathFloor, count: tr("common.unusedPotions", { n: metrics.diedWithPotions }) }));
  }

  for (const act of metrics.acts) {
    const a = act.act;
    // Отдых при высоком HP.
    for (const r of act.restHighHp) {
      const rest = act.rests.find((x) => x.floor === r.floor);
      add("rest", 8, r.floor, tr("coach.floorRestedAtGuidesCall", { floor: r.floor, hpText: hpText(rest) }));
    }
    // Быстрый урон к середине акта 1.
    if (a === 1 && act.midAct?.profile) {
      const dmg = act.midAct.profile.damage;
      if (dmg < GUIDE.fastDamageMid[0]) {
        const b = bench.get(ch, 1, "fastDamageMid");
        add("damage", 7, act.midAct.floor, tr("coach.act1OfFrontLoaded", { floor: act.midAct.floor, extra: dmg === 0 ? tr("coach.noCards") : tr("coach.onlyOneCard"), extra2: b ? `; ${benchText(b, (v) => num(v, 0))}` : "" }));
      }
    }
    // Элита при низком HP и невыпитые зелья в тяжёлых боях.
    for (const e of act.eliteEntries) {
      const heavy = e.damage >= BIG_FIGHT_DAMAGE * e.maxHp;
      const idle = e.potions > 0 && e.used === 0;
      if (e.hpPct < ELITE_LOW_HP) {
        add("elite", 6, e.floor, tr("coach.floorEnteredAnEliteAt", { floor: e.floor, hpText: hpText(e), extra: idle ? tr("coach.neverUsed", { count: tr("common.potions", { n: e.potions }) }) : "", damage: e.damage }));
      } else if (heavy && idle) {
        add("potions", 6, e.floor, tr("coach.floorTheEliteTookHp", { floor: e.floor, damage: e.damage, count: tr("common.potions", { n: e.potions }) }));
      }
    }
    if (act.boss) {
      const bo = act.boss;
      const idle = bo.potions > 0 && bo.used === 0;
      if (idle && bo.damage >= BIG_FIGHT_DAMAGE * bo.maxHp) {
        add("potions", 7, bo.floor, tr("coach.floorTheBossTookHp", { floor: bo.floor, damage: bo.damage, count: tr("common.potions", { n: bo.potions }) }));
      }
      const b = bench.get(ch, a, "bossHpPct");
      if (b && bo.hpPct < b.p25 && bo.hpPct < 0.5) {
        add("hp", 4, bo.floor, tr("coach.floorReachedTheActBoss", { floor: bo.floor, a, hpText: hpText(bo), benchText: benchText(b) }));
      }
    }
    if (!act.completed) continue;
    const last = act.floors[1];
    // Доля блока.
    const p = act.profileEnd;
    if (p && p.size) {
      const b = bench.get(ch, a, "blockShare");
      // Вывод — только если доля вне ориентира гайда и вне межквартильного диапазона победителей
      // (у победителей A10 за Silent в акте 1 медиана выше 40% — гайдовая граница не абсолютна).
      const low = p.blockShare < GUIDE.blockShareLow && (!b || p.blockShare < b.p25);
      const high = p.blockShare > GUIDE.blockShareHigh && (!b || p.blockShare > b.p75);
      if (low || high) {
        const side = low ? tr("coach.low") : tr("coach.high");
        add("block", 5, last, tr("coach.endOfActBlockAnd", { a, block: p.block, size: p.size, pct: pct(p.blockShare), side, extra: b ? `, ${benchText(b)}` : "" }));
      }
    }
    // Улучшения.
    const bu = bench.get(ch, a, "upgradedPct");
    if (bu && Number.isFinite(act.upgradedPct) && act.upgradedPct < bu.p25) {
      add("upgrades", 5, last, tr("coach.endOfActOfCards", { a, upgraded: act.upgraded, deckSize: act.deckSize, pct: pct(act.upgradedPct), benchText: benchText(bu) }));
    }
    // Элиты за акт.
    const be = bench.get(ch, a, "elites");
    if (be && act.elites < be.p25) {
      add("elites", 4, last, tr("coach.actInTheActFewer", { a, count: tr("common.elites", { n: act.elites }), benchText: benchText(be, (v) => num(v, 0)) }));
    }
    // Золото в конце акта (последний акт не считаем: тратить уже негде).
    if (a < metrics.acts.length) {
      const bg = bench.get(ch, a, "goldEnd");
      if (Number.isFinite(act.goldEnd) && act.goldEnd >= GOLD_UNSPENT_MIN && (!bg || act.goldEnd > bg.p75)) {
        add("gold", 4, last, tr("coach.endOfActGoldUnspent", { a, goldEnd: act.goldEnd, extra: bg ? ` (${benchText(bg, (v) => num(v, 0))})` : "", extra2: act.shops ? "" : tr("coach.noShopsInTheAct") }));
      }
    }
    // Удаления (накопленно).
    const br = bench.get(ch, a, "removals");
    const removed = metrics.acts.filter((x) => x.act <= a).reduce((s, x) => s + x.removals, 0);
    if (br && br.p50 >= 1 && removed < br.p25) {
      add("removals", 3, last, tr("coach.byTheEndOfAct", { a, count: tr("common.cards", { n: removed }), benchText: benchText(br, (v) => num(v, 0)) }));
    }
    // Полные слоты зелий.
    if (act.fullSlotCombats >= FULL_SLOT_MIN) {
      add("potions", 3, last, tr("coach.actPotionSlotsWereFull", { a, fullSlotCombats: act.fullSlotCombats, combats: act.combats }));
    }
  }

  // Улучшения на костре: Elo улучшения выбранной карты против лучшей доступной.
  for (const s of metrics.smiths) {
    if (!Number.isFinite(s.chosenElo) || !Number.isFinite(s.bestElo) || s.bestId === s.chosenId) continue;
    if (s.bestElo - s.chosenElo < SMITH_ELO_GAP) continue;
    add("smith", 3, s.floor, tr("coach.floorUpgradedButTheCommunity", { floor: s.floor, cardName: cardName(s.chosenId), cardName2: cardName(s.bestId), bestElo: Math.round(s.bestElo), chosenElo: Math.round(s.chosenElo) }));
  }

  return { findings, top: pickTop(findings) };
}

function pickTop(findings, max = FINDINGS_MAX) {
  const sorted = findings.slice().sort((a, b) => b.priority - a.priority || a.floor - b.floor);
  const perKind = new Map();
  const out = [];
  for (const f of sorted) {
    const n = perKind.get(f.kind) || 0;
    if (n >= (KIND_MAX[f.kind] || PER_KIND_MAX)) continue;
    perKind.set(f.kind, n + 1);
    out.push(f);
    if (out.length >= max) break;
  }
  return out.sort((a, b) => a.floor - b.floor);
}

// --- таблица по актам -------------------------------------------------------------------------

function actRows(metrics, bench) {
  const ch = metrics.character;
  const rows = [];
  for (const act of metrics.acts) {
    const p = act.profileEnd;
    const elites = act.eliteEntries.map((e) => `${e.floor} (${pct(e.hpPct)})`).join(", ") || "—";
    const rests = act.rests.map((r) => `${r.floor} ${r.choice === "HEAL" ? tr("coach.rest") : r.choice === "SMITH" ? tr("coach.upgr") : (r.choice || "?").toLowerCase()} (${pct(r.hpPct)})`).join(", ") || "—";
    rows.push({
      act: act.act,
      completed: act.completed,
      cells: [
        String(act.act) + (act.completed ? "" : tr("coach.notFinished")),
        String(act.deckSize),
        `${act.upgraded} (${pct(act.upgradedPct)})`,
        p ? pct(p.blockShare) : "—",
        p ? num(p.cycleLength) : "—",
        elites,
        act.boss ? pct(act.boss.hpPct) : "—",
        rests,
        String(act.removals),
        act.completed && Number.isFinite(act.goldEnd) ? String(act.goldEnd) : "—"
      ],
      bench: bench.available
        ? [
            tr("coach.a10Winners"),
            med(bench.get(ch, act.act, "deckSize"), (v) => num(v, 0)),
            med(bench.get(ch, act.act, "upgradedPct")),
            med(bench.get(ch, act.act, "blockShare")),
            med(bench.get(ch, act.act, "cycleLength"), (v) => num(v)),
            `${med(bench.get(ch, act.act, "elites"), (v) => num(v, 0))} (${med(bench.get(ch, act.act, "eliteHpPct"))})`,
            med(bench.get(ch, act.act, "bossHpPct")),
            "",
            tr("coach.total", { med: med(bench.get(ch, act.act, "removals"), (v) => num(v, 0)) }),
            med(bench.get(ch, act.act, "goldEnd"), (v) => num(v, 0))
          ]
        : null
    });
  }
  return rows;
}

function med(b, format = pct) {
  return b ? format(b.p50) : "—";
}

const ACT_HEADER = ["coach.act", "coach.deck", "coach.upgraded", "coach.block", "coach.cycle", "coach.elitesFloorHp", "coach.hpAtBoss", "coach.restsFloorHp", "coach.removed", "coach.gold"];

function renderCoachingMarkdown(metrics, coaching, bench) {
  const md = [tr("coach.keyPointsOfTheRun"), ""];
  if (!coaching.top.length) {
    md.push(tr("coach.noClearDeviationsFromThe"), "");
  } else {
    coaching.top.forEach((f, i) => md.push(`${i + 1}. ${capitalize(f.text)}`));
    md.push("");
  }
  md.push(tr("coach.metricsByAct"), "");
  md.push(`| ${ACT_HEADER.map((key) => tr(key)).join(" | ")} |`);
  md.push(`| ${ACT_HEADER.map(() => "---").join(" | ")} |`);
  for (const row of actRows(metrics, bench)) {
    md.push(`| ${row.cells.join(" | ")} |`);
    if (row.bench && row.bench.slice(1).some((c) => c && !/^(—|— \(—\))$/.test(c) && c !== tr("coach.total", { med: "—" }))) md.push(`| ${row.bench.map((c) => c ? `_${c}_` : "").join(" | ")} |`);
  }
  md.push("");
  const midAct = metrics.acts[0]?.midAct;
  if (midAct?.profile) {
    md.push(tr("coach.frontLoadedDamageByFloor", { floor: midAct.floor, count: tr("common.cards", { n: midAct.profile.damage }) }));
  }
  md.push(tr("coach.potionsUsedInSlots", { potionsUsedTotal: metrics.potionsUsedTotal, count: tr("common.fights", { n: metrics.combatsTotal }), potionSlots: metrics.potionSlots })
    + (metrics.diedWithPotions !== null ? tr("coach.inYourSlotsAtDeath", { diedWithPotions: metrics.diedWithPotions }) : ""));
  md.push(tr("coach.deckCycleSizeDrawCards"));
  md.push(tr("coach.guideBenchmarksBlockAboutA"));
  if (bench.available) md.push(tr("coach.theA10WinnersRowMedians"));
  else md.push(tr("coach.noA10WinnersSummaryData"));
  md.push("");
  return md.join("\n");
}

// --- привычки по многим забегам ---------------------------------------------------------------

function summarizeRunHabits(metricsList = [], ctx = {}) {
  const bench = ctx.benchmarks || makeBenchmarks(null);
  const byChar = new Map();
  for (const m of metricsList) {
    if (!m?.character) continue;
    if (!byChar.has(m.character)) byChar.set(m.character, []);
    byChar.get(m.character).push(m);
  }
  const out = [];
  for (const [character, list] of byChar) {
    const rests = list.flatMap((m) => m.acts.flatMap((a) => a.rests));
    const heals = rests.filter((r) => r.choice === "HEAL");
    const highHeals = heals.filter((r) => r.hpPct >= GUIDE.restHighHp);
    const deaths = list.filter((m) => m.diedWithPotions !== null);
    const deathsWithPotions = deaths.filter((m) => m.diedWithPotions > 0);
    const act1 = list.map((m) => m.acts.find((a) => a.act === 1)).filter((a) => a?.completed && a.profileEnd);
    const mids = list.map((m) => m.acts[0]?.midAct?.profile).filter(Boolean);
    const elites = list.flatMap((m) => m.acts.flatMap((a) => a.eliteEntries));
    const stat = {
      character,
      runs: list.length,
      rests: rests.length,
      highHeals: highHeals.length,
      deaths: deaths.length,
      deathsWithPotions: deathsWithPotions.length,
      act1Completed: act1.length,
      act1BlockShare: medianOf(act1.map((a) => a.profileEnd.blockShare)),
      act1UpgradedPct: medianOf(act1.map((a) => a.upgradedPct)),
      midFastDamage: medianOf(mids.map((p) => p.damage)),
      mids: mids.length,
      elites: elites.length,
      eliteHpPct: medianOf(elites.map((e) => e.hpPct)),
      bench: {
        restHighHpShare: bench.get(character, "run", "restHighHpShare"),
        act1BlockShare: bench.get(character, 1, "blockShare"),
        act1UpgradedPct: bench.get(character, 1, "upgradedPct"),
        midFastDamage: bench.get(character, 1, "fastDamageMid"),
        eliteHpPct: bench.get(character, 1, "eliteHpPct")
      }
    };
    stat.highlights = runHabitHighlights(stat);
    out.push(stat);
  }
  return out.sort((a, b) => b.runs - a.runs);
}

function medianOf(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function runHabitHighlights(s) {
  const out = [];
  const name = s.character[0] + s.character.slice(1).toLowerCase();
  if (s.rests >= LOW_N && s.highHeals >= 2) {
    out.push(tr("coach.ofRestSiteVisitsWere", { name, highHeals: s.highHeals, rests: s.rests }) +
      (s.bench.restHighHpShare ? tr("coach.a10WinnersMedianIs", { pct: pct(s.bench.restHighHpShare.p50) }) : "."));
  }
  if (s.deaths >= LOW_N && s.deathsWithPotions / s.deaths >= 0.3) {
    out.push(tr("coach.potionsWereLeftInYour", { name, deathsWithPotions: s.deathsWithPotions, deaths: s.deaths }));
  }
  if (s.act1Completed >= LOW_N && s.bench.act1UpgradedPct && s.act1UpgradedPct < s.bench.act1UpgradedPct.p25) {
    out.push(tr("coach.byTheEndOfAct2", { name, pct: pct(s.act1UpgradedPct), pct2: pct(s.bench.act1UpgradedPct.p50), act1Completed: s.act1Completed }));
  }
  if (s.act1Completed >= LOW_N && Number.isFinite(s.act1BlockShare)
    && (s.act1BlockShare < GUIDE.blockShareLow || s.act1BlockShare > GUIDE.blockShareHigh)) {
    out.push(tr("coach.blockAtTheEndOf", { name, pct: pct(s.act1BlockShare), extra: s.bench.act1BlockShare ? tr("coach.a10Winners2", { pct: pct(s.bench.act1BlockShare.p50) }) : "", act1Completed: s.act1Completed }));
  }
  if (s.mids >= LOW_N && Number.isFinite(s.midFastDamage) && s.midFastDamage < GUIDE.fastDamageMid[0]) {
    out.push(tr("coach.byMidAct1Usually", { name, midFastDamage: num(s.midFastDamage, 1), mids: s.mids }));
  }
  if (s.elites >= LOW_N && s.bench.eliteHpPct && s.eliteHpPct < s.bench.eliteHpPct.p25) {
    out.push(tr("coach.youUsuallyEnterElitesAt", { name, pct: pct(s.eliteHpPct), pct2: pct(s.bench.eliteHpPct.p50), elites: s.elites }));
  }
  return out;
}

function renderRunHabitsMarkdown(stats = []) {
  const md = [tr("coach.runFlowRestSitesPotions"), ""];
  md.push(tr("coach.characterRunsRestsAt80"));
  md.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const s of stats) {
    const low = (n) => (n < LOW_N ? tr("coach.lowData") : "");
    md.push(`| ${s.character[0]}${s.character.slice(1).toLowerCase()} | ${s.runs} | ${s.highHeals}/${s.rests}${low(s.rests)} | ${s.deathsWithPotions}/${s.deaths}${low(s.deaths)} | `
      + `${pct(s.act1BlockShare)}${low(s.act1Completed)} | ${pct(s.act1UpgradedPct)}${low(s.act1Completed)} | `
      + `${num(s.midFastDamage)}${low(s.mids)} | ${pct(s.eliteHpPct)}${low(s.elites)} |`);
  }
  md.push("", tr("coach.mediansAcrossRunsSlicesWith"), "");
  const highlights = stats.flatMap((s) => s.highlights);
  if (highlights.length) {
    md.push(tr("coach.notable"), "");
    for (const h of highlights) md.push(`- ${h}`);
    md.push("");
  }
  return md.join("\n");
}

module.exports = {
  GUIDE,
  FINDINGS_MAX,
  makeBenchmarks,
  coachRun,
  pickTop,
  actRows,
  renderCoachingMarkdown,
  summarizeRunHabits,
  renderRunHabitsMarkdown
};
