#!/usr/bin/env node
// Starts the real HUD (Electron) for a few seconds with a synthetic game state and checks that its
// window shows advice. No game needed. Runs in a clean copy: your settings and run-state.json are not
// touched. The home folder is the real one, and on macOS the test checks that the HUD leaves no entry
// in the keychain. The HUD is visible on the screen while it runs.
//
//   npm run smoke:hud          (Linux without a screen: xvfb-run -a npm run smoke:hud)

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT, withCleanCopy } = require("./lib/clean-copy");
const { assertRealHome } = require("../src/advisor/no-keychain");

const FIXTURE = path.join(ROOT, "test", "fixtures", "mod-bridge", "card-reward.json");
const TIMEOUT_MS = 90000;
// Its own app name, so that an entry in the keychain could only come from this run.
const APP_NAME = "sts2-hud-smoke-test";

// Reads only the presence of the entry, not its secret. null: not macOS.
function keychainEntry() {
  if (process.platform !== "darwin") return null;
  return childProcess.spawnSync("security", ["find-generic-password", "-s", `${APP_NAME} Safe Storage`], { stdio: "ignore" }).status === 0;
}

function smoke({ copy, temp }) {
  assertRealHome();
  if (keychainEntry()) throw new Error(`the keychain already has "${APP_NAME} Safe Storage": delete it in Keychain Access first.`);
  const manifest = path.join(copy, "package.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), name: APP_NAME }));
  const statePath = path.join(temp, "sts-hud-state.json");
  const snapshot = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  // The HUD ignores a state older than 10 s, so keep it fresh as the mod does.
  const write = () => {
    fs.writeFileSync(`${statePath}.tmp`, JSON.stringify({ ...snapshot, ts: Date.now() }));
    try {
      fs.renameSync(`${statePath}.tmp`, statePath);
    } catch {
      // Windows: the HUD is reading the file right now; the next write replaces it.
    }
  };
  write();
  const linux = process.platform === "linux";
  const hud = childProcess.spawn(require("electron"), [
    copy, `--user-data-dir=${path.join(temp, "electron")}`,
    // CI containers have no sandbox helper; X11 as in start-hud.sh.
    ...(linux ? ["--ozone-platform=x11", ...(process.env.CI ? ["--no-sandbox"] : [])] : [])
  ], { env: { ...process.env, STS2_HUD_DEBUG: "1", STS2_HUD_MOD_STATE: statePath }, stdio: ["ignore", "pipe", "pipe"] });

  return new Promise((resolve) => {
    let log = "";
    let shown = null;
    const refresh = setInterval(write, 2000);
    const timer = setTimeout(() => hud.kill(), TIMEOUT_MS);
    const read = (chunk) => {
      log += chunk;
      const text = log.match(/auto: card_reward → advice[\s\S]*?renderer shows: (.+)/)?.[1];
      if (text && !shown) {
        shown = text;
        hud.kill();
      }
    };
    hud.stdout.on("data", read);
    hud.stderr.on("data", read);
    hud.on("error", (error) => { log += error.message; });
    hud.on("close", () => {
      clearInterval(refresh);
      clearTimeout(timer);
      if (shown) console.log(`smoke:hud: the HUD shows "${shown.slice(0, 160)}"`);
      else console.error(`${log}\nsmoke:hud: FAILED, no advice in the window`);
      const entry = keychainEntry();
      if (entry) console.error("smoke:hud: FAILED, the HUD created an entry in the keychain");
      else if (entry === false) console.log("smoke:hud: no entry in the keychain");
      process.exitCode = shown && !entry ? 0 : 1;
      resolve();
    });
  });
}

withCleanCopy(smoke).catch((error) => {
  console.error(`smoke:hud: ${error.message}`);
  process.exitCode = 1;
});
