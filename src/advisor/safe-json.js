const fs = require("node:fs");

const loggedOnce = new Set();

function readJsonSafe(filePath, options = {}) {
  const { fallback = null, onError = null, label = filePath, once = false } = options;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    const key = `${label}|${filePath}`;
    if (!once || !loggedOnce.has(key)) {
      if (once) loggedOnce.add(key);
      console.error(`${label}: failed to read ${filePath}: ${error.message}`);
    }
    if (typeof onError === "function") onError(error);
    return fallback;
  }
}

module.exports = { readJsonSafe };
