const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const execFile = promisify(childProcess.execFile);
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const VISION_SCRIPT = path.join(PROJECT_ROOT, "scripts", "vision-ocr.swift");

let cachedSwiftPath = null;

async function findSwift() {
  if (cachedSwiftPath) return cachedSwiftPath;

  const candidates = [
    process.env.SWIFT_PATH,
    "/usr/bin/swift",
    "swift"
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await execFile(candidate, ["--version"], { timeout: 3000 });
      cachedSwiftPath = candidate;
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }

  throw new Error("Swift was not found, so Apple Vision OCR is unavailable.");
}

function numberOrZero(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function parseVisionOutput(stdout, imagePath = null) {
  const parsed = JSON.parse(String(stdout || "").trim() || "{}");
  const observations = Array.isArray(parsed.observations) ? parsed.observations : [];
  const lines = observations
    .map((observation) => ({
      text: String(observation.text || "").trim(),
      conf: Math.round(numberOrZero(observation.confidence) * 100),
      left: Math.round(numberOrZero(observation.x)),
      top: Math.round(numberOrZero(observation.y)),
      width: Math.round(numberOrZero(observation.width)),
      height: Math.round(numberOrZero(observation.height)),
      engine: "vision"
    }))
    .filter((line) => line.text && line.conf > 0)
    .sort((a, b) => a.top - b.top || a.left - b.left);

  const confidence = lines.length
    ? Math.round(lines.reduce((sum, line) => sum + line.conf, 0) / lines.length)
    : 0;

  return {
    text: lines.map((line) => line.text).join("\n"),
    lines,
    words: [],
    confidence,
    engine: "vision",
    imagePath,
    size: {
      width: Number(parsed.width) || null,
      height: Number(parsed.height) || null
    }
  };
}

async function visionOcrImage(imagePath, options = {}) {
  if (process.platform !== "darwin") {
    throw new Error("Apple Vision OCR is only available on macOS.");
  }
  if (!fs.existsSync(imagePath)) {
    throw new Error(`Image does not exist: ${imagePath}`);
  }

  const swift = await findSwift();
  const scriptPath = options.scriptPath || VISION_SCRIPT;
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Vision OCR helper does not exist: ${scriptPath}`);
  }

  const { stdout } = await execFile(swift, [scriptPath, imagePath], {
    timeout: options.timeoutMs || 12000,
    maxBuffer: 8 * 1024 * 1024
  });

  return parseVisionOutput(stdout, imagePath);
}

module.exports = {
  findSwift,
  parseVisionOutput,
  visionOcrImage
};
