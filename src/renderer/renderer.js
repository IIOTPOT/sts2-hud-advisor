// HUD: рисует карточку совета из payload'а "analysis" и служебные сообщения "status".
// Рендерер терпим к данным: любое поле может отсутствовать или добавиться — вывод
// строится из того, что есть, а длинные пояснения режутся на пункты по предложениям.

const $ = (id) => document.getElementById(id);
const cardEl = $("card");
const contentEl = $("content");
const contextEl = $("context");
const unsureEl = $("unsure");
const titleEl = $("recommendation");
const chipsEl = $("chips");
const stepsEl = $("steps");
const reasonsEl = $("detail");
const optionsEl = $("options");
const acceptedEl = $("accepted");
const noticeEl = $("notice");
const langBadgeEl = $("lang-badge");
const moveHintEl = $("move-hint");
const gripEl = $("grip");
const debugBlockEl = $("debug-block");
const debugSourceEl = $("debug-source");
const debugConfidenceEl = $("debug-confidence");
const statusEl = $("status");
const debugEl = $("debug");

const MAX_REASONS = 3;
const MAX_OPTIONS = 5;
const MAX_SHOP_OPTIONS = 4;
const MAX_STEPS = 7;
const LOW_CONFIDENCE = 70;
const NOTICE_MS = 10000;

const { tx, pattern } = window.hudStrings;

function screenLabel(screen) {
  return window.hudStrings.has(`ctx_${screen}`) ? tx(`ctx_${screen}`) : "";
}

// Сообщения статуса, которые не несут пользы в обычном режиме (видны только в деталях).
const QUIET_STATUS = [/^Совет обновляется сам/, /^Advice refreshes itself/, /^Обновлено само/, /^Auto-updated/];

// Компактный режим (по умолчанию) и подробный (Ctrl+Option+C) — ширина карточки в CSS-пикселях.
const WIDTH_COMPACT = 320;
const WIDTH_FULL = 400;
const FLASH_MS = 2500;
const LANG_BADGE_MS = 1600;

let hudConfig = { opacity: 0.6, compact: true, scale: 1 };
let lastReportedSize = "";
let lastPayload = null;
let lastStatus = null;
let noticeTimer = null;
let langBadgeTimer = null;
let lastRenderKey = "";

// ---------- утилиты ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function str(value) {
  return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function num(value) {
  const n = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(n) ? n : null;
}

function arr(value) {
  return Array.isArray(value) ? value : [];
}

