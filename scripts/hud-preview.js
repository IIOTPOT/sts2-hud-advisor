// Предпросмотр HUD: открывает настоящий рендерер (src/renderer/index.html + preload) в окне
// размером с окно игры, кладёт карточку туда, куда её поставит HUD (src/advisor/hud-layout.js
// + settings.json), и снимает PNG: вырезку карточки с полями на каждом фоне и, для ключевых
// состояний, кадр игры целиком (видно, что закрыто).
//
//   npx electron scripts/hud-preview.js                 → captures/hud-preview/*.png
//   npx electron scripts/hud-preview.js --only=combat   (подстрока имени сценария)
//   npx electron scripts/hud-preview.js --full          (подробный вид вместо компактного)
//   npx electron scripts/hud-preview.js --ui=ru         (язык HUD: en — по умолчанию, ru; PNG — в подпапке)
//
// Фоны: game — кадр игры captures/latest-window.png (если есть), light, dark, busy.
// Карточка размывает фон страницы (CSS backdrop-filter) — так же, как vibrancy в окне HUD.
//
// Payload'ы строятся теми же модулями, что и в HUD (buildModAnalysis / buildStatusAnalysis)
// из фикстур мода test/fixtures/mod-bridge, плюс несколько ручных крайних случаев.
// Подложка — последний захват окна игры captures/latest-window.png (локальный, в git не идёт);
// если его нет — пёстрый градиент. Игру и живой HUD скрипт не трогает.

const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
require("../src/advisor/no-keychain").disableKeychain(app);

const ROOT = path.resolve(__dirname, "..");
const UI = process.argv.includes("--ui=ru") ? "ru" : "en";
const OUT_DIR = path.join(ROOT, "captures", "hud-preview", UI);
const FIXTURES = path.join(ROOT, "test", "fixtures", "mod-bridge");
const GAME_CAPTURE = path.join(ROOT, "captures", "latest-window.png");
const GAME = { x: 0, y: 0, width: 1710, height: 1073 };
// Ключевые состояния: снимаются на всех фонах и кадром целиком.
const KEY_STATES = ["01b-reward-mangle", "10-combat", "14-combat-long-title", "13-combat-deadly", "01-reward", "17-status-menu", "19-status-mod-not-loaded"];

const { interpretSnapshot, buildModAnalysis } = require(path.join(ROOT, "src/advisor/mod-bridge"));
const { buildStatusAnalysis } = require(path.join(ROOT, "src/advisor/auto-hud"));
const { computeOverlayBounds } = require(path.join(ROOT, "src/advisor/hud-layout"));
const { loadSettings } = require(path.join(ROOT, "src/advisor/settings"));
const { presentAnalysis } = require(path.join(ROOT, "src/advisor/present"));
const { localize, pair, setLanguage } = require(path.join(ROOT, "src/advisor/i18n"));
setLanguage("both"); // как в HUD: совет сразу на двух языках
// Подписи переводом — как в HUD; язык по умолчанию русский (--lang=eng — без подписей).
const PREVIEW_LANG = ((process.argv.find((a) => a.startsWith("--lang=")) || "--lang=rus").slice(7));

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

function modOf(raw) {
  return interpretSnapshot(raw, { now: Date.parse(raw.ts) || Date.now(), maxAgeMs: Number.MAX_SAFE_INTEGER });
}

function fromFixture(name, mutate, runState = {}) {
  const raw = fixture(name);
  if (mutate) mutate(raw);
  const mod = modOf(raw);
  const analysis = buildModAnalysis(mod, runState);
  const payload = analysis || buildStatusAnalysis(mod, { gameRunning: true });
  payload.auto = true;
  return payload;
}

function statusFor(mod, gameRunning = true) {
  const payload = buildStatusAnalysis(mod, { gameRunning });
  payload.auto = true;
  return payload;
}

