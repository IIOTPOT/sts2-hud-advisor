#!/usr/bin/env node
// Runs all tests in a copy that has only committed files (HEAD), with an empty home folder.
// Catches code and tests that need a git-ignored file or data of this computer.
//
//   npm run test:clean
//
// Plain Node only, no Electron. Uncommitted changes are not tested. node_modules is linked from this folder.

const childProcess = require("node:child_process");
const { withCleanCopy } = require("./lib/clean-copy");

function runTests({ copy, testEnv }) {
  const tests = childProcess.spawnSync(process.execPath, ["--test", "test/**/*.test.js"], {
    cwd: copy, env: testEnv, encoding: "utf8", maxBuffer: 256 * 1024 * 1024
  });
  const output = `${tests.stdout || ""}${tests.stderr || ""}`;
  // A missing project file is an error even if the tests survive it.
  const missing = [...new Set(output.split(/\r?\n/).filter((line) => line.includes("failed to read") && line.includes(copy)))];
  const failed = tests.status !== 0 || missing.length > 0;
  if (failed) console.error(output || tests.error?.message);
  if (missing.length) console.error(`Files that are not in git were read:\n${missing.join("\n")}`);
  console.log(output.split(/\r?\n/).filter((line) => /^(ℹ|#) (tests|pass|fail) /.test(line)).join("\n"));
  console.log(failed ? "test:clean: FAILED" : "test:clean: passed with committed files only");
  process.exitCode = failed ? 1 : 0;
}

withCleanCopy(runTests).catch((error) => {
  console.error(`test:clean: ${error.message}`);
  process.exitCode = 1;
});
