const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Два языка интерфейса: полнота словарей, одинаковые решения, никаких русских строк мимо словаря,
// смена языка без пересчёта. Язык каждой проверки задан явно (withLanguage).

const ROOT = path.join(__dirname, "..");
const FIXTURES = path.join(__dirname, "fixtures", "mod-bridge");
const { STRINGS, DEFAULT_LANGUAGE, capitalize, dataText, each, getLanguage, localize, resolve, tr, withLanguage } = require("../src/advisor/i18n");
const { interpretSnapshot, buildModAnalysis } = require("../src/advisor/mod-bridge");
const { buildStatusAnalysis } = require("../src/advisor/auto-hud");
const { presentAnalysis } = require("../src/advisor/present");
const { loadSettings, saveSettings } = require("../src/advisor/settings");
const renderer = require("../src/renderer/strings");

const CYRILLIC = /[\u0400-\u04FF]/;
const MARKS = /[\uE000-\uE002]/;

function walkJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkJs(full);
    return entry.name.endsWith(".js") ? [full] : [];
  });
}

const DICTIONARY = /src[\\/](advisor[\\/]strings[\\/].*|renderer[\\/]strings)\.js$/;
const SOURCES = walkJs(path.join(ROOT, "src")).filter((file) => !DICTIONARY.test(file));

// Код без комментариев. Строки, шаблоны и регулярки остаются как есть.
function stripComments(source) {
  let out = "";
  let i = 0;
  let lastCode = "";
  const copyUntil = (end) => {
    out += source.slice(i, end);
    i = end;
  };
  const templates = [];
  const quoted = (from, close) => {
    let j = from + 1;
    while (j < source.length && source[j] !== close) j += source[j] === "\\" ? 2 : 1;
    return j + 1;
  };
  const template = (from) => {
    let j = from;
    while (j < source.length) {
      if (source[j] === "\\") j += 2;
      else if (source[j] === "`") return { end: j + 1, open: false };
      else if (source[j] === "$" && source[j + 1] === "{") return { end: j + 2, open: true };
      else j += 1;
    }
    return { end: j, open: false };
  };
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2) + 2;
      out += source.slice(i, end).replace(/[^\n]/g, "");
      i = end;
      continue;
    }
    if (c === "\"" || c === "'") {
      copyUntil(quoted(i, c));
      lastCode = c;
      continue;
    }
    if (c === "`" || (c === "}" && templates.length && templates.at(-1) === 0)) {
      if (c === "}") templates.pop();
      const part = template(i + 1);
      copyUntil(part.end);
      if (part.open) templates.push(0);
      lastCode = part.open ? "(" : "`";
      continue;
    }
    if (c === "/" && (/[(,=:[!&|?{};\n]/.test(lastCode) || lastCode === "" || /\breturn\s*$/.test(out))) {
      let j = i + 1;
      let inClass = false;
      while (source[j] !== "/" || inClass) {
        if (source[j] === "\\") j += 1;
        else if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        j += 1;
      }
      copyUntil(j + 1);
      lastCode = "/";
      continue;
    }
    if (templates.length && c === "{") templates[templates.length - 1] += 1;
    if (templates.length && c === "}") templates[templates.length - 1] -= 1;
    if (!/\s/.test(c)) lastCode = c;
    out += c;
    i += 1;
  }
  return out;
}

function paramsOf(text) {
  return [...new Set([...text.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort();
}

function strings(value, visit, at = "") {
  if (typeof value === "string") visit(value, at);
  else if (value && typeof value === "object") for (const key of Object.keys(value)) strings(value[key], visit, `${at}.${key}`);
}

// Форма решения: всё, кроме самих текстов.
function shape(value) {
  if (typeof value === "string") return "text";
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]));
  return value;
}

function analyze(raw) {
  const mod = interpretSnapshot(structuredClone(raw), { now: Date.parse(raw.ts) || 0, maxAgeMs: Number.MAX_SAFE_INTEGER });
  const analysis = buildModAnalysis(mod, {}) || buildStatusAnalysis(mod, { gameRunning: true });
  const plain = JSON.parse(JSON.stringify(analysis));
  delete plain.analyzedAt;
  return plain;
}

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

const english = (name) => withLanguage("en", () => analyze(fixture(name)));