function scenarios() {
  const list = [];
  const add = (name, build, extra = {}) => {
    try {
      list.push({ name, payload: presentAnalysis(build(), UI, { lang: PREVIEW_LANG }), ...extra });
    } catch (error) {
      console.error(`hud-preview: сценарий ${name} не собран: ${error.message}`);
    }
  };

  add("01-reward", () => fromFixture("card-reward.json"));
  add("02-reward-skip", () => {
    const p = fromFixture("card-reward.json");
    p.advice = { ...p.advice, pick: null, recommendation: pair("Пропусти награду", "Skip the reward"), detail: pair("Ни одна карта не усиливает колоду сейчас.", "No card improves the deck right now."), skipReasons: [pair("колода уже плотная: каждая слабая карта мешает добору", "the deck is already tight: every weak card slows your draw")] };
    return p;
  });
  add("01b-reward-mangle", () => fromFixture("card-reward.json", (raw) => {
    raw.cardReward.cards = [
      { id: "CARD.HELLRAISER", name: "loc:Hellraiser", upgraded: false, upgrades: 0, type: "Skill", rarity: "Rare", enchantment: null },
      { id: "CARD.MANGLE", name: "loc:Mangle", upgraded: false, upgrades: 0, type: "Attack", rarity: "Uncommon", enchantment: null },
      { id: "CARD.OFFERING", name: "loc:Offering", upgraded: false, upgrades: 0, type: "Skill", rarity: "Rare", enchantment: null }
    ];
  }));
  add("03-card-choice-noskip", () => fromFixture("card-choice-noskip.json"));
  add("04-relic-choice", () => fromFixture("relic-choice.json"));
  add("05-shop", () => fromFixture("shop.json"));
  add("06-shop-broke", () => fromFixture("shop-broke.json"));
  add("07-event-locked", () => fromFixture("event-crystal-sphere-locked.json"));
  add("08-event-neow-relics", () => fromFixture("event-neow-relics.json"));
  add("09-event-plain", () => fromFixture("event.json"));
  add("10-combat", () => fromFixture("combat-multi.json"));
  add("11-combat-block", () => fromFixture("combat-block.json"));
  add("12-combat-lethal", () => fromFixture("combat-lethal.json"));
  add("13-combat-deadly", () => fromFixture("combat-kin-priest-lethal-threat.json"));
  add("14-combat-long-title", () => {
    const p = fromFixture("combat-kin-priest-lethal-threat.json");
    p.advice = {
      ...p.advice,
      recommendation: `${pair("Опасно (входящий 27, HP 9)", "Danger (incoming 27, HP 9)")}: Bash (Kin Priest) → Twin Strike (Kin Priest) → Defend → Shrug It Off`,
      detail: pair(
        "Входящий урон 27 (Kin Priest 15, Kin Follower 12), блок 0 → нужно 27 блока. План: блок +13, урон в Kin Priest ~35, потеряешь 6 HP (останется 3). Kin Priest наращивает силу — тянуть бой опасно. Зелье тратим: иначе ход смертелен.",
        "Incoming damage 27 (Kin Priest 15, Kin Follower 12), Block 0 → need 27 Block. Plan: Block +13, ~35 damage to Kin Priest, you lose 6 HP (3 left). Kin Priest keeps gaining Strength — a long fight is dangerous. Spend the potion: the turn is lethal without it."
      ),
      plan: {
        ...p.advice.plan,
        threatened: true,
        survives: true,
        hpLoss: 6,
        hp: 9,
        hpAfter: 3,
        blockGained: 13,
        steps: [
          { card: "Bash", target: "Kin Priest" },
          { card: "Twin Strike", target: "Kin Priest" },
          { card: "Defend", target: null },
          { card: "Shrug It Off", target: null }
        ]
      }
    };
    p.observed = { ...p.observed, hp: 9 };
    return p;
  });
  add("15-combat-enemy-turn", () => fromFixture("combat-block.json", (raw) => {
    raw.combat.turnState = "enemy";
  }));
  add("16-combat-noenergy", () => fromFixture("combat-noenergy.json"));
  add("17-status-menu", () => fromFixture("menu.json"));
  add("18-status-map", () => {
    const raw = fixture("menu.json");
    const mod = modOf(raw);
    return statusFor({ ...mod, inRun: true, screenType: "map", state: { hp: 62, maxHp: 80, gold: 131, floor: 4, act: 1 } });
  });
  add("18b-combat-potions", () => fromFixture("combat-multi.json", (raw) => {
    raw.run.room = "Elite";
    raw.combat.potions = [
      { id: "POTION.FIRE_POTION", name: "Fire Potion", target: "AnyEnemy", vars: { Damage: { base: 20 } } },
      { id: "POTION.BLOCK_POTION", name: "Block Potion", target: "Self", vars: { Block: { base: 12 } } }
    ];
  }));
  // Карта (мод 0.3.4): граф акта 1, три доступных узла.
  add("30-map-low-hp", () => fromFixture("map-low-hp.json"));
  add("31-map-strong-deck", () => fromFixture("map-low-hp.json", (raw) => {
    raw.map.nodes.find((n) => n.col === 3 && n.row === 9).type = "Elite";
    raw.run.hp = 75;
  }, {
    // Бои этого забега обходились заметно дешевле среднего → сила колоды ≈ 0,7.
    fightHistory: [
      { act: 1, index: 1, type: "monster", damage: 1 },
      { act: 1, index: 2, type: "monster", damage: 2 },
      { act: 1, index: 3, type: "monster", damage: 3 },
      { act: 1, index: 5, type: "monster", damage: 4 },
      { act: 1, index: 6, type: "elite", damage: 12 }
    ]
  }));
  add("32-map-single-path", () => fromFixture("map-low-hp.json", (raw) => {
    raw.map.available = [[2, 7]];
    raw.run.hp = 58;
  }));
  add("19-status-mod-not-loaded", () => statusFor({ status: "missing" }, true));
  add("20-status-no-game", () => statusFor({ status: "missing" }, false));
  add("21-status-mod-version", () => fromFixture("legacy-0.1-heartbeat.json"));
  add("22-ocr-low-confidence", () => ({
    screenType: "card_reward",
    source: "ocr",
    confidence: 48,
    advice: {
      recommendation: pair("Возьми Pommel Strike", "Take Pommel Strike"),
      detail: pair("Pommel Strike: тир B. Добор + урон, хорош в ранней колоде.", "Pommel Strike: tier B. Draw + damage, good in an early deck."),
      pick: "Pommel Strike",
      ranked: [
        { card: { name: "Pommel Strike" }, tier: "B", score: 6.4, reasons: [pair("добор + урон, хорош в ранней колоде", "draw + damage, good in an early deck")] },
        { card: { name: "Clothesline" }, tier: "C", score: 5.2, reasons: [pair("слабость врагу, но дорогая", "Weak on the enemy, but expensive")] }
      ]
    },
    observed: { hp: 55, maxHp: 80, gold: 99, floor: 5 },
    detectedCards: [{ name: "Pommel Strike" }, { name: "Clothesline" }]
  }));
  add("23-combat-debug", () => ({ ...fromFixture("combat-multi.json"), debugDetails: true }), {
    status: { message: pair("Обновлено само · 22:20:37", "Auto-updated · 22:20:37"), level: "success", at: new Date().toISOString() }
  });
  add("24-notice-warn", () => fromFixture("card-reward.json"), {
    status: { message: pair("Горячие клавиши заняты: Control+Alt+A", "Could not register hotkeys: Control+Alt+A"), level: "warn", at: new Date().toISOString() }
  });
  add("25-accepted", () => ({ ...fromFixture("card-reward.json"), acceptedPick: "Shrug It Off" }));
  add("26-unknown-fields", () => ({
    screenType: "combat",
    source: "mod",
    advice: { recommendation: pair("Бей Strike по Cultist", "Strike the Cultist"), detail: null, plan: { steps: "not an array", incoming: "11" }, newField: { x: 1 } },
    observed: null,
    futureField: [1, 2, 3]
  }));
  return list;
}

