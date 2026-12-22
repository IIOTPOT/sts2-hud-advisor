const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { assertRealHome, foreignHome } = require("../src/advisor/no-keychain");

// The HUD must never touch the keychain of the user, and Electron must never start with a replaced HOME.
// That no entry really appears is checked by npm run smoke:hud on macOS.

const ROOT = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const scripts = fs.readdirSync(path.join(ROOT, "scripts")).filter((name) => name.endsWith(".js")).map((name) => `scripts/${name}`);

test("keychain: every Electron main process switches it off right after loading electron", () => {
  const mains = ["src/main.js", ...scripts].filter((file) => /\bapp\b[^;]*\} = require\("electron"\)/.test(read(file)));
  assert.ok(mains.includes("src/main.js") && mains.includes("scripts/hud-preview.js") && mains.includes("scripts/readme-images.js"));
  for (const file of mains) assert.match(read(file), /\} = require\("electron"\);\r?\nrequire\("[^"]*no-keychain"\)\.disableKeychain\(app\);/, file);
});

test("keychain: the switches are set before the app is ready", (t) => {
  const { disableKeychain } = require("../src/advisor/no-keychain");
  if (foreignHome()) return t.skip("this run has an empty home folder, and Electron is refused here");
  const switches = [];
  disableKeychain({ commandLine: { appendSwitch: (...args) => switches.push(args) } });
  assert.deepEqual(switches, [["use-mock-keychain"], ["password-store", "basic"]]);
});

test("keychain: a replaced home folder is refused on macOS", () => {
  const where = { home: "/tmp/empty", realHome: "/home/me" };
  assert.throws(() => assertRealHome({ ...where, platform: "darwin" }), /replaced HOME/);
  assert.doesNotThrow(() => assertRealHome({ platform: "darwin", home: "/home/me", realHome: "/home/me" }));
  assert.equal(foreignHome({ ...where, platform: "linux" }), false);
});

test("keychain: scripts that start Electron check the home folder, encrypted storage is not used", () => {
  const starters = scripts.filter((file) => /spawn\(require\("electron"\)/.test(read(file)));
  assert.deepEqual(starters, ["scripts/smoke-hud.js"]);
  for (const file of starters) {
    assert.match(read(file), /assertRealHome\(\)/, file);
    assert.doesNotMatch(read(file), /testEnv|HOME:/, file);
  }
  assert.doesNotMatch(read("src/main.js"), /safeStorage|\.cookies\b/);
});
