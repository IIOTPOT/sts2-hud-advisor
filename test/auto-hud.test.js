require("./helpers/ru");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { interpretSnapshot } = require("../src/advisor/mod-bridge");
const {
  autoKey,
  buildStatusAnalysis,
  runContextLine,
  createAutoRefresh
} = require("../src/advisor/auto-hud");

// Авто-HUD: решает, изменилось ли значимое содержимое снимка мода (тогда HUD пересчитывает
// совет сам), и строит понятную строку состояния для экранов без совета.

const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const TS = 1797700000000;
const NOW = TS + 1500;

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function modFrom(snap, now = NOW) {
  return interpretSnapshot(snap, { now });
}

function withScreen(screenType, extra = {}) {
  const base = fixture("card-reward.json");
  delete base.cardReward;
  return { ...base, screenType, screen: `N${screenType}`, ...extra };
}

// The HUD names the keys and the commands of the system it runs on.
const MAC = process.platform === "darwin";
const MOD_COMMAND = MAC ? /\.\/mod\/build\.sh/ : /npm run mod/;

test("auto-hud/key: ts, seq and age do not count as a change", () => {
  const snap = fixture("card-reward.json");
  const a = autoKey(modFrom(snap));
  const b = autoKey(modFrom({ ...snap, ts: TS + 2000, seq: (snap.seq || 0) + 7 }, TS + 2600));
  assert.equal(a, b);
});

test("auto-hud/key: other reward cards, other screen or other HP is a change", () => {
  const snap = fixture("card-reward.json");
  const base = autoKey(modFrom(snap));

  const swapped = JSON.parse(JSON.stringify(snap));
  swapped.cardReward.cards[0] = { ...swapped.cardReward.cards[0], id: "CARD.BASH", name: "Bash" };
  assert.notEqual(autoKey(modFrom(swapped)), base);

  const upgraded = JSON.parse(JSON.stringify(snap));
  upgraded.cardReward.cards[0] = { ...upgraded.cardReward.cards[0], upgraded: true, upgrades: 1 };
  assert.notEqual(autoKey(modFrom(upgraded)), base);

  assert.notEqual(autoKey(modFrom(withScreen("map"))), base);

  const hurt = JSON.parse(JSON.stringify(snap));
  hurt.run.hp = Math.max(1, hurt.run.hp - 5);
  assert.notEqual(autoKey(modFrom(hurt)), base);
});

test("auto-hud/key: shop and event contents are compared, not just the screen", () => {
  const shop = fixture("shop.json");
  const shopKey = autoKey(modFrom(shop));
  const bought = JSON.parse(JSON.stringify(shop));
  bought.shop.cards = bought.shop.cards.slice(1);
  assert.notEqual(autoKey(modFrom(bought)), shopKey);

  const ev = fixture("event.json");
  const evKey = autoKey(modFrom(ev));
  const nextPage = JSON.parse(JSON.stringify(ev));
  nextPage.event.options = nextPage.event.options.slice(0, 1).map((o) => ({ ...o, key: `${o.key}.NEXT` }));
  assert.notEqual(autoKey(modFrom(nextPage)), evKey);
});

test("auto-hud/key: missing/stale mod state depends on whether the game runs", () => {
  const missing = { status: "missing", errors: [] };
  assert.notEqual(autoKey(missing, { gameRunning: true }), autoKey(missing, { gameRunning: false }));
  const stale = modFrom(fixture("card-reward.json"), TS + 60000);
  assert.equal(stale.status, "stale");
  // Возраст устаревшего файла растёт, но ключ стоит на месте — HUD не дёргается.
  assert.equal(
    autoKey(stale, { gameRunning: true }),
    autoKey(modFrom(fixture("card-reward.json"), TS + 90000), { gameRunning: true })
  );
});