// Предложения: точка/!/? + пробел + заглавная буква или цифра. Пути вида ./mod/build.sh не режутся.
function splitSentences(text) {
  return str(text)
    .split(/(?<=[.!?…])\s+(?=[A-ZА-ЯЁ0-9«"(])/u)
    .map((s) => s.trim().replace(/[.]$/, "").trim())
    .filter(Boolean);
}

function capitalize(text) {
  const s = str(text);
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function tierKey(tier) {
  const key = str(tier).toLowerCase().replace(/[^a-z]/g, "");
  return ["s", "a", "b", "c", "d"].includes(key) ? key : "unknown";
}

function screenOf(payload) {
  return str(payload.screenType) || "unknown";
}

// ---------- разбор payload'а ----------

function isStatusPayload(payload) {
  if (payload.kind === "status") return true;
  // Бой в паузе (ход врага, раздача, розыгрыш) — та же компактная плашка, без карточки.
  if (payload.advice?.plan && payload.advice.plan.waiting) return true;
  const screen = screenOf(payload);
  return screen.startsWith("mod-");
}

function planOf(payload) {
  const plan = payload.advice?.plan;
  return plan && typeof plan === "object" ? plan : null;
}

function toneOf(payload) {
  const screen = screenOf(payload);
  const title = str(payload.advice?.recommendation);
  if (isStatusPayload(payload)) {
    if (screen === "error") return "danger";
    if (screen.startsWith("mod-") || payload.source === "status") return "warn";
    return "neutral";
  }
  if (screen === "error") return "danger";
  const plan = planOf(payload);
  if (plan && !plan.waiting) {
    if (plan.survives === false || plan.threatened) return "danger";
    if (plan.lethal) return "success";
  }
  if (pattern("dangerTitle").test(title)) return "danger";
  return "accent";
}

function contextLabel(payload) {
  const screen = str(payload.modScreenType) || screenOf(payload);
  let label = screenLabel(screen) || screenLabel(screenOf(payload));
  if (screenOf(payload) === "event" || payload.detectedEvent) {
    const ev = payload.detectedEvent || {};
    const own = window.hudStrings.getLanguage() === "ru" ? str(ev.localizedName) : "";
    const name = own || str(ev.title) || str(payload.advice?.event);
    if (name) label = `${label || tx("ctx_event")} · ${name}`;
  }
  const floor = num(payload.observed?.floor);
  if (label && floor !== null && floor > 0 && screenOf(payload) === "combat") label += tx("floor", { n: floor });
  return label;
}

function isUnsure(payload) {
  if (payload.source === "mod" || isStatusPayload(payload)) return false;
  const confidence = num(payload.confidence);
  return confidence !== null && confidence < LOW_CONFIDENCE;
}

// Заголовок боя «Хороший ход: Strike → Defend» → «Хороший ход», а сами шаги — списком.
function splitCombatTitle(title, plan) {
  const steps = arr(plan?.steps);
  if (!steps.length || plan.survives === false) return { title, showSteps: false };
  if (plan.benefitHead) return { title, showSteps: true };
  const idx = title.indexOf(": ");
  if (idx > 0) {
    const rest = title.slice(idx + 2);
    const firstCard = str(steps[0]?.card);
    if (rest.includes("→") || (firstCard && rest.startsWith(firstCard))) {
      return { title: title.slice(0, idx), showSteps: true };
    }
  }
  return { title, showSteps: true };
}

function hpOf(payload) {
  return num(payload.observed?.hp);
}

// Входящий урон с учётом плана, если он меняется не блоком (поворот к крабу и т. п.): «21 → 16».
function incomingText(plan, incoming) {
  const after = num(plan.incomingAfter);
  return after !== null && after !== incoming && plan.facing ? `${incoming} → ${after}` : incoming;
}

function combatChips(payload, plan) {
  if (!plan || plan.waiting) return [];
  const chips = [];
  const hp = hpOf(payload);
  const maxHp = num(payload.observed?.maxHp);
  const incoming = num(plan.incoming);
  const blockGained = num(plan.blockGained);
  const hpLoss = num(plan.hpLoss);
  if (incoming !== null) {
    chips.push(incoming > 0
      ? { label: tx("incoming"), value: incomingText(plan, incoming), tone: plan.threatened ? "danger" : "" }
      : { label: tx("attacks"), value: tx("none"), tone: "success" });
  }
  if (blockGained !== null && blockGained > 0) chips.push({ label: tx("block"), value: `+${blockGained}` });
  if (hpLoss !== null && incoming !== null && incoming > 0) {
    if (hpLoss <= 0) chips.push({ label: tx("hpLoss"), value: "0", tone: "success" });
    else {
      const left = hp !== null ? Math.max(0, hp - hpLoss) : null;
      const value = left !== null ? `−${hpLoss} → ${left}` : `−${hpLoss}`;
      const dead = plan.survives === false || (left !== null && left <= 0);
      const heavy = hp !== null && hpLoss >= Math.max(1, hp * 0.4);
      chips.push({ label: "HP", value, tone: dead ? "danger" : heavy ? "warn" : "" });
    }
  } else if (hp !== null) {
    chips.push({ label: "HP", value: maxHp !== null ? `${hp}/${maxHp}` : hp });
  }
  return chips;
}

// Компактный бой: один главный чип — итог по HP; входящий и блок — мелким текстом рядом.
function compactCombatChips(payload, plan) {
  if (!plan || plan.waiting) return [];
  const hp = num(plan.hp) ?? hpOf(payload);
  const incoming = num(plan.incoming);
  const blockGained = num(plan.blockGained);
  const hpLoss = num(plan.hpLoss);
  const chips = [];
  if (incoming !== null && incoming <= 0) chips.push({ label: tx("attacks"), value: tx("none"), tone: "success" });
  else if (hpLoss !== null && hpLoss <= 0) chips.push({ label: "HP", value: tx("noLoss"), tone: "success" });
  else if (hpLoss !== null) {
    const left = num(plan.hpAfter) ?? (hp !== null ? Math.max(0, hp - hpLoss) : null);
    const dead = plan.survives === false || (left !== null && left <= 0);
    const heavy = hp !== null && hpLoss >= Math.max(1, hp * 0.4);
    chips.push({ label: "HP", value: left !== null ? `−${hpLoss} → ${left}` : `−${hpLoss}`, tone: dead ? "danger" : heavy ? "warn" : "" });
  }
  const minor = [];
  if (incoming !== null && incoming > 0) minor.push(tx("minorIncoming", { n: incomingText(plan, incoming) }));
  if (blockGained !== null && blockGained > 0) minor.push(tx("minorBlock", { n: blockGained }));
  // Osty — отдельно от HP игрока: «без потерь» не должно прятать его гибель.
  const osty = plan.osty;
  if (osty && osty.dies) minor.push(tx("ostyDies"));
  else if (osty && osty.taken > 0) minor.push(`Osty −${osty.taken} → ${osty.hpAfter}`);
  if (minor.length) chips.push({ minor: minor.join(" · ") });
  return chips;
}

// План в одну строку: «Taunt → Strike+ → Strike». Цель — если врагов несколько: позиция на экране
// от боевого советника («Strike по левому (12)», «Cleave по всем»; скобки у имени — перевод названия).
function chainText(steps) {
  const targets = new Set(steps.map((s) => str(s?.target)).filter(Boolean));
  return steps
    .slice(0, MAX_STEPS)
    .map((s) => {
      const card = str(s?.card) || str(s?.name) || "?";
      if (str(s?.targetTo)) return tx("stepTo", { card, to: str(s.targetTo) });
      return targets.size > 1 && str(s?.target) ? tx("stepTo", { card, to: str(s.target) }) : card;
    });
}

// ---------- подписи на языке игры ----------
// payload.localNames (main.js, src/advisor/localized-names.js): { "Mangle": "Увечья" }.
// Английское имя остаётся основным, перевод — мелко в скобках. mode "all" — подписывать
// каждое вхождение (строки вариантов), "first" — только первое упоминание имени в карточке.

let localCtx = null;

function buildLocalCtx(payload) {
  const map = payload && typeof payload.localNames === "object" && payload.localNames ? payload.localNames : {};
  const names = Object.keys(map).filter((k) => k && typeof map[k] === "string" && map[k]);
  if (!names.length) return null;
  const escaped = names.sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return {
    map,
    regex: new RegExp(`(?<![A-Za-z])(${escaped.join("|")})(\\+\\d*)?(?![A-Za-z])`, "g"),
    done: new Set()
  };
}

function appendLocalized(parent, text, mode = "first") {
  const value = text === null || text === undefined ? "" : String(text);
  if (!localCtx || !value) {
    parent.append(value);
    return parent;
  }
  let last = 0;
  for (const match of value.matchAll(localCtx.regex)) {
    const name = match[1];
    const end = match.index + match[0].length;
    parent.append(value.slice(last, end));
    last = end;
    if (mode === "all" || !localCtx.done.has(name)) {
      localCtx.done.add(name);
      parent.append(el("span", "loc", `(${localCtx.map[name]})`));
    }
  }
  parent.append(value.slice(last));
  return parent;
}

function localizedEl(tag, className, text, mode) {
  return appendLocalized(el(tag, className), text, mode);
}

// Компактный режим: максимум одна причина и только та, что меняет решение (criticalReason).
function criticalReasons(reasons, payload, plan, urgentLine) {
  if (urgentLine) return [urgentLine];
  const risky = plan && ["caution", "danger", "doomed"].includes(str(plan.status));
  // Не повторять заголовок («…не выжить» уже сказано) — лучше показать «Лучший шанс: …».
  const title = str(payload.advice?.recommendation).toLowerCase();
  reasons = reasons.filter((r) => !(pattern("noSurvival").test(r) && pattern("noSurvival").test(title)));
  const chance = reasons.find((r) => pattern("bestChance").test(r));
  if (chance) return [chance];
  const hit = reasons.find((r) => pattern("criticalReason").test(r));
  if (hit) return [hit];
  if (risky && reasons.length) return [reasons[0]];
  return [];
}

// Костёр: HP, сколько вылечит отдых, сколько этажей до босса.
function restChips(payload) {
  const chips = [];
  const advice = payload.advice || {};
  const hp = num(payload.observed?.hp);
  const maxHp = num(payload.observed?.maxHp);
  if (hp !== null) {
    const low = maxHp !== null && num(advice.hpTarget) !== null && hp / maxHp * 100 < advice.hpTarget;
    chips.push({ label: "HP", value: maxHp !== null ? `${hp}/${maxHp}` : hp, tone: low ? "warn" : "" });
  }
  if (num(advice.heal) !== null) chips.push({ label: tx("rest"), value: `+${advice.heal}` });
  const bossIn = num(advice.ahead?.bossIn);
  if (bossIn !== null) chips.push({ label: tx("toBoss"), value: bossIn });
  return chips;
}

function shopChips(payload) {
  const chips = [];
  const gold = num(payload.observed?.gold);
  const left = num(payload.advice?.goldLeft);
  if (gold !== null) chips.push({ label: tx("gold"), value: gold });
  if (left !== null && arr(payload.advice?.purchases).length) chips.push({ label: tx("goldLeft"), value: left, id: "goldLeft" });
  return chips;
}

// Пункты-причины из detail: без повторов того, что уже видно (числа в чипах, причины в строках).
function buildReasons(payload, ctx) {
  const advice = payload.advice || {};
  const sentences = [];
  const extra = arr(advice.reasons).map(str).filter(Boolean);
  for (const s of [...splitSentences(advice.detail), ...extra]) {
    let line = s;
    if (pattern("eventRecognized").test(line)) continue;
    if (ctx.hasOptions && pattern("lockedLine").test(line)) continue;
    if (pattern("tierLine").test(line)) continue;
    if (ctx.rowReasons.some((r) => r.length > 6 && line.toLowerCase().includes(r.toLowerCase()))) {
      // Строка целиком повторяет варианты (имена + причины) — не дублируем.
      const stripped = [...ctx.rowReasons, ...ctx.rowNames]
        .filter(Boolean)
        .reduce((acc, r) => acc.split(r.toLowerCase()).join(""), line.toLowerCase())
        .replace(/[\s;:,.0-9g]+/g, "");
      if (stripped.length < 20) continue;
    }
    if (ctx.goldChip && pattern("goldLeftLine").test(line)) continue;
    if (ctx.combatChips) {
      const breakdown = line.match(pattern("incomingBreakdown"));
      if (breakdown) {
        sentences.push(tx("damageToEnemies", { text: breakdown[1] }));
        continue;
      }
      if (pattern("incomingLine").test(line) || pattern("noAttackLine").test(line)) continue;
      line = line
        .replace(pattern("planPrefix"), "")
        .replace(pattern("loseHp"), "")
        .replace(/[\s:;,]+$/, "")
        .trim();
      if (!line) continue;
    }
    if (ctx.title && ctx.title.toLowerCase().includes(line.toLowerCase())) continue;
    sentences.push(capitalize(line));
  }
  if (ctx.skipRecommended) {
    for (const r of arr(advice.skipReasons).map(str).filter(Boolean)) {
      if (!sentences.some((s) => s.includes(r))) sentences.push(capitalize(r));
    }
  }
  return [...new Set(sentences)].slice(0, MAX_REASONS);
}

function rankedName(entry) {
  return str(entry?.card?.name) || str(entry?.name) || str(entry?.relic?.name) || "—";
}

// Короткая причина для строки варианта: без имени в начале, без служебных меток вида
// «(deck:lean)», только первое предложение (полный текст — в режиме деталей).
function shortReason(text, name) {
  let reason = str(text);
  if (!reason) return "";
  if (name && reason.startsWith(`${name}:`)) reason = reason.slice(name.length + 1);
  reason = reason.replace(/\s*\([a-z_]+:[a-z_\-]+\)/gi, "").trim();
  return capitalize(splitSentences(reason)[0] || reason);
}

function firstReason(entry, name) {
  return shortReason(arr(entry?.reasons)[0], name);
}

// Бой: одна строка про зелья из payload.potionNotes — сначала «пей сейчас», иначе «уместно в
// этом бою»; общие «держи на элиту» не показываем (в деталях — все пометки).
function potionNoteLine(payload) {
  const notes = arr(payload.potionNotes).filter((n) => n && str(n.name) && str(n.note));
  const urgent = notes.filter((n) => n.useNow === true);
  const fitting = notes.filter((n) => !n.useNow && pattern("potionFits").test(str(n.note)));
  const pick = urgent.length ? urgent : payload.debugDetails ? notes : fitting;
  if (!pick.length) return "";
  const text = pick.slice(0, 2).map((n) => `${n.name} — ${str(n.note)}`).join("; ");
  return `${tx(pick.length > 1 ? "potions" : "potion")}: ${text}`;
}

// Карта: строка на каждый доступный узел — направление, тип, что ждёт на лучшем пути оттуда.
function mapRows(advice) {
  if (arr(advice.routes).length < 2) return []; // один узел — всё уже в заголовке и чипах
  return arr(advice.routes).slice(0, MAX_OPTIONS).map((route) => {
    const label = str(route.label) || tx("node");
    const dirWord = str(route.direction);
    const hp = num(route.hpAtBoss);
    const parts = [];
    if (hp !== null) parts.push(tx("mapBoss", { n: hp }));
    if (num(route.elites) !== null) parts.push(tx("mapElites", { n: route.elites }));
    if (num(route.rests) !== null) parts.push(tx("mapRests", { n: route.rests }));
    return {
      badge: str(route.arrow) || "•",
      tierClass: route.dangerous ? "tier-d" : route.best ? "tier-a" : "tier-unknown",
      name: dirWord ? `${capitalize(dirWord)} · ${label}` : label,
      reason: parts.join(" · "),
      meta: route.dangerous ? tx("risk") : "",
      short: route.dangerous === true,
      tag: route.best ? tx("go") : "",
      best: route.best === true
    };
  });
}

const OPTION_SCREENS = new Set(["card_reward", "relic_choice", "shop", "event", "rest", "rewards", "map", "deck_select"]);
const SKIP_SCREENS = new Set(["card_reward", "relic_choice"]);
const DECK_SELECT_PURPOSES = new Set(["enchant", "upgrade", "remove", "transform"]);

function deckSelectTag(purpose) {
  const key = str(purpose);
  return DECK_SELECT_PURPOSES.has(key) ? tx(`tag_${key}`) : tx("pickThis");
}

function buildOptionRows(payload) {
  const screen = screenOf(payload);
  if (!OPTION_SCREENS.has(screen)) return [];
  const advice = payload.advice || {};
  const ranked = arr(advice.ranked);
  const rows = [];
  if (screen === "map") return mapRows(advice);

  if (screen === "event" && !ranked.length) {
    const options = arr(advice.options);
    if (!options.length) return [];
    const rec = str(advice.recommendation);
    for (const option of options) {
      const label = str(option.label) || str(option.title) || tx("option");
      const locked = option.locked === true;
      const best = !locked && (advice.bestOption === option.index || (rec && rec.includes(label)));
      rows.push({
        badge: locked ? "×" : String(num(option.index) !== null ? option.index + 1 : rows.length + 1),
        tierClass: locked ? "tier-locked" : "tier-unknown",
        name: label,
        reason: shortReason(option.description),
        meta: locked ? tx("locked") : "",
        tag: best ? tx("take") : "",
        best,
        locked
      });
    }
    return rows;
  }

  if (!ranked.length) return [];
  const isShop = screen === "shop";
  const gold = num(payload.observed?.gold);
  const skipRecommended = !isShop && SKIP_SCREENS.has(screen) && advice.pick === null && screen !== "event";
  ranked.slice(0, isShop ? MAX_SHOP_OPTIONS : MAX_OPTIONS).forEach((entry, index) => {
    const name = rankedName(entry);
    const tier = str(entry.tier) || str(entry.card?.tier) || "?";
    const best = isShop
      ? entry.buy === true
      : screen === "rest"
        ? index === 0 && advice.restAction === "SMITH"
        : screen === "rewards"
          ? entry.take === true
          : screen === "event"
        ? (num(advice.bestOption) !== null ? index === 0 : index === 0 && !!str(advice.pick))
        : index === 0 && !skipRecommended;
    const cost = num(entry.cost);
    let meta = "";
    let short = false;
    if (isShop && cost !== null) {
      meta = tx("cost", { n: cost });
      short = gold !== null && cost > gold && entry.buy !== true;
    } else if (num(entry.score) !== null) meta = Number(entry.score).toFixed(1);
    rows.push({
      badge: tier.toUpperCase().slice(0, 2),
      tierClass: `tier-${tierKey(tier)}`,
      name,
      reason: firstReason(entry, name),
      meta,
      short,
      tag: best ? (isShop ? tx("buy") : screen === "rest" ? tx("tag_upgrade") : screen === "deck_select" ? deckSelectTag(advice.purpose) : tx("take")) : "",
      best
    });
  });

  if (SKIP_SCREENS.has(screen) && payload.canSkip !== false) {
    rows.push({
      badge: "—",
      tierClass: "tier-skip",
      name: tx("skip"),
      reason: skipRecommended ? capitalize(str(arr(advice.skipReasons)[0])) : "",
      meta: "",
      tag: skipRecommended ? tx("skipTag") : "",
      best: skipRecommended,
      skip: true
    });
  }
  return rows;
}

// ---------- отрисовка ----------

function renderChips(chips) {
  chipsEl.replaceChildren();
  for (const chip of chips) {
    if (chip.minor) {
      chipsEl.append(el("span", "chip-minor", chip.minor));
      continue;
    }
    const node = el("span", `chip${chip.tone ? ` is-${chip.tone}` : ""}`);
    node.append(el("span", "chip-label", chip.label), el("span", "chip-value", chip.value));
    chipsEl.append(node);
  }
  chipsEl.classList.toggle("hidden", chips.length === 0);
}

function renderChain(parts) {
  stepsEl.replaceChildren();
  stepsEl.classList.add("is-chain");
  if (parts.length) {
    const li = el("li", "chain");
    parts.forEach((part, index) => {
      // Шаг переносится целиком (и внутри — только если сам длиннее строки); стрелка —
      // в конце шага, чтобы новая строка не начиналась с неё.
      const step = localizedEl("span", "chain-step", part, "first");
      if (index < parts.length - 1) step.append(" →");
      li.append(step, index < parts.length - 1 ? " " : "");
    });
    stepsEl.append(li);
  }
  stepsEl.classList.toggle("hidden", !parts.length);
}

function renderSteps(steps) {
  stepsEl.classList.remove("is-chain");
  stepsEl.replaceChildren();
  for (const step of steps.slice(0, MAX_STEPS)) {
    const li = el("li", "step");
    li.append(localizedEl("span", "step-card", str(step.card) || str(step.name) || "?", "first"));
    if (str(step.targetLabel) || str(step.target)) li.append(localizedEl("span", "step-target", `→ ${str(step.targetLabel) || str(step.target)}`, "first"));
    stepsEl.append(li);
  }
  stepsEl.classList.toggle("hidden", steps.length === 0);
}

function renderReasons(reasons) {
  reasonsEl.replaceChildren(...reasons.map((r) => localizedEl("li", "", r, "first")));
}

function renderOptions(rows) {
  optionsEl.replaceChildren();
  for (const row of rows) {
    const node = el("div", "option");
    if (row.best) node.classList.add("is-best");
    if (row.locked) node.classList.add("is-locked");
    if (row.skip) node.classList.add("is-skip");
    const body = el("div", "option-body");
    body.append(localizedEl("span", "option-name", row.name, "all"));
    if (row.reason) body.append(localizedEl("span", "option-reason", row.reason, "first"));
    const meta = el("div", "option-meta");
    if (row.tag) meta.append(el("span", "option-tag", row.tag));
    if (row.meta) meta.append(el("span", row.short ? "is-short" : "", row.meta));
    node.append(el("span", `badge ${row.tierClass}`, row.badge), body, meta);
    optionsEl.append(node);
  }
  optionsEl.classList.toggle("hidden", rows.length === 0);
}

function renderDebug(payload) {
  const show = payload.debugDetails === true;
  debugBlockEl.classList.toggle("hidden", !show);
  const screen = screenOf(payload);
  const source = payload.source === "mod"
    ? `${str(payload.modScreenType) || screen} · mod${payload.auto ? tx("auto") : ""}`
    : `${screen}${payload.auto ? tx("auto") : ""}`;
  debugSourceEl.textContent = source;
  const confidence = num(payload.confidence);
  debugConfidenceEl.textContent = confidence !== null ? tx("confidence", { n: confidence }) : "";
  if (!show) {
    debugEl.textContent = "";
    return;
  }
  const keys = str(payload.keysHint);
  $("keys-hint").textContent = `${tx("keysHint")}${keys && !/^Ctrl\+(Option|Alt)\+A/.test(keys) ? ` · ${keys}` : ""}`;
  let text = "";
  try {
    text = JSON.stringify({
      observed: payload.observed,
      plan: payload.advice?.plan,
      ranked: arr(payload.advice?.ranked).map((r) => ({ name: rankedName(r), tier: r.tier, score: r.score, cost: r.cost })),
      detail: payload.advice?.detail,
      diagram: payload.advice?.diagram,
      detected: arr(payload.detectedCards).map((c) => c?.name),
      modBridge: payload.modBridge,
      gameSave: payload.gameSave ? { character: payload.gameSave.character, hp: payload.gameSave.hp, gold: payload.gameSave.gold, floor: payload.gameSave.floor } : undefined,
      capture: payload.capture,
      imagePath: payload.imagePath
    }, null, 1);
  } catch {
    text = tx("notSerialized");
  }
  debugEl.textContent = text;
}

// Окно HUD точно по карточке: выбираем ширину (режим; плашка состояния — по тексту),
// меряем высоту и сообщаем main, тот подгоняет окно.
function layoutCard() {
  const compact = cardEl.classList.contains("is-compact");
  const maxWidth = compact ? WIDTH_COMPACT : WIDTH_FULL;
  if (cardEl.classList.contains("is-status")) {
    cardEl.style.width = "max-content";
    cardEl.style.maxWidth = `${maxWidth}px`;
    const natural = Math.ceil(cardEl.getBoundingClientRect().width);
    cardEl.style.width = `${Math.max(180, Math.min(maxWidth, natural))}px`;
  } else {
    cardEl.style.maxWidth = "";
    cardEl.style.width = `${maxWidth}px`;
  }
  reportSize();
}

function reportSize() {
  const rect = cardEl.getBoundingClientRect();
  const size = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
  const key = `${size.width}x${size.height}`;
  if (key === lastReportedSize) return;
  lastReportedSize = key;
  window.sts2Hud?.reportSize?.(size);
}

function withHeightTransition(render) {
  render();
  layoutCard();
}

// Метка EN/RU после переключения языка: поверх карточки, места в раскладке не занимает.
function showLanguageBadge() {
  langBadgeEl.textContent = window.hudStrings.getLanguage().toUpperCase();
  langBadgeEl.classList.remove("hidden");
  clearTimeout(langBadgeTimer);
  langBadgeTimer = setTimeout(() => langBadgeEl.classList.add("hidden"), LANG_BADGE_MS);
}

function applyConfig(config) {
  if (!config || typeof config !== "object") return;
  hudConfig = { ...hudConfig, ...config };
  const opacity = num(hudConfig.opacity);
  document.documentElement.style.setProperty("--tint", String(opacity !== null ? Math.min(1, Math.max(0.1, opacity)) : 0.6));
  // Экономный режим: окно без размытия — фон карточки плотнее, чтобы текст читался.
  document.documentElement.classList.toggle("eco", hudConfig.eco === true);
  if (lastPayload) renderAnalysis(lastPayload, { force: true });
  else {
    window.hudStrings.setLanguage(hudConfig.language);
    titleEl.textContent = tx("starting");
    renderReasons([tx("startingDetail")]);
    layoutCard();
  }
  document.documentElement.lang = window.hudStrings.getLanguage();
  moveHintEl.textContent = tx("moveHint");
  if (config.languageChanged) showLanguageBadge();
}

function renderAnalysis(payload, options = {}) {
  if (!payload || typeof payload !== "object") return;
  // Текст совета приходит уже на одном языке — подписи карточки берём на нём же.
  window.hudStrings.setLanguage(payload.uiLanguage);
  lastPayload = payload;
  const advice = payload.advice || {};
  const status = isStatusPayload(payload);
  const plan = planOf(payload);
  const screen = screenOf(payload);
  // Компактно по умолчанию; режим деталей (Ctrl+Option+D) всегда подробный.
  const compact = hudConfig.compact !== false && payload.debugDetails !== true;

  const renderKey = JSON.stringify([advice.recommendation, advice.detail, screen, status, payload.debugDetails, payload.acceptedPick, compact]);
  const changed = renderKey !== lastRenderKey && !options.force;
  lastRenderKey = renderKey;

  withHeightTransition(() => {
    cardEl.classList.toggle("is-status", status);
    cardEl.classList.toggle("is-compact", compact);
    cardEl.classList.remove("tone-accent", "tone-danger", "tone-success", "tone-warn", "tone-neutral");
    cardEl.classList.add(`tone-${toneOf(payload)}`);

    contextEl.textContent = status || compact ? "" : contextLabel(payload);
    unsureEl.textContent = tx("unsure");
    unsureEl.classList.toggle("hidden", !isUnsure(payload));

    let title = str(advice.recommendation) || tx(status ? "waiting" : "noAdvice");
    let steps = [];
    let chips = [];
    let chain = "";
    if (!status && screen === "combat" && plan) {
      const split = splitCombatTitle(title, plan);
      title = split.title;
      if (split.showSteps) steps = arr(plan.steps);
      chips = compact ? compactCombatChips(payload, plan) : combatChips(payload, plan);
      if (compact) {
        chain = chainText(steps);
        steps = [];
      }
    } else if (!status && screen === "shop") {
      chips = shopChips(payload);
    } else if (!status && screen === "rest") {
      chips = restChips(payload);
    } else if (!status && arr(advice.chips).length) {
      // Готовые чипы из совета (карта: HP у босса, элиты, костры).
      chips = arr(advice.chips).filter((c) => c && str(c.label) && str(c.value));
    }
    localCtx = buildLocalCtx(payload);
    titleEl.replaceChildren();
    appendLocalized(titleEl, title, "first");
    renderChips(chips);
    if (chain) renderChain(chain);
    else renderSteps(steps);

    const rows = status ? [] : buildOptionRows(payload);
    const rowReasons = rows.map((r) => r.reason).filter(Boolean);
    const rawReasons = arr(advice.ranked).flatMap((r) => arr(r.reasons).map(str));
    const skipRecommended = SKIP_SCREENS.has(screen) && advice.pick === null && arr(advice.ranked).length > 0;
    const reasons = status
      ? splitSentences(advice.detail).slice(0, 4).map((s) => `${s}.`).map((s) => s.replace(/([!?…])\.$/, "$1"))
      : buildReasons(payload, {
        rowReasons: [...rowReasons, ...rawReasons],
        rowNames: rows.map((r) => r.name),
        hasOptions: rows.length > 0,
        title,
        goldChip: chips.some((c) => c.id === "goldLeft"),
        combatChips: chips.length > 0 && screen === "combat",
        skipRecommended: skipRecommended && !rows.length
      });
    const potionLine = !status && screen === "combat" && plan && !plan.waiting ? potionNoteLine(payload) : "";
    let shown = reasons;
    if (compact && status) {
      // Плашка состояния — одна строка; пояснение только у проблемы (мод не найден и т. п.).
      const tone = toneOf(payload);
      shown = tone === "warn" || tone === "danger" ? reasons : [];
    } else if (compact && screen === "combat") {
      const urgent = arr(payload.potionNotes).some((n) => n && n.useNow === true) ? potionLine : "";
      shown = criticalReasons(reasons, payload, plan, urgent);
    } else if (compact) {
      // Награда/магазин/событие: причина видна в строке выбранного варианта.
      shown = rows.length ? [] : reasons.slice(0, 1);
    } else if (potionLine) shown.splice(MAX_REASONS - 1, shown.length, potionLine);
    if (status && shown.length > 1) {
      // В плашке состояния пояснение — одним абзацем, без маркеров.
      renderReasons([shown.join(" ")]);
    } else renderReasons(shown);
    // Компактно: причина только у выбранного, без меток «бери/купи» — выбранное и так
    // выделено рамкой и названо в заголовке, а место нужно названию с переводом.
    renderOptions(compact ? rows.map((r) => ({ ...r, reason: r.best ? r.reason : "", tag: "" })) : rows);
    // Хрустальный шар, подробный вид: мини-схема сетки (# закрыто, . пусто, o предмет, * ход).
    if (!compact && !status && screen === "crystal_sphere" && arr(advice.diagram).length) {
      optionsEl.append(el("pre", "sphere-grid", arr(advice.diagram).map(str).join("\n")));
      optionsEl.classList.remove("hidden");
    }

    if (payload.acceptedPick) {
      acceptedEl.textContent = tx("accepted", { pick: payload.acceptedPick });
      acceptedEl.classList.remove("hidden");
    } else acceptedEl.classList.add("hidden");

    renderDebug(payload);
    renderNotice();

    if (changed) {
      contentEl.classList.remove("enter");
      void contentEl.offsetWidth;
      contentEl.classList.add("enter");
    }
  });
}

function renderNotice() {
  const s = lastStatus;
  const debug = lastPayload?.debugDetails === true;
  const age = s ? Date.now() - s.receivedAt : Infinity;
  // flash — короткое подтверждение горячей клавиши вида HUD («HUD: масштаб 110%»).
  const flash = s && s.flash && age < FLASH_MS;
  const visible = flash || (s && !debug && (s.level === "error" || s.level === "warn") &&
    !QUIET_STATUS.some((re) => re.test(s.message)) && age < NOTICE_MS);
  noticeEl.classList.toggle("hidden", !visible);
  if (visible) {
    noticeEl.textContent = s.message;
    noticeEl.classList.toggle("is-error", s.level === "error");
    noticeEl.classList.toggle("is-flash", Boolean(flash));
  }
}

function renderStatus(payload) {
  if (!payload || typeof payload !== "object") return;
  const message = str(payload.message);
  const level = str(payload.level) || "info";
  lastStatus = { message, level, flash: payload.flash === true, receivedAt: Date.now() };
  const time = payload.at ? new Date(payload.at) : new Date();
  const stamp = Number.isNaN(time.getTime()) || /\d:\d\d/.test(message) ? "" : ` · ${time.toLocaleTimeString("ru-RU")}`;
  statusEl.textContent = `${message}${stamp}`;
  statusEl.dataset.level = level;
  withHeightTransition(renderNotice);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => withHeightTransition(renderNotice), (lastStatus.flash ? FLASH_MS : NOTICE_MS) + 50);
}

// ---------- перемещение мышью ----------
// Здесь только события; окно двигает и решает, ловить ли мышь, main (src/advisor/hud-mover.js).

let moveMode = false;
let overGrip = false;
let dragging = false;

function setOverGrip(on) {
  if (on === overGrip) return;
  overGrip = on;
  cardEl.classList.toggle("can-grab", on);
  window.sts2Hud?.reportHover?.(on);
}

function endDrag() {
  if (!dragging) return;
  dragging = false;
  window.sts2Hud?.drag?.("end");
}

function applyMoveMode(payload) {
  if (payload?.hover === false) setOverGrip(false);
  if (typeof payload?.mode !== "boolean") return;
  moveMode = payload.mode;
  if (!moveMode) dragging = false;
  cardEl.classList.toggle("is-moving", moveMode);
  withHeightTransition(() => moveHintEl.classList.toggle("hidden", !moveMode));
}

document.addEventListener("pointermove", (event) => {
  if (dragging) {
    // Кнопку отпустили там, где окно этого не увидело.
    if (event.buttons & 1) window.sts2Hud?.drag?.("move");
    else endDrag();
    return;
  }
  const grip = gripEl.getBoundingClientRect();
  setOverGrip(event.clientX >= grip.left && event.clientX < grip.right && event.clientY >= grip.top && event.clientY < grip.bottom);
});
document.documentElement.addEventListener("pointerleave", () => {
  if (!dragging) setOverGrip(false);
});
document.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !(moveMode || overGrip)) return;
  dragging = true;
  document.documentElement.setPointerCapture(event.pointerId);
  window.sts2Hud?.drag?.("start", { x: event.clientX, y: event.clientY });
});
document.addEventListener("pointerup", endDrag);
document.addEventListener("pointercancel", endDrag);
document.addEventListener("dblclick", () => {
  if (moveMode || overGrip) window.sts2Hud?.drag?.("reset");
});

if (window.sts2Hud) {
  window.sts2Hud.onAnalysis((payload) => renderAnalysis(payload));
  window.sts2Hud.onStatus(renderStatus);
  window.sts2Hud.onConfig?.(applyConfig);
  window.sts2Hud.onMove?.(applyMoveMode);
}
// Шрифты и поздняя раскладка могут поменять высоту — сообщаем размер ещё раз.
if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(cardEl);
applyConfig({});
