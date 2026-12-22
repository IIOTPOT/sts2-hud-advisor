const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { visionOcrImage } = require("./vision-ocr");

const execFile = promisify(childProcess.execFile);

async function findTesseract() {
  const candidates = [
    process.env.TESSERACT_PATH,
    "/opt/homebrew/bin/tesseract",
    "/usr/local/bin/tesseract",
    "tesseract"
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await execFile(candidate, ["--version"], { timeout: 3000 });
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error("Tesseract was not found. Install it with `brew install tesseract` or set TESSERACT_PATH.");
}

function parseTsv(tsv) {
  const rows = tsv
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split("\t"));

  const header = rows.shift() || [];
  const index = Object.fromEntries(header.map((name, i) => [name, i]));
  const words = [];
  const lineMap = new Map();

  for (const row of rows) {
    const text = (row[index.text] || "").trim();
    const conf = Number(row[index.conf]);
    if (!text || Number.isNaN(conf) || conf < 0) continue;

    const word = {
      text,
      conf,
      left: Number(row[index.left] || 0),
      top: Number(row[index.top] || 0),
      width: Number(row[index.width] || 0),
      height: Number(row[index.height] || 0),
      block: row[index.block_num],
      paragraph: row[index.par_num],
      line: row[index.line_num]
    };
    words.push(word);

    const key = `${word.block}:${word.paragraph}:${word.line}`;
    if (!lineMap.has(key)) lineMap.set(key, []);
    lineMap.get(key).push(word);
  }

  const lines = [...lineMap.values()].map((lineWords) => {
    const sorted = lineWords.sort((a, b) => a.left - b.left);
    const conf = sorted.reduce((sum, word) => sum + word.conf, 0) / sorted.length;
    return {
      text: sorted.map((word) => word.text).join(" "),
      conf,
      top: Math.min(...sorted.map((word) => word.top)),
      left: Math.min(...sorted.map((word) => word.left))
    };
  });

  const confidence = words.length
    ? Math.round(words.reduce((sum, word) => sum + word.conf, 0) / words.length)
    : 0;

  return {
    text: lines.map((line) => line.text).join("\n"),
    lines,
    words,
    confidence
  };
}

function uniquePsmModes(primary, extraModes = []) {
  const seen = new Set();
  const result = [];
  for (const mode of [primary, ...extraModes]) {
    const key = String(mode || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

function mergeOcrResults(results) {
  const lines = results.flatMap((result) => result.lines || []);
  const words = results.flatMap((result) => result.words || []);
  const text = results
    .map((result) => result.text)
    .filter(Boolean)
    .join("\n");
  const confidence = results.length
    ? Math.round(results.reduce((sum, result) => sum + Number(result.confidence || 0), 0) / results.length)
    : 0;

  return {
    text,
    lines,
    words,
    confidence,
    engines: compactResultValues(results.map((result) => result.engine || (result.psmMode ? "tesseract" : null))),
    psmModes: results.map((result) => result.psmMode)
  };
}

function compactResultValues(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

async function ocrPngBuffer(pngBuffer, options = {}) {
  const tesseract = await findTesseract();
  const captureDir = options.captureDir || path.join(os.tmpdir(), "sts2-hud-advisor");
  fs.mkdirSync(captureDir, { recursive: true });

  const imagePath = path.join(captureDir, "latest.png");
  fs.writeFileSync(imagePath, pngBuffer);

  const psmModes = uniquePsmModes(options.psm || 6, options.extraPsmModes || []);
  const enginePromises = [];

  for (const psmMode of psmModes) {
    const args = [
      imagePath,
      "stdout",
      "-l",
      options.language || "eng",
      "--psm",
      psmMode,
      "tsv"
    ];
    enginePromises.push(
      execFile(tesseract, args, {
        timeout: options.timeoutMs || 12000,
        maxBuffer: 8 * 1024 * 1024
      }).then(({ stdout }) => ({
        ...parseTsv(stdout),
        engine: "tesseract",
        psmMode
      }))
    );
  }

  if (options.vision !== false && process.platform === "darwin") {
    enginePromises.push(
      visionOcrImage(imagePath, {
        timeoutMs: options.visionTimeoutMs || options.timeoutMs || 12000
      }).then((vision) => (vision.text ? { ...vision, psmMode: "vision" } : null))
        .catch((error) => {
          if (options.requireVision) throw error;
          return null;
        })
    );
  }

  const settled = await Promise.all(enginePromises);
  const results = settled.filter(Boolean);

  return {
    imagePath,
    ...mergeOcrResults(results)
  };
}

module.exports = {
  findTesseract,
  mergeOcrResults,
  ocrPngBuffer,
  parseTsv
};
