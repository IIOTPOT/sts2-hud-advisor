// Pictures of the HUD for the README: the real renderer, synthetic data (test/fixtures/mod-bridge),
// a plain drawn background. No game frames, no user data, no user settings. Names stay in English in both
// languages: translations of names belong to the game and must not get into git, pictures included.
//
//   npx electron scripts/readme-images.js --lang=en            → docs/images/hud-<screen>.en.png
//   npx electron scripts/readme-images.js --lang=ru --out=DIR

const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
require("../src/advisor/no-keychain").disableKeychain(app);

const ROOT = path.resolve(__dirname, "..");
const FIXTURES = path.join(ROOT, "test", "fixtures", "mod-bridge");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const i18n = require("../src/advisor/i18n");

const arg = (name, fallback) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || `--${name}=${fallback}`).slice(name.length + 3);
const LANG = arg("lang", "en");
const OUT_DIR = path.resolve(arg("out", path.join(ROOT, "docs", "images")));
const TS = 1797700000000;
const SCREENS = {
  combat: () => fixture("combat-multi.json"),
  choice: combatChoice,
  reward: () => fixture("card-reward.json"),
  event: neow,
  shop: () => fixture("shop.json"),
  rest: () => fixture("rest-low-hp.json"),
  map: () => fixture("map-low-hp.json")
};
const ZOOM = 2;
const PAD = 20;
const BACKGROUND = "radial-gradient(circle at 30% 20%, #33453f, #18211f 75%)";

function fixture(file) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, file), "utf8"));
}

// Neow with three invented offers.
function neow() {
  const raw = fixture("event-neow-relics.json");
  ["LARGE_CAPSULE", "WINGED_BOOTS", "HEFTY_TABLET"].forEach((id, i) => { raw.event.options[i].relic = `RELIC.${id}`; });
  return raw;
}

// An invented fight with a card choice: one card of the discard pile into the hand.
function combatChoice() {
  const card = (id, type, cost, vars, extra = {}) => ({
    id: `CARD.${id}`, name: `loc:${id}`, upgraded: false, upgrades: 0, type, rarity: "Common", enchantment: null, cost,
    costsX: false, starCost: null, canPlay: true, target: type === "Attack" ? "AnyEnemy" : "Self", keywords: [], vars, ...extra
  });
  const damage = (n) => ({ Damage: { base: n, value: n, vs: [n] } });
  const block = (n) => ({ Block: { base: n, value: n } });
  const strike = card("STRIKE_SILENT", "Attack", 1, damage(6));
  const defend = card("DEFEND_SILENT", "Skill", 1, block(5));
  const cards = [
    card("THE_HUNT", "Attack", 1, damage(10), { rarity: "Rare", keywords: ["Exhaust"] }),
    card("BACKSTAB", "Attack", 0, damage(11), { rarity: "Uncommon", keywords: ["Innate", "Exhaust"] }),
    card("BACKFLIP", "Skill", 1, { ...block(5), Cards: { base: 2, value: 2 } }),
    card("ASCENDERS_BANE", "Curse", -1, {}, { canPlay: false, keywords: ["Unplayable", "Ethereal"] })
  ];
  const raw = fixture("combat-block.json");
  Object.assign(raw, { schema: "sts-hud-bridge/0.3.14", screen: "NCombatPileCardSelectScreen", screenType: "combat_card_select" });
  Object.assign(raw.run, { characterId: "CHARACTER.SILENT", character: "loc:Silent", hp: 34, maxHp: 70 });
  Object.assign(raw.combat, {
    energy: 2, maxEnergy: 3, turnState: "busy", hand: [strike, strike, defend], handLimit: 10, potions: [], orbs: [], orbSlots: 0,
    player: { hp: 34, maxHp: 70, block: 0, powers: [] },
    drawPile: 3, drawPileCards: [strike, defend, defend], discardPile: cards.length, discardPileCards: cards, exhaustPileCards: []
  });
  raw.combat.enemies = [{ ...raw.combat.enemies[0], hp: 23, maxHp: 44 }];
  raw.combatSelect = { kind: "pile", pile: "Discard", purpose: "HOLOGRAM.selectionScreenPrompt", minSelect: 1, maxSelect: 1, resolving: [], cards };
  return raw;
}

function payloadFor(build) {
  const raw = { ...build(), ts: TS };
  const analysis = buildModAnalysis(interpretSnapshot(raw, { now: TS, maxAgeMs: Number.MAX_SAFE_INTEGER }), {});
  if (!analysis) throw new Error("no advice for this picture");
  return i18n.localize({ ...analysis, auto: true }, LANG);
}

async function main() {
  i18n.setLanguage("both");
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const win = new BrowserWindow({
    width: 1000, height: 1200, show: false, frame: false, useContentSize: true,
    webPreferences: { preload: path.join(ROOT, "src", "preload.js"), contextIsolation: true, nodeIntegration: false, offscreen: true }
  });
  await win.loadFile(path.join(ROOT, "src", "renderer", "index.html"));
  win.webContents.setZoomFactor(ZOOM);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  win.webContents.send("hud-config", { opacity: 0.8, compact: true, scale: 1, lang: LANG, language: LANG });
  await win.webContents.executeJavaScript(
    `document.documentElement.style.background = ${JSON.stringify(BACKGROUND)}; document.documentElement.style.minHeight = "100vh";
     document.body.style.background = "transparent";
     document.documentElement.style.setProperty("--hud-x", "${PAD}px"); document.documentElement.style.setProperty("--hud-y", "${PAD}px"); true`
  );
  await wait(1000);
  for (const [name, build] of Object.entries(SCREENS)) {
    win.webContents.send("analysis", payloadFor(build));
    await wait(800);
    const card = await win.webContents.executeJavaScript(
      "(() => { const r = document.getElementById('card').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()"
    );
    const shot = await win.webContents.capturePage({
      x: Math.max(0, Math.floor((card.x - PAD) * ZOOM)),
      y: Math.max(0, Math.floor((card.y - PAD) * ZOOM)),
      width: Math.ceil((card.width + PAD * 2) * ZOOM),
      height: Math.ceil((card.height + PAD * 2) * ZOOM)
    });
    const out = path.join(OUT_DIR, `hud-${name}.${LANG}.png`);
    fs.writeFileSync(out, shot.toPNG());
    console.log(path.relative(ROOT, out), JSON.stringify(shot.getSize()));
  }
  app.exit(0);
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});
