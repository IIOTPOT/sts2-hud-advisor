// Pictures of the HUD for the README: the real renderer, synthetic data (test/fixtures/mod-bridge),
// a plain drawn background. No game frames, no user data, no user settings.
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
const { withLocalNames } = require("../src/advisor/localized-names");
const i18n = require("../src/advisor/i18n");

const arg = (name, fallback) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || `--${name}=${fallback}`).slice(name.length + 3);
const LANG = arg("lang", "en");
const OUT_DIR = path.resolve(arg("out", path.join(ROOT, "docs", "images")));
const SCREENS = { combat: "combat-multi.json", reward: "card-reward.json", map: "map-low-hp.json", shop: "shop.json" };
const ZOOM = 2;
const PAD = 20;
const BACKGROUND = "radial-gradient(circle at 30% 20%, #33453f, #18211f 75%)";

function payloadFor(file) {
  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, file), "utf8"));
  const analysis = buildModAnalysis(interpretSnapshot(raw, { now: raw.ts, maxAgeMs: Number.MAX_SAFE_INTEGER }), {});
  const named = withLocalNames({ ...analysis, auto: true }, { lang: LANG === "ru" ? "rus" : "eng" });
  return i18n.localize ? i18n.localize(named, LANG) : named;
}

async function main() {
  if (i18n.setLanguage) i18n.setLanguage("both");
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
  for (const [name, file] of Object.entries(SCREENS)) {
    win.webContents.send("analysis", payloadFor(file));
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
