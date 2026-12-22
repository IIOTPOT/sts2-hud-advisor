const fs = require("node:fs");
const path = require("node:path");
const { readJsonSafe } = require("./safe-json");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const GENERATED_PATH = path.join(PROJECT_ROOT, "data", "generated-monsters-db.json");

function readJson(filePath) {
  return readJsonSafe(filePath, { fallback: null, label: "monster-db", once: true });
}

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

let cachedMonsters = null;
let cachedMtime = 0;

function getMtime() {
  try { return fs.statSync(GENERATED_PATH).mtimeMs; } catch { return 0; }
}

function loadMonsters() {
  const db = readJson(GENERATED_PATH);
  const monsters = db?.monsters || [];
  return monsters.map((m) => ({ ...m, _key: normalizeName(m.name) }));
}

function getAllMonsters() {
  const mtime = getMtime();
  if (!cachedMonsters || mtime > cachedMtime) {
    cachedMonsters = loadMonsters();
    cachedMtime = mtime;
  }
  return cachedMonsters;
}

function findMonsterByName(name) {
  const key = normalizeName(name);
  return getAllMonsters().find((m) => m._key === key) || null;
}

function invalidateMonsterCache() {
  cachedMonsters = null;
  cachedMtime = 0;
}

// RAMP_RE — слова рампящего/опасного архетипа в description (BAT-03). Регистро-
// независимо: усиление, удвоение блока, эскалация, мультипликаторы. Линейный
// анкеренный паттерн (без вложенных квантификаторов).
const RAMP_RE = /\b(strength|ramp|grow|double|escalat|multipl)/i;

// TAG_RE — теги опасного архетипа (record.tags), отдельно от описания.
// WR-02 fix: убран `block` — защитный/блок-тег НЕ означает «приоритет добивания»
// (инверсия логики: блокующий враг не опаснее). Оставляем только ramping/strength.
const TAG_RE = /ramp|strength/i;

// BUFF_RE / ATTACK_RE — анкеренные паттерны по STRUCTURED intent.type (regexp на
// тип намерения, не на текст description, которого в БД нет ни у одного монстра).
// Buff/GainStrength/Strength = усиление; SingleAttack/MultiAttack = атака.
// Линейные анкеренные паттерны (без вложенных квантификаторов) — ReDoS-safe.
const BUFF_RE = /^(buff|gainstrength|strength)$/i;
const ATTACK_RE = /^(single|multi)attack$/i;

// intentsIndicateRamping — чистый, NaN-safe, throw-free helper: определяет «рампящего/
// опасного» врага по STRUCTURED intents[] (а не по пустому description). Ramping = true,
// когда (a) есть buff/strength-намерение И хотя бы одно атакующее (усиление + урон), ИЛИ
// (b) урон атак строго возрастает по ходу ротации (эскалация). Любой не-массив / пустой /
// малформный вход → false без исключений.
function intentsIndicateRamping(intents) {
  if (!Array.isArray(intents)) return false;

  let hasBuff = false;
  let hasAttack = false;
  const attackDamages = [];

  for (const intent of intents) {
    const type = String((intent && intent.type) || "");
    if (BUFF_RE.test(type)) hasBuff = true;
    if (ATTACK_RE.test(type)) {
      hasAttack = true;
      // Эффективный урон атаки: totalDamage когда конечное число, иначе damage,
      // иначе пропускаем (missing damage = не-эскалирующий, NaN-safe).
      const total = Number(intent && intent.totalDamage);
      const dmg = Number(intent && intent.damage);
      if (Number.isFinite(total)) attackDamages.push(total);
      else if (Number.isFinite(dmg)) attackDamages.push(dmg);
    }
  }

  const buffPlusAttack = hasBuff && hasAttack;

  // Эскалация: >=2 числовых значения урона атак, строго возрастающих по порядку.
  let escalatingAttacks = false;
  if (attackDamages.length >= 2) {
    escalatingAttacks = true;
    for (let i = 1; i < attackDamages.length; i += 1) {
      if (!(attackDamages[i] > attackDamages[i - 1])) {
        escalatingAttacks = false;
        break;
      }
    }
  }

  return buffPlusAttack || escalatingAttacks;
}

// monsterDangerSignal — эвристика «приоритет добивания». Сохраняет старую
// description/tags-ветку verbatim (для монстров с непустым description — сейчас их 0,
// так что это no-op preservation), И добавляет STRUCTURED-intents ветку через
// intentsIndicateRamping(record.intents). Переиспользует findMonsterByName.
// reason — по контракту АНГЛИЙСКОЕ имя монстра (battle.js потребляет его в
// pickPriorityEnemyName как имя врага в фразе «Сначала добей ${target}»); русская
// качественная формулировка опасности живёт в battle.js, не здесь. Форма ответа
// строго { known, priority, reason }.
function monsterDangerSignal(name) {
  const record = findMonsterByName(name);
  if (!record) return { known: false, priority: false, reason: null };
  const priority = RAMP_RE.test(record.description || "")
    || (record.tags || []).some((tag) => TAG_RE.test(String(tag)))
    || intentsIndicateRamping(record.intents);
  return { known: true, priority, reason: priority ? record.name : null };
}

module.exports = {
  getAllMonsters,
  findMonsterByName,
  invalidateMonsterCache,
  intentsIndicateRamping,
  monsterDangerSignal
};
