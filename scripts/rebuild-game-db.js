const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const execFile = promisify(childProcess.execFile);

const PROJECT_ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(PROJECT_ROOT, "data");
const CARD_DB_PATH = path.join(DATA_DIR, "generated-card-db.json");
const RELEASE_INFO_RELATIVE = "release_info.json";

const GAME_RESOURCE_CANDIDATES = [
  path.join(
    process.env.HOME || "",
    "Library/Application Support/Steam/steamapps/common",
    "Slay the Spire 2/SlayTheSpire2.app/Contents/Resources"
  ),
  path.join(
    process.env.HOME || "",
    "Library/Application Support/Steam/steamapps/common",
    "SlayTheSpire2/SlayTheSpire2.app/Contents/Resources"
  ),
  "/Applications/Slay the Spire 2.app/Contents/Resources",
  process.env.STS2_RESOURCES_PATH || null
].filter(Boolean);

function readJson(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); } catch { return null; }
}

function findGameResources() {
  for (const candidate of GAME_RESOURCE_CANDIDATES) {
    const releasePath = path.join(candidate, RELEASE_INFO_RELATIVE);
    if (fs.existsSync(releasePath)) {
      return candidate;
    }
  }
  return null;
}

function readInstalledGameVersion(gameResourcesPath) {
  const release = readJson(path.join(gameResourcesPath, RELEASE_INFO_RELATIVE));
  if (release?.version) return release.version;
  // Fallback: check .pck mtime
  for (const file of fs.readdirSync(gameResourcesPath)) {
    if (file.endsWith(".pck")) {
      const stat = fs.statSync(path.join(gameResourcesPath, file));
      return `pck-mtime-${stat.mtimeMs}`;
    }
  }
  return null;
}

function readCurrentDbVersion() {
  const db = readJson(CARD_DB_PATH);
  return db?.source?.release?.version || db?.source?.gameVersion || null;
}

function getScriptPath(name) {
  return path.join(PROJECT_ROOT, "scripts", name);
}

async function runPythonScript(script, ...args) {
  const scriptPath = getScriptPath(script);
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Script not found: ${scriptPath}`);
  }
  const { stdout, stderr } = await execFile("python3", [scriptPath, ...args], {
    timeout: 300000,
    maxBuffer: 8 * 1024 * 1024
  });
  if (stderr) process.stderr.write(stderr);
  return stdout.trim();
}

async function runNodeScript(script, ...args) {
  const scriptPath = getScriptPath(script);
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Script not found: ${scriptPath}`);
  }
  const { stdout, stderr } = await execFile("node", [scriptPath, ...args], {
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024
  });
  if (stderr) process.stderr.write(stderr);
  return stdout.trim();
}

async function checkAndRebuildGameDb() {
  const gameResourcesPath = findGameResources();
  if (!gameResourcesPath) {
    return { rebuilt: false, reason: "game not found" };
  }

  const installedVersion = readInstalledGameVersion(gameResourcesPath);
  if (!installedVersion) {
    return { rebuilt: false, reason: "could not determine game version" };
  }

  const dbVersion = readCurrentDbVersion();
  if (dbVersion === installedVersion) {
    return { rebuilt: false, reason: "up to date", version: installedVersion };
  }

  await runPythonScript("extract-assembly-types.py");
  await runNodeScript("extract-game-strings.js");
  // build-game-db.js also calls buildCardDb internally
  await runNodeScript("build-game-db.js");
  await runNodeScript("build-auto-card-priors.js");

  return {
    rebuilt: true,
    oldVersion: dbVersion,
    newVersion: installedVersion,
    gameResourcesPath
  };
}

if (require.main === module) {
  checkAndRebuildGameDb().then((result) => {
    if (result.rebuilt) {
      console.log(`Game DB rebuilt: ${result.oldVersion} → ${result.newVersion}`);
    } else {
      console.log(`Game DB is current (${result.reason}): ${result.version || ""}`);
    }
  }).catch((error) => {
    console.error(`Rebuild failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { checkAndRebuildGameDb, findGameResources };
