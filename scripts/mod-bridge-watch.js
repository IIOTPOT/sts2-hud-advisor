// Следит за живым снимком мода StsHudBridge (sts-hud-bridge/0.2 и 0.3) и печатает совет без OCR.
// Только чтение файла; опрос раз в секунду, без зависимостей.
//
// Usage: node scripts/mod-bridge-watch.js [path-to-sts-hud-state.json] [--once]

const { readModState, buildModAnalysis } = require("../src/advisor/mod-bridge");

const args = process.argv.slice(2);
const once = args.includes("--once");
const explicit = args.find((arg) => !arg.startsWith("--")) || null;
let lastKey = null;

function line() {
  console.log("─".repeat(60));
}

function printContext(state) {
  if (!state) return;
  console.log(
    `run: ${state.character || "?"} act ${state.act ?? "?"} floor ${state.floor ?? "?"} ` +
    `hp ${state.hp ?? "?"}/${state.maxHp ?? "?"} gold ${state.gold ?? "?"} ` +
    `deck ${state.deck.length} relics ${state.relics.length} potions ${state.potions.join(", ") || "—"}`
  );
}

function printAdvice(analysis) {
  const advice = analysis.advice || {};
  console.log(`ADVICE → ${advice.recommendation || "—"}`);
  if (advice.detail) console.log(`   ${advice.detail}`);
  for (const entry of (advice.ranked || []).slice(0, 4)) {
    console.log(`   [${entry.tier || "?"}] ${entry.card?.name || entry.name} ${entry.score}`);
  }
  if (analysis.canSkip === false) console.log("   (пропуск недоступен)");
}

function printScreen(mod) {
  const offer = mod.offer || {};
  switch (mod.screenType) {
    case "card_reward":
    case "card_choice":
      console.log(`offered: ${mod.offered.join(", ") || "(none)"}  canSkip=${mod.canSkip}` +
        (offer.canReroll ? "  canReroll=true" : ""));
      break;
    case "relic_choice":
      console.log(`relics (${offer.source}): ${(offer.relics || []).map((r) => r.name).join(", ")}`);
      break;
    case "shop":
      console.log(`shop cards: ${(offer.cards || []).map((c) => `${c.displayName} ${c.cost}g${c.onSale ? " (sale)" : ""}`).join(", ")}`);
      console.log(`shop relics: ${(offer.relics || []).map((r) => `${r.name} ${r.cost}g`).join(", ") || "—"}`);
      console.log(`shop potions: ${(offer.potions || []).map((p) => `${p.name} ${p.cost}g`).join(", ") || "—"}`);
      if (offer.cardRemoval) console.log(`card removal: ${offer.cardRemoval.available ? offer.cardRemoval.cost + "g" : "использовано"}`);
      break;
    case "event":
      console.log(`event: ${offer.name || offer.id}`);
      for (const option of offer.options || []) {
        console.log(`   ${option.index}. ${option.title || option.key}${option.locked ? " [закрыто]" : ""} — ${option.description || ""}`);
      }
      break;
    default:
      break;
  }
}

function tick() {
  const mod = readModState({ path: explicit });
  const key = mod.status === "ok" ? `${mod.seq}|${mod.ts}` : `${mod.status}|${(mod.errors || []).join(";")}`;
  if (key === lastKey) return;
  lastKey = key;

  line();
  if (mod.status === "missing") {
    console.log(`нет файла ${mod.statePath} — мод не загружен или игра не запускалась`);
    return;
  }
  if (mod.status === "invalid") {
    console.log(`файл не подходит (${mod.errors.join("; ")}) — пересобери и переустанови мод: ./mod/build.sh`);
    return;
  }
  if (mod.status === "stale") {
    console.log(`снимок устарел на ${Math.round(mod.ageMs / 1000)} с — игра закрыта или мод не пишет (HUD уйдёт на OCR)`);
    return;
  }

  console.log(`[${mod.screenType}] screen=${mod.screen || "—"} schema=${mod.schema} seq=${mod.seq} age=${mod.ageMs}ms`);
  if (mod.debug.length) console.log("debug:", mod.debug.join(" | "));
  if (!mod.inRun) {
    console.log("мод работает ✓ (не в забеге)");
    return;
  }
  printContext(mod.state);
  printScreen(mod);
  const analysis = buildModAnalysis(mod, {});
  if (analysis) printAdvice(analysis);
  else if (["shop", "event"].includes(mod.screenType)) console.log("(совет по этому экрану HUD пока строит по OCR; данные мода — контекст)");
}

if (once) {
  tick();
} else {
  console.log("Слежу за снимком мода… (Ctrl+C — выход)");
  tick();
  setInterval(tick, 1000);
}
