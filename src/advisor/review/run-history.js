"use strict";

// Поиск и чтение истории забегов STS2 (history/*.run). Вынесено из
// scripts/calibrate-history.js без изменения поведения. Только чтение; файлы
// забегов — личные данные игрока, модуль их никуда не отправляет.

const fs = require("node:fs");
const path = require("node:path");
const { gameDataDirs } = require("../platform-paths");

// historyDirs — default Godot history locations (mirror game-save.js path
// knowledge). Both the SlayTheSpire2 support tree and the Steam userdata mirror
// can hold the same runs; dedupe handles the overlap.
function historyDirs(homeDir = null) {
  return gameDataDirs(homeDir ? { home: homeDir } : {}).flatMap(historyDirsIn);
}

function historyDirsIn(gameSupport) {
  const dirs = [];
  // .../steam/<steamid>/profile<N>/saves/history
  // .../steam/<steamid>/modded/profile<N>/saves/history — с включёнными модами
  // (например StsHudBridge) игра ведёт отдельный профиль.
  const gameSupportSteam = path.join(gameSupport, "steam");
  for (const steamId of safeReadDir(gameSupportSteam)) {
    const root = path.join(gameSupportSteam, steamId);
    for (const base of [root, path.join(root, "modded")]) {
      for (const profile of safeReadDir(base)) {
        if (!/^profile\d+$/i.test(profile)) continue;
        dirs.push(path.join(base, profile, "saves", "history"));
      }
    }
  }
  // .../default/<group>/profile<N>/saves/history
  const gameSupportDefault = path.join(gameSupport, "default");
  for (const group of safeReadDir(gameSupportDefault)) {
    const root = path.join(gameSupportDefault, group);
    for (const profile of safeReadDir(root)) {
      if (!/^profile\d+$/i.test(profile)) continue;
      dirs.push(path.join(root, profile, "saves", "history"));
    }
  }
  return dirs;
}

function safeReadDir(dirPath) {
  try {
    return fs.readdirSync(dirPath);
  } catch (_error) {
    return [];
  }
}

// listRunFiles — collect .run file paths from the given dirs (skip *.backup).
function listRunFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    for (const name of safeReadDir(dir)) {
      if (!name.endsWith(".run") || name.endsWith(".backup")) continue;
      files.push(path.join(dir, name));
    }
  }
  return files;
}

// readRun — defensive JSON parse; returns null on unreadable/non-JSON (never
// throws — corrupt personal files must not crash the harness, matching the
// game-save.js readJson pattern).
function readRun(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return null;
  }
}

module.exports = { historyDirs, safeReadDir, listRunFiles, readRun };