test("словарь: у каждого ключа оба языка, одни и те же подстановки, в английском нет кириллицы", () => {
  const all = [
    ...Object.entries(STRINGS),
    ...Object.entries(renderer.STRINGS).map(([key, entry]) => [`renderer.${key}`, entry])
  ];
  assert.ok(all.length > 1000);
  for (const [key, { ru, en }] of all) {
    assert.ok(typeof ru === "string" && ru, `${key}: нет ru`);
    assert.ok(typeof en === "string" && en, `${key}: нет en`);
    assert.doesNotMatch(en, CYRILLIC, `${key}: кириллица в en`);
    assert.deepEqual(paramsOf(en), paramsOf(ru), `${key}: разные подстановки`);
    for (const m of ru.matchAll(/\{\w+#([^}]*)\}/g)) assert.equal(m[1].split("|").length, 3, `${key}: у ru три формы числа`);
    for (const m of en.matchAll(/\{\w+#([^}]*)\}/g)) assert.equal(m[1].split("|").length, 2, `${key}: у en две формы числа`);
  }
  for (const [key, { ru, en }] of Object.entries(renderer.PATTERNS)) {
    assert.ok(ru instanceof RegExp && en instanceof RegExp, key);
    assert.doesNotMatch(en.source, CYRILLIC, key);
  }
});

test("словарь: каждый ключ из кода существует", () => {
  const missing = [];
  for (const file of [...SOURCES, path.join(ROOT, "scripts", "review-runs.js")]) {
    const code = stripComments(fs.readFileSync(file, "utf8"));
    for (const m of code.matchAll(/(?<![\w.])tr\("([^"]+)"/g)) if (!STRINGS[m[1]]) missing.push(`${path.basename(file)}: ${m[1]}`);
    for (const m of code.matchAll(/(?<![\w.])tx\("([^"]+)"/g)) if (!renderer.has(m[1])) missing.push(`${path.basename(file)}: ${m[1]}`);
    for (const m of code.matchAll(/(?<![\w.])pattern\("([^"]+)"/g)) if (!renderer.PATTERNS[m[1]]) missing.push(`${path.basename(file)}: ${m[1]}`);
  }
  assert.deepEqual(missing, []);
  assert.throws(() => tr("combat.noSuchKey"), /no string/);
});

test("защита: в src нет русских литералов вне словаря", () => {
  // Разрешено только разбирать русский текст самой игры и собственные буквенные диапазоны.
  const allowed = [
    ["src/advisor/advice/event.js", "HP_LOSS_RE"],
    ["src/advisor/localized-names.js", "А-Яа-яЁё"],
    ["src/renderer/renderer.js", "QUIET_STATUS"],
    ["src/renderer/renderer.js", "A-ZА-ЯЁ0-9"]
  ];
  const found = [];
  for (const file of SOURCES) {
    const rel = path.relative(ROOT, file).split(path.sep).join("/");
    stripComments(fs.readFileSync(file, "utf8")).split("\n").forEach((line, index) => {
      if (!CYRILLIC.test(line)) return;
      if (allowed.some(([where, mark]) => where === rel && line.includes(mark))) return;
      found.push(`${rel}:${index + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(found, []);
});

test("защитный разбор: комментарии убраны, строки, шаблоны и регулярки видны", () => {
  const code = stripComments("const a = \"// нет\"; // да\nconst b = `x ${c ? \"ж\" : `й`} /* и */`; /* к */ const d = /[/]щ/; e = f / g; // ю");
  for (const seen of ["// нет", "ж", "й", "/* и */", "щ"]) assert.ok(code.includes(seen), seen);
  for (const gone of ["да", "к */", "ю"]) assert.ok(!code.includes(gone), gone);
});

test("числа: склонения по-русски, единственное и множественное по-английски", () => {
  const turns = (lang, n) => withLanguage(lang, () => tr("common.turns", { n }));
  assert.deepEqual([1, 2, 5, 11, 21, 22].map((n) => turns("ru", n)), ["1 ход", "2 хода", "5 ходов", "11 ходов", "21 ход", "22 хода"]);
  assert.deepEqual([1, 2, 21].map((n) => turns("en", n)), ["1 turn", "2 turns", "21 turns"]);
});

test("двуязычная строка: вложенные тексты, обрезка и заглавная буква — отдельно на язык", () => {
  withLanguage("both", () => {
    const inner = tr("common.turns", { n: 3 });
    const text = `Strike: ${tr("combat.leftInTheFight", { turnsText: inner })}`;
    assert.equal(resolve(text, "en"), "Strike:  (~3 turns left in the fight)");
    assert.equal(resolve(text, "ru"), "Strike:  (бой ещё ~3 хода)");
    const cut = each((s) => s.slice(0, 3), tr("needs.block"));
    assert.equal(resolve(cut, "en"), "Blo");
    assert.equal(resolve(capitalize(tr("combat.theBossFight")), "en"), "The boss fight");
  });
  assert.equal(getLanguage(), DEFAULT_LANGUAGE);
});

test("одинаковое состояние → одинаковое решение; двуязычный совет равен прогону на каждом языке", () => {
  for (const name of fs.readdirSync(FIXTURES).filter((f) => f.endsWith(".json"))) {
    const raw = fixture(name);
    const ru = withLanguage("ru", () => analyze(raw));
    const en = withLanguage("en", () => analyze(raw));
    const both = withLanguage("both", () => analyze(raw));
    assert.deepEqual(localize(both, "ru"), ru, `${name}: ru`);
    assert.deepEqual(localize(both, "en"), en, `${name}: en`);
    assert.deepEqual(shape(en), shape(ru), `${name}: решение зависит от языка`);
    assert.equal(en.advice.pick, ru.advice.pick, name);
    assert.deepEqual((en.advice.plan?.steps || []).map((s) => s.card), (ru.advice.plan?.steps || []).map((s) => s.card), name);
    // По-русски в английском совете — только подписи самой игры: варианты события и имена на её языке.
    const gameTexts = [];
    strings(raw, (text) => { if (CYRILLIC.test(text)) gameTexts.push(text); });
    strings(en, (text, at) => {
      assert.doesNotMatch(text, MARKS, `${name}${at}`);
      const own = gameTexts.sort((a, b) => b.length - a.length).reduce((acc, t) => acc.split(t).join(""), text);
      assert.doesNotMatch(own, CYRILLIC, `${name}${at}: ${text}`);
      assert.doesNotMatch(text, /\b(combat|reward|select|status|plan|power|common)\.[a-z]\w+[A-Z]\w*/, `${name}${at}: сырой ключ`);
    });
  }
});

test("английские советы: типовые экраны", () => {
  const advice = (name) => {
    const { recommendation, detail } = english(name).advice;
    return [recommendation, detail];
  };
  assert.deepEqual(advice("combat-block.json"), [
    "Damage 6, Block 10: Strike → Defend → Defend",
    "Incoming damage 11, Block 0 → need 11 Block. Plan: Block +10, ~6 damage to Jaw Worm, you lose 1 HP (29 left)."
  ]);
  assert.deepEqual(advice("combat-lethal.json"), ["Lethal: Strike → Strike", "Damage ~10 vs 10 (HP+Block); you lose 0 HP (50 left)."]);
  assert.deepEqual(advice("combat-noenergy.json"), [
    "No Energy — end turn",
    "Incoming damage 10, Block 3 → need 7 Block. End turn: you lose 7 HP (33 left)."
  ]);
  assert.equal(advice("card-reward.json")[0], "Take Shrug It Off");
  assert.equal(advice("map-low-hp.json")[0], "Go: left → Combat");
  assert.match(advice("rest-low-hp.json")[0], /^Rest: \+\d+ HP$/);
  assert.match(advice("shop-curse.json")[0], /^Buy: remove Regret$/);
  assert.deepEqual(advice("menu.json"), ["Waiting for a run", "Mod connected. Start or continue a run — advice will appear on its own."]);
});

test("английский: названия без перевода в скобках, русский — с подписями", () => {
  const payload = withLanguage("both", () => analyze(fixture("card-reward.json")));
  assert.equal(presentAnalysis(payload, "en").localNames, undefined);
  const ru = presentAnalysis(payload, "ru", { lang: "rus" });
  assert.equal(typeof ru.localNames, "object");
  assert.equal(ru.uiLanguage, "ru");
});

test("смена языка: тот же посчитанный совет, без пересчёта и без изменения исходного", () => {
  const payload = withLanguage("both", () => analyze(fixture("combat-block.json")));
  const before = JSON.stringify(payload);
  const en = presentAnalysis(payload, "en");
  const ru = presentAnalysis(payload, "ru", { lang: "eng" });
  assert.match(en.advice.recommendation, /^Damage 6, Block 10/);
  assert.match(ru.advice.recommendation, /^Урон 6, блок 10/);
  assert.deepEqual(shape(en.advice), shape(ru.advice));
  assert.equal(JSON.stringify(payload), before);
});

test("язык в settings.json: по умолчанию en, выбор переживает перезапуск, чужое значение → en", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sts2-language-"));
  try {
    const settingsPath = path.join(dir, "settings.json");
    assert.equal(loadSettings({ settingsPath }).language, "en");
    saveSettings({ ...loadSettings({ settingsPath }), language: "ru" }, { settingsPath });
    assert.equal(loadSettings({ settingsPath }).language, "ru");
    fs.writeFileSync(settingsPath, JSON.stringify({ language: "auto" }));
    assert.equal(loadSettings({ settingsPath }).language, "en");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("заметки из data/ переведены", () => {
  for (const file of ["cards.json", "relic-priors.json"]) {
    strings(JSON.parse(fs.readFileSync(path.join(ROOT, "data", file), "utf8")), (text, at) => {
      if (!/\.notes$/.test(at) || !CYRILLIC.test(text)) return;
      assert.doesNotMatch(withLanguage("en", () => dataText(text)), CYRILLIC, `${file}${at}`);
    });
  }
  const packages = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "synergy.json"), "utf8"));
  strings(packages, (text, at) => {
    if (/\.name$/.test(at) && CYRILLIC.test(text)) assert.doesNotMatch(withLanguage("en", () => dataText(text)), CYRILLIC, text);
  });
});
