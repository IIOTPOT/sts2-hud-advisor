#!/usr/bin/env node
// Runs all tests in a copy that has only committed files (git archive HEAD), with an empty home
// folder. Catches code and tests that need a git-ignored file or data of this Mac.
//
//   npm run test:clean
//
// Uncommitted changes are not tested. node_modules is linked from this folder.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

function run(command, args, options = {}) {
  return childProcess.spawnSync(command, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options });
}

function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sts2-clean-")));
  try {
    const copy = path.join(temp, "copy");
    const home = path.join(temp, "home");
    const archive = path.join(temp, "head.tar");
    fs.mkdirSync(copy);
    fs.mkdirSync(home);
    for (const [command, args] of [["git", ["archive", "-o", archive, "HEAD"]], ["tar", ["-xf", archive, "-C", copy]]]) {
      const step = run(command, args, { cwd: ROOT });
      if (step.status !== 0) throw new Error(`${command}: ${step.stderr || step.error?.message}`);
    }
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(copy, "node_modules"));

    const env = { ...process.env, HOME: home };
    delete env.NODE_TEST_CONTEXT;
    const tests = run("npm", ["test", "--silent"], { cwd: copy, env });
    const output = `${tests.stdout || ""}${tests.stderr || ""}`;
    // A missing project file is an error even if the tests survive it.
    const missing = [...new Set(output.split("\n").filter((line) => line.includes("failed to read") && line.includes(copy)))];
    const failed = tests.status !== 0 || missing.length > 0;
    if (failed) console.error(output);
    if (missing.length) console.error(`Files that are not in git were read:\n${missing.join("\n")}`);
    console.log(output.split("\n").filter((line) => /^(ℹ|#) (tests|pass|fail) /.test(line)).join("\n"));
    console.log(failed ? "test:clean: FAILED" : "test:clean: passed with committed files only");
    process.exitCode = failed ? 1 : 0;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main();
