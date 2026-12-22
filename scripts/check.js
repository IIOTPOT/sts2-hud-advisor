#!/usr/bin/env node
// Syntax check of every source file (npm run check): node --check for .js, ast.parse for .py.
// The .py files are tools for rebuilding data; without Python they are skipped.
// New files are picked up by themselves.

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execFile = promisify(childProcess.execFile);
const ROOT = path.resolve(__dirname, "..");
const DIRS = ["src", "scripts", "test"];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__pycache__" ? [] : files(full);
    return /\.(js|py)$/.test(entry.name) ? [full] : [];
  });
}

async function findPython() {
  for (const command of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    try {
      const { stdout } = await execFile(command, ["-c", "import sys; print(sys.version_info[0])"]);
      if (stdout.trim() === "3") return command;
    } catch {
      // Not this one. On Windows "python3" can be a stub that opens the Store.
    }
  }
  return null;
}

async function main() {
  const python = await findPython();
  const all = DIRS.flatMap((dir) => files(path.join(ROOT, dir)));
  const queue = all.filter((file) => python || !file.endsWith(".py"));
  const skipped = all.length - queue.length;
  const total = queue.length;
  const errors = [];
  await Promise.all(Array.from({ length: Math.max(2, os.cpus().length) }, async () => {
    while (queue.length) {
      const file = queue.pop();
      const [command, args] = file.endsWith(".py")
        ? [python, ["-c", "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read(), sys.argv[1])", file]]
        : [process.execPath, ["--check", file]];
      try {
        await execFile(command, args);
      } catch (error) {
        errors.push(`${path.relative(ROOT, file)}\n${error.stderr || error.message}`);
      }
    }
  }));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
  console.log(`check: ${total} files, ${errors.length} with errors${skipped ? `; Python was not found, ${skipped} .py files skipped` : ""}`);
}

main();
