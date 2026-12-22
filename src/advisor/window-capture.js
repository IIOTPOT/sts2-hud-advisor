const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execFile = promisify(childProcess.execFile);

const MAC_WINDOW_LIST_SCRIPT = `
import Foundation
import CoreGraphics

func numberValue(_ value: Any?) -> Double {
  if let number = value as? NSNumber {
    return number.doubleValue
  }
  if let double = value as? Double {
    return double
  }
  if let int = value as? Int {
    return Double(int)
  }
  return 0
}

let options = CGWindowListOption(arrayLiteral: .optionOnScreenOnly, .excludeDesktopElements)
let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
var windows: [[String: Any]] = []

for info in infoList {
  guard let id = info[kCGWindowNumber as String] as? NSNumber else {
    continue
  }

  let ownerName = info[kCGWindowOwnerName as String] as? String ?? ""
  let name = info[kCGWindowName as String] as? String ?? ""
  let bounds = info[kCGWindowBounds as String] as? [String: Any] ?? [:]

  windows.append([
    "id": id.intValue,
    "ownerName": ownerName,
    "name": name,
    "x": numberValue(bounds["X"]),
    "y": numberValue(bounds["Y"]),
    "width": numberValue(bounds["Width"]),
    "height": numberValue(bounds["Height"]),
    "layer": numberValue(info[kCGWindowLayer as String])
  ])
}

let data = try JSONSerialization.data(withJSONObject: windows, options: [])
print(String(data: data, encoding: .utf8) ?? "[]")
`;

function normalizeWindowName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactWindowName(value) {
  return normalizeWindowName(value).replace(/\s+/g, "");
}

function namesMatchCandidate(candidateName, targetName) {
  const target = normalizeWindowName(targetName);
  const candidate = normalizeWindowName(candidateName);
  const compactTarget = compactWindowName(targetName);
  const compactCandidate = compactWindowName(candidateName);

  if (!target || !candidate) return false;
  return candidate === target
    || candidate.includes(target)
    || target.includes(candidate)
    || compactCandidate === compactTarget
    || compactCandidate.includes(compactTarget)
    || compactTarget.includes(compactCandidate);
}

function scoreWindowCandidate(windowInfo, targetName) {
  const area = Number(windowInfo.width || 0) * Number(windowInfo.height || 0);

  if (!normalizeWindowName(targetName) || area < 200 * 200) return 0;
  if (namesMatchCandidate(windowInfo.ownerName, targetName) && namesMatchCandidate(windowInfo.name, targetName)) {
    return 100000000 + area;
  }
  if (namesMatchCandidate(windowInfo.ownerName, targetName)) return 90000000 + area;
  if (namesMatchCandidate(windowInfo.name, targetName)) return 80000000 + area;
  return 0;
}

function selectBestWindow(windows, targetName) {
  return [...(windows || [])]
    .map((windowInfo) => ({
      ...windowInfo,
      score: scoreWindowCandidate(windowInfo, targetName)
    }))
    .filter((windowInfo) => windowInfo.score > 0)
    .sort((a, b) => b.score - a.score)[0] || null;
}

// `swift -e` компилирует скрипт при каждом вызове (~0,25 с CPU, ~2,7 млрд инструкций), а HUD
// спрашивает окно игры регулярно. Поэтому скрипт один раз собирается swiftc в маленький бинарь
// (кэш по хэшу скрипта в ~/Library/Caches), и дальше вызов стоит ~40 млн инструкций.
// Не собралось (нет swiftc, нет прав) — прежний путь `swift -e`.
const WINDOW_HELPER_DIR = path.join(os.homedir(), "Library", "Caches", "sts2-local-hud-advisor");
const WINDOW_HELPER_PATH = path.join(
  WINDOW_HELPER_DIR,
  `window-list-${crypto.createHash("sha1").update(MAC_WINDOW_LIST_SCRIPT).digest("hex").slice(0, 12)}`
);
let windowHelperPromise = null;

