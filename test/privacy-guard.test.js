const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Nothing personal in committed data, fixtures and docs: home folders, Steam account ids.
// Generators must write paths from the app bundle on, fixtures must be anonymous.

const ROOT = path.resolve(__dirname, "..");
const DIRS = ["data", "docs", "mod", "scripts", "src", "test"];
// Local, git-ignored files that may contain personal paths.
const LOCAL = /^(data\/(cache|telemetry)\/|mod\/(bin|obj|pack)\/|mod\/local\.props$|docs\/(PROJECT-HANDOFF\.md|superpowers\/))/;
const PATTERNS = [
  [/\/Users\/(?!you\b|name\b|<|\[|\.|")[A-Za-z0-9._-]+\//, "home folder"],
  [/\/home\/(?!runner\b)[a-z0-9._-]+\/(?=[A-Za-z])/, "home folder"],
  [/7656119(?!8000000000\b)\d{10}/, "Steam id"],
  [/userdata\/\d{5,}/, "Steam userdata id"]
];

function files(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return LOCAL.test(`${rel}/`) || entry.name === "__pycache__" ? [] : files(rel);
    return LOCAL.test(rel) || !/\.(js|json|md|py|cs|csproj|sh|swift|html|css|example)$/.test(rel) ? [] : [rel];
  });
}

test("privacy: no home folders or Steam ids in committed files", () => {
  const found = [];
  for (const file of DIRS.flatMap(files)) {
    if (file === "test/privacy-guard.test.js") continue;
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const [pattern, label] of PATTERNS) if (pattern.test(text)) found.push(`${file}: ${label}`);
  }
  assert.deepEqual(found, []);
});
