// A temporary copy of the project with committed files only (HEAD) and an empty home folder.
// The empty home is for plain Node only (testEnv). Electron must keep the real one: without the
// login keychain in HOME, macOS offers the user to reset the keychain (src/advisor/no-keychain.js).
// Only git and Node are needed, so it works the same on macOS, Windows and Linux.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");

function git(args, env) {
  const result = childProcess.spawnSync("git", args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr || result.error?.message}`);
}

// Variables that lead to the home folder on each system. A test that tries to start Electron fails:
// require("electron") gives a path that does not exist.
function emptyHomeEnv(home) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const name of ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "STS2GamePath", "STS2_RESOURCES_PATH", "STS2_LOCAL_DATA_DIR"]) delete env[name];
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    ELECTRON_OVERRIDE_DIST_PATH: path.join(home, "no-electron-in-tests")
  };
}

// use({ copy, temp, testEnv }) may be async; the copy is removed afterwards.
async function withCleanCopy(use) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sts2-clean-")));
  const copy = path.join(temp, "copy");
  const home = path.join(temp, "home");
  const modules = path.join(copy, "node_modules");
  try {
    const testEnv = emptyHomeEnv(home);
    for (const dir of [copy, home, testEnv.APPDATA, testEnv.LOCALAPPDATA]) fs.mkdirSync(dir, { recursive: true });
    // A separate index file: the real index of the repository is not touched.
    const index = { GIT_INDEX_FILE: path.join(temp, "index") };
    git(["read-tree", "HEAD"], index);
    git(["checkout-index", "--all", `--prefix=${copy.split(path.sep).join("/")}/`], index);
    fs.symlinkSync(path.join(ROOT, "node_modules"), modules, "junction");
    return await use({ copy, temp, testEnv });
  } finally {
    // The link first, so that a recursive delete never follows it into the real node_modules.
    try {
      fs.unlinkSync(modules);
    } catch {
      // The link was not made.
    }
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

module.exports = { ROOT, withCleanCopy };