function buildWindowHelper() {
  if (!windowHelperPromise) {
    windowHelperPromise = (async () => {
      try {
        fs.accessSync(WINDOW_HELPER_PATH, fs.constants.X_OK);
        return WINDOW_HELPER_PATH;
      } catch {
        // Ещё не собран.
      }
      fs.mkdirSync(WINDOW_HELPER_DIR, { recursive: true });
      const source = `${WINDOW_HELPER_PATH}.swift`;
      const tmpBinary = `${WINDOW_HELPER_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(source, MAC_WINDOW_LIST_SCRIPT);
      await execFile("swiftc", ["-O", source, "-o", tmpBinary], { timeout: 120000 });
      fs.renameSync(tmpBinary, WINDOW_HELPER_PATH);
      return WINDOW_HELPER_PATH;
    })().catch(() => null);
  }
  return windowHelperPromise;
}

async function listMacWindows() {
  if (process.platform !== "darwin") return [];

  const helper = await buildWindowHelper();
  const options = { timeout: 5000, maxBuffer: 4 * 1024 * 1024 };
  if (helper) {
    try {
      const { stdout } = await execFile(helper, [], options);
      return JSON.parse(stdout || "[]");
    } catch {
      // Бинарь повреждён или удалён — пересоберём при следующем вызове, сейчас — swift -e.
      windowHelperPromise = null;
      try { fs.unlinkSync(helper); } catch { /* уже нет */ }
    }
  }

  const { stdout } = await execFile("swift", ["-e", MAC_WINDOW_LIST_SCRIPT], options);
  return JSON.parse(stdout || "[]");
}

async function getMacWindowBounds(targetName) {
  if (process.platform !== "darwin") {
    throw new Error("Native window bounds are only available on macOS.");
  }

  const windows = await listMacWindows();
  const windowInfo = selectBestWindow(windows, targetName);
  if (!windowInfo) {
    throw new Error(`Could not find a visible ${targetName} window.`);
  }

  return {
    x: Math.round(Number(windowInfo.x || 0)),
    y: Math.round(Number(windowInfo.y || 0)),
    width: Math.round(Number(windowInfo.width || 0)),
    height: Math.round(Number(windowInfo.height || 0)),
    source: `cg-window:${windowInfo.id}`,
    sourceName: windowInfo.name || windowInfo.ownerName || targetName
  };
}

async function captureMacWindow(targetName, captureDir) {
  if (process.platform !== "darwin") {
    throw new Error("Native window capture is only available on macOS.");
  }

  const windows = await listMacWindows();
  const windowInfo = selectBestWindow(windows, targetName);
  if (!windowInfo) {
    throw new Error(`Could not find a visible ${targetName} window for native capture.`);
  }

  fs.mkdirSync(captureDir, { recursive: true });
  const capturePath = path.join(captureDir, "latest-window.png");

  await execFile("screencapture", [
    "-x",
    "-o",
    "-l",
    String(windowInfo.id),
    capturePath
  ], {
    timeout: 8000,
    maxBuffer: 1024 * 1024
  });

  const png = fs.readFileSync(capturePath);
  if (!png.length) {
    throw new Error("Native window capture returned an empty image. Check Screen Recording permission.");
  }

  return {
    sourceName: windowInfo.name || windowInfo.ownerName || targetName,
    sourceId: `cg-window:${windowInfo.id}`,
    sourceType: "mac-window",
    bounds: {
      x: Math.round(Number(windowInfo.x || 0)),
      y: Math.round(Number(windowInfo.y || 0)),
      width: Math.round(Number(windowInfo.width || 0)),
      height: Math.round(Number(windowInfo.height || 0))
    },
    capturePath,
    png
  };
}

module.exports = {
  buildWindowHelper,
  captureMacWindow,
  getMacWindowBounds,
  listMacWindows,
  namesMatchCandidate,
  normalizeWindowName,
  scoreWindowCandidate,
  selectBestWindow
};