test("auto-hud/refresh: publishes once per stable change (debounce), never for the same content", () => {
  const refresh = createAutoRefresh({ settleReads: 2 });
  assert.equal(refresh.observe("A"), false, "first read only arms");
  assert.equal(refresh.observe("A"), true, "stable for two reads → publish");
  assert.equal(refresh.observe("A"), false);
  assert.equal(refresh.observe("B"), false);
  assert.equal(refresh.observe("C"), false, "still changing → wait");
  assert.equal(refresh.observe("C"), true);
  assert.equal(refresh.observe("C"), false);
  refresh.reset();
  assert.equal(refresh.observe("C"), false);
  assert.equal(refresh.observe("C"), true, "reset forces a re-publish");
  refresh.force("D");
  assert.equal(refresh.observe("D"), false, "force publishes at once; same content is not re-published");
});

test("auto-hud/context: character, act, floor and HP in one short line", () => {
  assert.equal(
    runContextLine({ character: "Ironclad", act: 1, floor: 3, hp: 64, maxHp: 80 }),
    "Ironclad · акт 1 · этаж 3 · HP 64/80"
  );
  assert.equal(runContextLine({}), "");
});

function status(mod, options) {
  const analysis = buildStatusAnalysis(mod, options);
  assert.equal(analysis.kind, "status");
  assert.equal(analysis.advice.pick, null);
  assert.ok(analysis.advice.recommendation.length > 0, "headline never empty");
  assert.ok(analysis.advice.recommendation.length <= 70, `headline fits HUD: ${analysis.advice.recommendation}`);
  assert.ok(analysis.advice.detail.length > 0, "detail never empty");
  assert.ok(analysis.advice.detail.length <= 200, `detail fits HUD: ${analysis.advice.detail}`);
  return analysis;
}

test("auto-hud/status: menu waits for a run", () => {
  const a = status(modFrom(fixture("menu.json")), { gameRunning: true });
  assert.equal(a.advice.recommendation, "Жду начала забега");
  assert.match(a.advice.detail, /сам/);
});

test("auto-hud/status: map, combat and rest show what the HUD sees and what it waits for", () => {
  const map = status(modFrom(withScreen("map")), { gameRunning: true });
  assert.match(map.advice.recommendation, /^Карта · /);
  assert.match(map.advice.recommendation, /HP \d+\/\d+/);
  assert.match(map.advice.detail, /награде|событии|магазине/);

  const combat = status(modFrom(withScreen("combat")), { gameRunning: true });
  assert.match(combat.advice.recommendation, /^Бой · /);
  assert.match(combat.advice.detail, MAC ? /Ctrl\+Option\+A/ : MOD_COMMAND);

  const lowHp = withScreen("rest");
  lowHp.run = { ...lowHp.run, hp: 20, maxHp: 80 };
  assert.match(status(modFrom(lowHp), { gameRunning: true }).advice.detail, /отдохн/i);
  const fullHp = withScreen("rest");
  fullHp.run = { ...fullHp.run, hp: 78, maxHp: 80 };
  assert.match(status(modFrom(fullHp), { gameRunning: true }).advice.detail, /улучш/i);

  for (const screen of ["rewards", "merchant", "treasure", "other"]) {
    status(modFrom(withScreen(screen)), { gameRunning: true });
  }
});

test("auto-hud/status: no mod file / stale / wrong schema say plainly what to do", () => {
  const notRunning = status({ status: "missing", errors: [] }, { gameRunning: false });
  assert.equal(notRunning.advice.recommendation, "Жду игру");
  assert.match(notRunning.advice.detail, /Steam/);

  const noMod = status({ status: "missing", errors: [] }, { gameRunning: true });
  assert.equal(noMod.advice.recommendation, "Мод не загружен");
  assert.match(noMod.advice.detail, MOD_COMMAND);
  assert.match(noMod.advice.detail, /Steam/);

  const staleMod = modFrom(fixture("card-reward.json"), TS + 60000);
  const stuck = status(staleMod, { gameRunning: true });
  assert.equal(stuck.advice.recommendation, "Мод не отвечает");
  assert.match(stuck.advice.detail, MOD_COMMAND);
  assert.equal(status(staleMod, { gameRunning: false }).advice.recommendation, "Жду игру");

  const invalid = status({ status: "invalid", errors: ["unsupported schema version: 0.9"] }, { gameRunning: true });
  assert.match(invalid.advice.detail, MOD_COMMAND);

  // Статус процесса неизвестен — всё равно понятный текст.
  status({ status: "missing", errors: [] }, {});
});