function fileUrl(file) {
  return `file://${file.split(path.sep).map(encodeURIComponent).join("/")}`;
}

const BACKGROUNDS = {
  game: () => (fs.existsSync(GAME_CAPTURE)
    ? `#000 url("${fileUrl(GAME_CAPTURE)}") 0 0 / ${GAME.width}px ${GAME.height}px no-repeat`
    : null),
  light: () => `repeating-linear-gradient(90deg, rgba(120,90,40,.18) 0 2px, transparent 2px 46px),
    radial-gradient(circle at 30% 30%, #fff8e6, #e9dcb8 55%, #cdb98a)`,
  dark: () => "radial-gradient(circle at 40% 30%, #1d2a22, #0a0f0c 70%)",
  busy: () => `repeating-linear-gradient(35deg, rgba(255,230,0,.6) 0 14px, transparent 14px 40px),
    repeating-linear-gradient(-60deg, rgba(0,200,255,.5) 0 10px, transparent 10px 34px),
    linear-gradient(135deg, #a32b2b, #2a6f96 50%, #f0d070)`
};

async function main() {
  const only = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7);
  const full = process.argv.includes("--full");
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const overlay = { ...loadSettings().overlay, compact: !full };
  const win = new BrowserWindow({
    width: GAME.width,
    height: GAME.height,
    show: false,
    frame: false,
    resizable: false,
    useContentSize: true,
    webPreferences: {
      preload: path.join(ROOT, "src", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true
    }
  });
  win.webContents.setFrameRate(30);
  await win.loadFile(path.join(ROOT, "src", "renderer", "index.html"));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const errors = [];
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 2 && !/Electron Security Warning/.test(message)) errors.push(message);
  });
  win.webContents.send("hud-config", { opacity: overlay.opacity, compact: overlay.compact, scale: 1, language: UI });
  await wait(1200);

  const setBackground = (css) => win.webContents.executeJavaScript(
    `document.documentElement.style.background = ${JSON.stringify(css)}; document.documentElement.style.minHeight = "100vh"; document.body.style.background = "transparent"; true`
  );
  const saved = [];
  const suffix = full ? "-full" : "";
  for (const scenario of scenarios()) {
    if (only && !scenario.name.includes(only)) continue;
    if (scenario.status) win.webContents.send("status", localize(scenario.status, UI));
    win.webContents.send("analysis", scenario.payload);
    await wait(700);
    const size = await win.webContents.executeJavaScript(
      "(() => { const r = document.getElementById('card').getBoundingClientRect(); return { width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()"
    );
    const bounds = computeOverlayBounds(GAME, size, { ...overlay, scale: 1 });
    await win.webContents.executeJavaScript(
      `document.documentElement.style.setProperty("--hud-x", "${bounds.x}px"); document.documentElement.style.setProperty("--hud-y", "${bounds.y}px"); true`
    );
    const isKey = KEY_STATES.includes(scenario.name);
    const backgrounds = isKey ? Object.keys(BACKGROUNDS) : ["game"];
    for (const name of backgrounds) {
      const css = BACKGROUNDS[name]() || BACKGROUNDS.busy();
      await setBackground(css);
      await wait(250);
      const pad = 24;
      const rect = {
        x: Math.max(0, bounds.x - pad),
        y: Math.max(0, bounds.y - pad),
        width: Math.min(GAME.width, size.width + pad * 2),
        height: Math.min(GAME.height, size.height + pad * 2)
      };
      const crop = await win.webContents.capturePage(rect);
      const file = path.join(OUT_DIR, `${scenario.name}${suffix}${name === "game" ? "" : `-${name}`}.png`);
      fs.writeFileSync(file, crop.toPNG());
      if (name === "game") saved.push(`${file}  (карточка ${size.width}×${size.height})`);
      if (isKey && name === "game") {
        const frame = await win.webContents.capturePage();
        const frameFile = path.join(OUT_DIR, `${scenario.name}${suffix}-frame.png`);
        fs.writeFileSync(frameFile, frame.resize({ width: GAME.width }).toPNG());
      }
    }
  }
  console.log(saved.join("\n"));
  if (errors.length) console.error(`renderer errors:\n${errors.join("\n")}`);
  app.exit(errors.length ? 1 : 0);
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