test("auto-hud/status: finished event says so instead of waiting for data", () => {
  const ev = fixture("event.json");
  ev.event.finished = true;
  ev.event.options = [];
  const a = status(modFrom(ev), { gameRunning: true });
  assert.match(a.advice.recommendation, /^Событие · /);
  assert.match(a.advice.detail, /пройдено/);
});

test("auto-hud/status: advice screen without data says it waits for the screen", () => {
  const empty = fixture("card-reward.json");
  empty.cardReward.cards = [];
  const a = status(modFrom(empty), { gameRunning: true });
  assert.match(a.advice.recommendation, /жду/i);
});

// Живой баг: после боя на экране выбора карты HUD держал «Раздача карт…». Содержимое нового экрана
// менялось на каждой записи мода, полный отпечаток не устаивался — и HUD не уходил с прошлого экрана.
// Смена экрана устаивается по самому экрану; бой → награда/карта/событие/костёр — совет нового экрана.
function playSequence(refresh, frames, start = 0) {
  let now = start;
  let shown = null;
  for (const snap of frames) {
    now += 150; // опрос HUD (AUTO_POLL_MS)
    const mod = modFrom({ ...snap, ts: TS + now }, TS + now + 100);
    const key = autoKey(mod, { gameRunning: true });
    if (refresh.observe(key, { now, settleMs: mod.screenType === "combat" ? 450 : 250, screen: mod.screenType })) shown = mod;
  }
  return { shown, now };
}

function dealingFrames(n) {
  const snap = fixture("combat-block.json");
  snap.combat.turnState = "dealing";
  return Array(n).fill(snap);
}

// Кадры экрана, у которого каждая запись мода чуть отличается (превью чисел, анимации).
function flicker(snap, n, mutate) {
  return Array.from({ length: n }, (_, k) => {
    const copy = JSON.parse(JSON.stringify(snap));
    mutate(copy, k);
    return copy;
  });
}

test("auto-hud/refresh: combat 'dealing' → card_reward with changing contents → reward advice, not 'Раздача карт…'", () => {
  const { buildModAnalysis } = require("../src/advisor/mod-bridge");
  const refresh = createAutoRefresh({ settleReads: 2 });
  const combat = playSequence(refresh, dealingFrames(6));
  assert.equal(combat.shown?.screenType, "combat");
  assert.equal(buildModAnalysis(combat.shown, {}).advice.plan.waiting, "dealing");
  const reward = fixture("card-reward.json");
  const frames = flicker(reward, 4, (s, k) => { s.run.gold = 100 + k; });
  const { shown } = playSequence(refresh, frames, combat.now);
  assert.equal(shown?.screenType, "card_reward", "the new screen is published within 4 polls (~600 ms)");
  const advice = buildModAnalysis(shown, {}).advice;
  assert.match(advice.recommendation, /^(Возьми|Пропусти)/);
  assert.equal(advice.plan?.waiting ?? null, null);
});

test("auto-hud/refresh: combat → map / event / rest with changing contents → the new screen is published", () => {
  for (const [name, type] of [["map-low-hp.json", "map"], ["event.json", "event"], ["rest-full-hp.json", "rest"]]) {
    const refresh = createAutoRefresh({ settleReads: 2 });
    const combat = playSequence(refresh, dealingFrames(6));
    assert.equal(combat.shown?.screenType, "combat");
    const frames = flicker(fixture(name), 4, (s, k) => { s.run.gold = 100 + k; });
    const { shown } = playSequence(refresh, frames, combat.now);
    assert.equal(shown?.screenType, type, `combat → ${type}`);
  }
});

test("auto-hud/refresh: contents changing on every read of the same screen still publish within maxWaitMs", () => {
  const refresh = createAutoRefresh({ settleReads: 2, maxWaitMs: 1500 });
  refresh.force("combat:0", "combat");
  let published = false;
  let now = 0;
  for (let k = 1; k <= 12 && !published; k += 1) {
    now += 150;
    published = refresh.observe(`combat:${k}`, { now, settleMs: 450, screen: "combat" });
  }
  assert.ok(published, "published");
  assert.ok(now <= 1650, `within maxWaitMs: ${now}`);
});
