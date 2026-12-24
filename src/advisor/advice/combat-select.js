"use strict";

// Выбор карт внутри боя (мод ≥ 0.3.14, screenType "combat_card_select"): взять из колоды добора/сброса
// (Tutor, Dredge, Foregone Conclusion, Stratagem…), выбрать одну из предложенных (Discovery, зелья карт),
// положить наверх колоды (Headbutt, Cosmic Indifference), сжечь/превратить карту колоды (Cleanse, Seance,
// Charge), выбрать карты в руке (сбросить, сжечь, улучшить).
//
// Каждый вариант (и набор при выборе N) подставляется в состояние боя, и ход считает та же боевая модель
// (mod-combat.js): летал → выживание → лучший ход по обычной оценке (в ней и польза талантов, энергии и
// блока на следующий ход). «Наверх колоды» — польза карты в следующем ходу (полная энергия, рука из неё).
// Сжечь/превратить/сбросить — обратная логика: что меньше всего нужно (проклятия и статусы — первыми).
// Источник экрана — ключ подсказки (CardModel/PowerModel.SelectionScreenPrompt: "<ID>.selectionScreenPrompt")
// и карта в стопке розыгрыша. Числа — по коду игры (sts2.dll, только чтение).

const { advanceEnemy } = require("../enemy-script");
const { adviseModCombat } = require("./mod-combat");
const { capitalize, each, tr } = require("../i18n");

const HAND_LIMIT = 10;
const TURN_DRAW = 5;
const SAMPLES = 6;
const SHORTLIST = 5;
// Взять несколько карт: наборы — из стольких лучших одиночных, дальше замены по одной карте среди всех вариантов.
const TAKE_START = 4;
const QUICK_SAMPLES = 3;
const SWAP_ROUNDS = 3;
const MAX_HEADLINE = 70;
const MAX_DETAIL = 230;

// Источник → куда попадёт выбранное. free — карта даром в этом ходу (SetToFreeThisTurn);
// beforeDraw — экран до обычного добора хода (ForegoneConclusionPower.BeforeHandDraw).
const SOURCES = {
  TUTOR: { dest: "hand" },
  WISH: { dest: "hand" },
  SECRET_TECHNIQUE: { dest: "hand" },
  SECRET_WEAPON: { dest: "hand" },
  SEEKER_STRIKE: { dest: "hand" },
  DROPLET_OF_PRECOGNITION: { dest: "hand" },
  STRATAGEM_POWER: { dest: "hand" },
  FOREGONE_CONCLUSION_POWER: { dest: "hand", beforeDraw: true },
  DREDGE: { dest: "hand" },
  GRAVEBLAST: { dest: "hand" },
  HOLOGRAM: { dest: "hand" },
  NEOWS_FURY: { dest: "hand" },
  LIQUID_MEMORIES: { dest: "hand", free: true },
  HEADBUTT: { dest: "top" },
  COSMIC_INDIFFERENCE: { dest: "top" },
  CLEANSE: { dest: "exhaust" },
  CHOICES_PARADOX: { dest: "hand" },
  // Рука (CardSelectCmd.FromHand*): свои подсказки карт и общие (card_selection).
  ASHWATER: { dest: "exhaust" },
  PURITY: { dest: "exhaust" },
  GAMBLERS_BREW: { dest: "discard" },
  GAMBLING_CHIP: { dest: "discard" },
  THINKING_AHEAD: { dest: "top" },
  GLIMMER: { dest: "top" },
  PHOTON_CUT: { dest: "top" },
  GUARDS: { dest: "upgrade" },
  DUAL_WIELD: { dest: "copy" },
  HEIRLOOM_HAMMER: { dest: "copy" },
  TOUCH_OF_INSANITY: { dest: "free" },
  // Шесть выборов из руки со своими эффектами (код карт игры):
  DECISIONS_DECISIONS: { dest: "repeat", times: 3 },   // Навык разыгрывается 3 раза даром (AutoPlay ×Repeat)
  HAND_TRICK: { dest: "sly" },                         // Навыку — Sly на этот ход (сброс = розыгрыш даром)
  NIGHTMARE: { dest: "nightmare", copies: 3 },         // 3 копии в руку в начале следующего хода
  SCULPTING_STRIKE: { dest: "ethereal" },              // карте — Ethereal (не сыграна — сгорит в конце хода)
  SNAP: { dest: "retain" },                            // карте — Retain навсегда
  TRANSFIGURE: { dest: "transfigure" },                // +1 к цене на бой, разыгрывается на раз больше
  TO_DISCARD: { dest: "discard" },
  TO_EXHAUST: { dest: "exhaust" },
  TO_TRANSFORM: { dest: "transform" },
  TO_UPGRADE: { dest: "upgrade" }
};
// Выбор из предложенных (CardSelectCmd.FromChooseACardScreen): в руку; даром — кроме Quasar и Toolbox.
const CHOOSE_NOT_FREE = new Set(["QUASAR", "TOOLBOX"]);
// Knowledge Demon (враг): «выбери проклятие знания» тем же экраном — карты не в руку, а наказание (OnChosen).
const CURSES_OF_KNOWLEDGE = new Set(["WASTE_AWAY", "DISINTEGRATION", "SLOTH", "MIND_ROT"]);

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function num(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function shorten(text, max) {
  return each((s) => {
    const clean = String(s || "").replace(/\s+/g, " ").trim();
    return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
  }, text);
}

function idKey(id) {
  return String(id || "").toUpperCase().replace(/^[A-Z]+\./, "");
}

function promptKey(select) {
  return String(select.purpose || "").toUpperCase().replace(/\.SELECTIONSCREENPROMPT$/, "");
}

// Куда попадут выбранные карты и даром ли они. null — источник не моделируем (совета нет).
function sourceRule(select) {
  if (select.kind === "choose") {
    if (asArray(select.cards).some((c) => CURSES_OF_KNOWLEDGE.has(idKey(c.id)))) return null;
    const resolving = asArray(select.resolving).map(idKey);
    const free = !resolving.some((id) => CHOOSE_NOT_FREE.has(id));
    return { dest: "hand", free, source: resolving[0] || null };
  }
  const key = promptKey(select);
  const rule = SOURCES[key];
  if (!rule) return null;
  // TO_TRANSFORM из колоды добора — Seance (Soul) и Charge (Minion Dive Bomb): хуже — первыми.
  return { ...rule, source: key };
}

function isJunk(card) {
  return card.type === "Curse" || card.type === "Status" || asArray(card.keywords).includes("Unplayable");
}

// Английское имя карты; перевод в скобках добавляет HUD (localized-names.js → renderer).
function label(card) {
  return card.displayName || card.name || card.id;
}

function sameCard(a, b) {
  return a.id === b.id && Boolean(a.upgraded) === Boolean(b.upgraded) && a.cost === b.cost;
}

// Карта из выбора → карта руки: играбельна, если не Unplayable (энергию проверит модель); даром — цена 0.
function asHandCard(card, free) {
  return {
    ...card,
    cost: free && !card.costsX ? 0 : card.cost,
    canPlay: !asArray(card.keywords).includes("Unplayable") && card.type !== "Curse" && card.type !== "Status"
  };
}

// Состав набора без порядка — ключ состояния. Карта из окна выбора и та же карта в стопке приходят от мода с
// разными пустыми полями и с уроном по целям (vs) или без него: если vs ничего не добавляет, это одна карта.
const cardKeys = new WeakMap();
function cardKey(card) {
  if (!cardKeys.has(card)) cardKeys.set(card, buildCardKey(card));
  return cardKeys.get(card);
}

function buildCardKey(card) {
  return JSON.stringify(card, (name, v) => {
    if (v === null || name === "canPlay" || name === "index") return undefined;
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    const sameVs = Array.isArray(v.vs) && v.vs.every((x) => x === v.value);
    return Object.fromEntries(Object.keys(v).sort().filter((k) => !(k === "vs" && sameVs)).map((k) => [k, v[k]]));
  });
}

function cardsKey(cards) {
  return cards.map(cardKey).sort().join(";");
}

function removeOnce(list, cards) {
  const out = list.slice();
  for (const c of cards) {
    const i = out.findIndex((x) => sameCard(x, c));
    if (i >= 0) out.splice(i, 1);
  }
  return out;
}

// Детерминированный ГПСЧ (выборка добора для «до раздачи»): один и тот же снимок — один совет.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

// Одни и те же «случайные» позиции для всех вариантов (общие случайные числа): сравнение вариантов не
// тонет в разбросе раздачи.
function sampleDraws(pile, count, samples) {
  if (!pile.length || count <= 0) return [[]];
  if (pile.length <= count) return [pile.slice()];
  const out = [];
  const rand = rng(count * 104729 + 17);
  for (let k = 0; k < samples; k += 1) {
    const copy = pile.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    out.push(copy.slice(0, count));
  }
  return out;
}

// Ход боевой модели на гипотетическом состоянии. Возвращает план с оценкой.
function runTurn(combat, state, hand, overrides = {}) {
  const hypo = {
    ...combat,
    ...overrides,
    hand: hand.slice(0, HAND_LIMIT),
    turnState: "player",
    actions: null
  };
  const advice = adviseModCombat(hypo, state);
  const plan = advice.plan || {};
  return { advice, plan, score: planValue(plan) };
}

function planValue(plan) {
  if (!plan || plan.status === "waiting" || plan.status === "no_data") return -Infinity;
  // «Сначала добор»: score плана — оценка до добора (сыграно только открытие). Сравниваем по ожидаемой — с ходом,
  // доигранным новой рукой.
  const expected = plan.draw?.expScore;
  const base = Number.isFinite(expected) ? expected : Number.isFinite(plan.score) ? plan.score : -num(plan.hpLoss);
  return plan.lethal || plan.status === "lethal" ? base + 1e4 : base;
}

// Потеря HP хода: с добором — средняя по доборам, а не «если после добора ничего не сыграть».
function planLoss(plan) {
  return plan.status !== "lethal" && Number.isFinite(plan.draw?.expLoss) ? plan.draw.expLoss : num(plan.hpLoss);
}

function average(runs) {
  const score = runs.reduce((s, r) => s + r.score, 0) / runs.length;
  const lethalShare = runs.filter((r) => r.plan.status === "lethal").length / runs.length;
  const hpLoss = runs.reduce((s, r) => s + planLoss(r.plan), 0) / runs.length;
  return { score, lethalShare, hpLoss, first: runs[0] };
}

function combos(items, k) {
  if (k === 0) return [[]];
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === k) { out.push(acc.slice()); return; }
    for (let i = start; i < items.length; i += 1) { acc.push(items[i]); rec(i + 1, acc); acc.pop(); }
  };
  rec(0, []);
  return out;
}

// Уникальные варианты (две одинаковые карты — один вариант, но взять можно обе).
function uniqueOptions(cards) {
  const out = [];
  for (const card of cards) {
    const same = out.find((o) => sameCard(o.card, card));
    if (same) same.count += 1;
    else out.push({ card, count: 1 });
  }
  return out;
}

function setsOf(shortlist, k) {
  // Набор из k карт с учётом копий: одна и та же карта может войти столько раз, сколько её есть.
  const pool = shortlist.flatMap((o) => Array.from({ length: Math.min(o.count, k) }, () => o.card));
  const seen = new Set();
  const out = [];
  for (const set of combos(pool, k)) {
    const key = set.map((c) => `${c.id}+${c.upgraded ? 1 : 0}/${c.cost}`).sort().join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(set);
  }
  return out;
}

function countRange(select, offered) {
  const max = Math.max(0, Math.min(num(select.maxSelect, 1), offered));
  const min = Math.max(0, Math.min(num(select.minSelect, max), max));
  return { min, max };
}

// ---- Взять в руку ---------------------------------------------------------------------------------

function adviseTake(combat, select, state, rule) {
  const offered = asArray(select.cards);
  const { min, max } = countRange(select, offered.length);
  const hand = asArray(combat.hand);
  const space = Math.max(0, HAND_LIMIT - hand.length);
  const energy = rule.beforeDraw ? Math.max(num(combat.energy), num(combat.maxEnergy, 3)) : num(combat.energy);
  const overrides = rule.beforeDraw ? { energy, player: { ...combat.player, block: 0 } } : {};
  // Колода добора без выбранного; до раздачи — ещё TURN_DRAW карт из неё (выборка).
  const pileOf = (taken) => (select.pile === "Draw" || rule.beforeDraw
    ? removeOnce(asArray(combat.drawPileCards), taken) : asArray(combat.drawPileCards));
  const turns = new Map();
  // Раздачи варианта (до раздачи — выборка; иначе состояние одно) и ход для раздачи номер k.
  const drawsFor = (taken) => {
    if (!rule.beforeDraw) return [null];
    const room = Math.max(0, HAND_LIMIT - hand.length - taken.length);
    return sampleDraws(pileOf(taken), Math.min(TURN_DRAW, room), SAMPLES);
  };
  const turnOf = (taken, drawn, quick) => {
    const turnState = quick ? { ...state, quickLook: true } : state;
    const takenHand = taken.map((c) => asHandCard(c, rule.free));
    if (!rule.beforeDraw) {
      const pile = pileOf(taken);
      return runTurn(combat, turnState, [...hand, ...takenHand.slice(0, space)], { ...overrides, drawPileCards: pile, drawPile: pile.length });
    }
    const left = removeOnce(pileOf(taken), drawn);
    // «Взяли A, вытянули B» и «взяли B, вытянули A» — одно и то же состояние: считаем один раз.
    const key = `${quick ? "quick|" : ""}${cardsKey([...taken, ...drawn])}|${cardsKey(left)}`;
    if (!turns.has(key)) {
      turns.set(key, runTurn(combat, turnState, [...hand, ...takenHand, ...drawn.map((c) => ({ ...c, canPlay: !isJunk(c) }))],
        { ...overrides, drawPileCards: left, drawPile: left.length }));
    }
    return turns.get(key);
  };
  const evalSet = (taken, quick = false) => average(drawsFor(taken).slice(0, quick ? QUICK_SAMPLES : SAMPLES).map((drawn) => turnOf(taken, drawn, quick)));

  // Рука полна (лимит 10): взятая карта уйдёт в сброс (CardPileCmd.Add при полной руке).
  if (!rule.beforeDraw && space === 0) {
    const none = evalSet([]);
    if (min === 0) return result(select, rule, [], tr("select.skipHandIsFull"), tr("select.cardsInHandThePicked", { handCount: hand.length }), none, none, []);
  }
  const options = uniqueOptions(offered);
  let k = Math.min(max, space || max);
  if (k < min) k = min;
  // Берём одну — точный расчёт; несколько — одиночные нужны только для отбора, хватает прикидки.
  const singles = options.map((o) => ({ ...o, value: isJunk(o.card) ? null : evalSet([o.card], k > 1) }));
  const ranked = singles.filter((o) => o.value).sort((a, b) => b.value.score - a.value.score);
  const junkOnly = singles.filter((o) => !o.value);
  const base = evalSet([]);
  let best = null;
  if (k <= 0) best = { set: [], value: base };
  else if (k === 1) {
    const top = ranked[0] || null;
    best = top ? { set: [top.card], value: top.value } : null;
  } else {
    const shortlist = ranked.slice(0, TAKE_START);
    // Не хватает полезных — добираем мусором (выбор обязателен).
    for (const j of junkOnly) if (shortlist.reduce((s, o) => s + o.count, 0) < k) shortlist.push(j);
    const tried = new Set();
    const attempt = (set) => {
      const key = cardsKey(set);
      if (tried.has(key)) return;
      tried.add(key);
      const value = evalSet(set);
      if (!best || value.score > best.value.score) best = { set, value };
    };
    setsOf(shortlist, k).forEach(attempt);
    // Карта, слабая в одиночку, бывает лучшей в паре: меняем по одной карте лучшего набора на каждую из остальных.
    for (let round = 0; best && round < SWAP_ROUNDS; round += 1) {
      const from = best.set;
      from.forEach((_, i) => ranked.forEach((o) => {
        const rest = from.filter((__, j) => j !== i);
        if (rest.filter((c) => sameCard(c, o.card)).length < o.count) attempt([...rest, o.card]);
      }));
      if (best.set === from) break;
    }
  }
  if (!best && junkOnly.length && min > 0) best = { set: [junkOnly[0].card], value: base };
  if (!best) return null;
  // Можно не брать (min 0) и выгоды нет — так и сказать.
  if (min === 0 && best.set.length && best.value.score <= base.score + 0.05) {
    return result(select, rule, [], tr("select.takeNothing"), tr("select.noCardImprovesThisTurn"), base, base, ranked);
  }
  return result(select, rule, best.set, null, null, best.value, base, ranked, { space, k });
}

// Что карта даёт — по её числам (vars мода): коротко, для причины.
function cardValue(card, name) {
  const x = card.vars && card.vars[name];
  const n = x && typeof x === "object" ? (Number.isFinite(x.value) ? x.value : x.base) : x;
  return Number.isFinite(n) ? n : null;
}

function cardGist(card) {
  const v = (name) => cardValue(card, name);
  const parts = [];
  const dmg = v("Damage");
  if (dmg) parts.push(tr("select.damage", { dmg }));
  const block = v("Block");
  if (block) parts.push(tr("select.block", { block }));
  const str = v("StrengthPower");
  if (str) parts.push(tr("select.strength", { str }));
  const energy = v("Energy");
  if (energy) parts.push(tr("select.energy", { energy }));
  const draw = v("Cards");
  if (draw) parts.push(tr("select.draw", { draw }));
  const shivs = v("Shivs");
  if (shivs) parts.push(`+${shivs} Shiv`);
  const acc = v("AccuracyPower");
  if (acc) parts.push(tr("select.shivDamage", { acc }));
  if (!parts.length && card.type === "Power") parts.push(tr("select.powerForTheFight"));
  return parts.slice(0, 2).join(", ");
}

function reasonText(best, base, set, rule) {
  const plan = best.first.plan;
  const steps = asArray(plan.steps).map((s) => s.card);
  const gist = set.map((c) => [c.displayName || c.name, cardGist(c)]).filter(([, g]) => g)
    .map(([n, g]) => `${n}: ${g}`).join("; ");
  const withGist = (text) => (gist ? `${text} (${gist})` : text);
  if (best.lethalShare >= 0.99 && base.lethalShare < 0.99) {
    return rule.beforeDraw ? withGist(tr("select.lethalOnAnyDraw")) : tr("select.lethal", { steps: steps.slice(0, 4).join(" → ") });
  }
  if (rule.beforeDraw && best.lethalShare > base.lethalShare + 0.3) {
    return withGist(tr("select.lethalInOfDraws", { lethalShare: Math.round(best.lethalShare * 100) }));
  }
  const saved = Math.round(base.hpLoss - best.hpLoss);
  if (saved >= 3) {
    const blockCard = set.find((c) => cardValue(c, "Block"));
    const incoming = num(plan.incoming);
    if (blockCard && incoming > 0) return withGist(tr("select.blockForDamageHpInstead", { incoming, hpLoss: Math.round(best.hpLoss), hpLoss2: Math.round(base.hpLoss) }));
    return withGist(tr("select.savesHpInsteadOf", { saved, hpLoss: Math.round(best.hpLoss), hpLoss2: Math.round(base.hpLoss) }));
  }
  return withGist(tr("select.strongerTurnByTheNumbers"));
}

function result(select, rule, set, recommendation, detail, best, base, ranked, extra = {}) {
  const names = set.map(label);
  const verb = { hand: tr("select.take"), top: tr("select.topOfDeck"), exhaust: tr("select.exhaust"), transform: tr("select.transform"), discard: tr("select.discard"), upgrade: tr("select.upgrade") }[rule.dest] || tr("select.pick");
  const reason = set.length ? reasonText(best, base, set, rule) : "";
  const steps = asArray(best.first.plan.steps).map((s) => s.card);
  const rec = recommendation || shorten(`${verb}: ${names.join(" + ")}`, MAX_HEADLINE);
  const tail = rule.beforeDraw ? tr("select.theRestDependsOnThe") : steps.length ? tr("select.plan", { steps: steps.slice(0, 5).join(" → ") }) : "";
  const spaceNote = extra.space === undefined || rule.beforeDraw || extra.space >= Math.max(1, set.length) ? ""
    : extra.space === 0 ? tr("select.handIsFullTheCard") : tr("select.handHasRoomFor", { space: extra.space });
  const full = detail || `${reason ? `${capitalize(reason)}.` : ""}${spaceNote}${tail}`;
  return {
    recommendation: rec,
    detail: shorten(full, MAX_DETAIL),
    pick: names[0] || null,
    picks: set.map((c) => c.displayName || c.name),
    reason,
    combatSelect: {
      dest: rule.dest,
      source: rule.source || null,
      picks: set.map((c) => ({ id: c.id, name: c.displayName || c.name })),
      lethal: best.lethalShare >= 0.99,
      lethalShare: Math.round(best.lethalShare * 100) / 100,
      hpLoss: Math.round(best.hpLoss),
      baseHpLoss: Math.round(base.hpLoss),
      ranked: ranked.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value.score * 10) / 10 }))
    },
    plan: best.first.plan
  };
}

// ---- Наверх колоды: польза в следующем ходу -------------------------------------------------------

// Следующий ход: враги — на свой следующий ход по автомату (enemy-script.js), а не на текущее намерение.
function nextTurnEnemies(combat, state) {
  return asArray(combat.enemies).map((e) => advanceEnemy(e, combat, { ascension: state?.ascension })).filter((e) => num(e.hp) > 0);
}

function nextTurnValue(combat, state, card, copies = 1) {
  if (isJunk(card)) return -100;
  const enemies = nextTurnEnemies(combat, state);
  const r = runTurn(combat, state, Array.from({ length: copies }, () => asHandCard(card, false)), {
    energy: num(combat.maxEnergy, 3),
    player: { ...combat.player, block: 0 },
    playedThisTurn: null,
    potions: [],
    enemies: enemies.length ? enemies : combat.enemies
  });
  return r.score;
}

function adviseTop(combat, select, state, rule) {
  const options = uniqueOptions(asArray(select.cards)).map((o) => ({ ...o, value: nextTurnValue(combat, state, o.card) }));
  if (!options.length) return null;
  options.sort((a, b) => b.value - a.value);
  const top = options[0];
  const names = [label(top.card)];
  return {
    recommendation: shorten(tr("select.topOfDeck2", { names: names[0] }), MAX_HEADLINE),
    detail: shorten(tr("select.youDrawItNextTurn", { extra: options[1] ? tr("select.then", { label: label(options[1].card) }) : "" }), MAX_DETAIL),
    pick: names[0],
    picks: [top.card.displayName || top.card.name],
    reason: tr("select.bestForNextTurn"),
    combatSelect: { dest: "top", source: rule.source || null, picks: [{ id: top.card.id, name: top.card.displayName || top.card.name }], ranked: options.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value * 10) / 10 })) },
    plan: null
  };
}

// ---- Сжечь / превратить / сбросить: что меньше всего нужно ----------------------------------------

function adviseDrop(combat, select, state, rule) {
  const offered = asArray(select.cards);
  const { min, max } = countRange(select, offered.length);
  const k = Math.max(min, Math.min(max, 1 * max));
  if (!offered.length || k <= 0) return null;
  const inHand = select.kind === "hand";
  const hand = asArray(combat.hand);
  let ranked;
  if (inHand) {
    // Карты руки: сколько стоит ход без них. Sly при сбросе разыгрывается даром (Silent).
    const value = (set) => {
      const restHand = removeOnce(hand, set);
      const extra = rule.dest === "discard" ? set.filter((c) => asArray(c.keywords).includes("Sly")).map((c) => asHandCard(c, true)) : [];
      return runTurn(combat, state, [...restHand, ...extra]).score;
    };
    const options = uniqueOptions(offered);
    const singles = options.map((o) => ({ ...o, value: value([o.card]) })).sort((a, b) => b.value - a.value);
    let best = null;
    if (k === 1) best = { set: [singles[0].card], value: singles[0].value };
    else {
      for (const set of setsOf(singles.slice(0, SHORTLIST + 1), k)) {
        const v = value(set);
        if (!best || v > best.value) best = { set, value: v };
      }
    }
    if (!best) return null;
    ranked = singles;
    return dropResult(select, rule, best.set, ranked, true);
  }
  // Колода: следующий ход без этих карт — хуже всего нужные (проклятия/статусы первыми).
  const options = uniqueOptions(offered).map((o) => ({ ...o, value: nextTurnValue(combat, state, o.card) }));
  options.sort((a, b) => a.value - b.value);
  const pool = options.flatMap((o) => Array.from({ length: o.count }, () => o));
  const set = pool.slice(0, k).map((o) => o.card);
  return dropResult(select, rule, set, options, false);
}

function dropResult(select, rule, set, ranked, inHand) {
  const names = set.map(label);
  const verb = { exhaust: tr("select.exhaust"), transform: tr("select.transform"), discard: tr("select.discard") }[rule.dest] || tr("select.pick");
  const junk = set.filter(isJunk);
  const sly = rule.dest === "discard" ? set.filter((c) => asArray(c.keywords).includes("Sly")) : [];
  const why = sly.length ? tr("select.playsForFreeWhenDiscarded", { sly: sly.map(label).join(", ") })
    : junk.length === set.length ? tr("select.cursesAndStatusesAreDead")
      : inHand ? tr("select.theTurnLosesLeastWithout") : tr("select.leastNeededInTheComing");
  return {
    recommendation: shorten(`${verb}: ${names.join(" + ")}`, MAX_HEADLINE),
    detail: shorten(`${capitalize(why)}.`, MAX_DETAIL),
    pick: names[0] || null,
    picks: set.map((c) => c.displayName || c.name),
    reason: why,
    combatSelect: { dest: rule.dest, source: rule.source || null, picks: set.map((c) => ({ id: c.id, name: c.displayName || c.name })), ranked: ranked.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value * 10) / 10 })) },
    plan: null
  };
}

// ---- Улучшить карту руки (Armaments и др.): ход с улучшенной картой -------------------------------

function upgradedCard(card) {
  const up = card.upgrade;
  if (!up) return null;
  const vars = {};
  for (const [name, v] of Object.entries(card.vars || {})) {
    const nb = up.vars && Number.isFinite(up.vars[name]) ? up.vars[name] : null;
    if (nb === null || !v || typeof v !== "object") { vars[name] = v; continue; }
    const d = nb - num(v.base, nb);
    vars[name] = { ...v, base: nb, value: Number.isFinite(v.value) ? v.value + d : nb, ...(Array.isArray(v.vs) ? { vs: v.vs.map((x) => (Number.isFinite(x) ? x + d : x)) } : {}) };
  }
  return { ...card, upgraded: true, displayName: `${card.name}+`, cost: Number.isFinite(up.cost) ? up.cost : card.cost, vars, keywords: up.keywords.length ? up.keywords : card.keywords, upgrade: null };
}

function adviseUpgrade(combat, select, state, rule) {
  const hand = asArray(combat.hand);
  const options = uniqueOptions(asArray(select.cards)).map((o) => {
    const up = upgradedCard(o.card);
    if (!up) return { ...o, value: -Infinity };
    const i = hand.findIndex((c) => sameCard(c, o.card));
    const newHand = hand.slice();
    if (i >= 0) newHand[i] = up;
    return { ...o, value: runTurn(combat, state, newHand).score };
  }).filter((o) => o.value > -Infinity).sort((a, b) => b.value - a.value);
  if (!options.length) return null;
  const pick = options[0].card;
  return {
    recommendation: shorten(tr("select.upgrade2", { label: label(pick) }), MAX_HEADLINE),
    detail: shorten(tr("select.bestTurnWithTheUpgraded"), MAX_DETAIL),
    pick: label(pick),
    picks: [pick.displayName || pick.name],
    reason: tr("select.bestTurnWithTheUpgrade"),
    combatSelect: { dest: "upgrade", source: rule.source || null, picks: [{ id: pick.id, name: pick.displayName || pick.name }], ranked: options.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value * 10) / 10 })) },
    plan: null
  };
}

// Из руки наверх колоды (Thinking Ahead, Glimmer, Photon Cut): ход без карты сейчас + её польза в следующем.
const NEXT_TURN_WEIGHT = 0.7;
function adviseTopFromHand(combat, select, state, rule) {
  const hand = asArray(combat.hand);
  const { min, max } = countRange(select, asArray(select.cards).length);
  const k = Math.max(min, max);
  const singles = uniqueOptions(asArray(select.cards)).map((o) => ({
    ...o,
    value: runTurn(combat, state, removeOnce(hand, [o.card])).score + NEXT_TURN_WEIGHT * Math.max(0, nextTurnValue(combat, state, o.card))
  })).sort((a, b) => b.value - a.value);
  if (!singles.length || k <= 0) return null;
  const set = singles.flatMap((o) => Array.from({ length: o.count }, () => o.card)).slice(0, k);
  const names = set.map(label);
  return {
    recommendation: shorten(tr("select.topOfDeck2", { names: names.join(" + ") }), MAX_HEADLINE),
    detail: shorten(tr("select.thisTurnIsBarelyWorse"), MAX_DETAIL),
    pick: names[0],
    picks: set.map((c) => c.displayName || c.name),
    reason: tr("select.neededMoreNextTurn"),
    combatSelect: { dest: "top", source: rule.source || null, picks: set.map((c) => ({ id: c.id, name: c.displayName || c.name })), ranked: singles.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value * 10) / 10 })) },
    plan: null
  };
}

// Копия карты в руку (Dual Wield, Heirloom Hammer) или «даром» (Touch of Insanity): ход с изменённой рукой.
function adviseBoost(combat, select, state, rule) {
  const hand = asArray(combat.hand);
  const options = uniqueOptions(asArray(select.cards)).map((o) => {
    const newHand = rule.dest === "copy" ? [...hand, { ...o.card }]
      : hand.map((c) => (sameCard(c, o.card) ? asHandCard(c, true) : c));
    return { ...o, value: runTurn(combat, state, newHand).score };
  }).sort((a, b) => b.value - a.value);
  if (!options.length) return null;
  const pick = options[0].card;
  const verb = rule.dest === "copy" ? tr("select.copy") : tr("select.makeFree");
  return {
    recommendation: shorten(`${verb}: ${label(pick)}`, MAX_HEADLINE),
    detail: shorten(tr("select.bestTurnWithThisCard"), MAX_DETAIL),
    pick: label(pick),
    picks: [pick.displayName || pick.name],
    reason: tr("select.bestTurn"),
    combatSelect: { dest: rule.dest, source: rule.source || null, picks: [{ id: pick.id, name: pick.displayName || pick.name }], ranked: options.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value * 10) / 10 })) },
    plan: null
  };
}

// ---- Шесть выборов из руки со своим эффектом -------------------------------------------------------
function ranked(options) {
  return options.slice(0, 6).map((o) => ({ name: o.card.displayName || o.card.name, score: Math.round(o.value * 10) / 10 }));
}

function pickResult(rule, pick, options, headline, detail, reason) {
  return {
    recommendation: shorten(headline, MAX_HEADLINE),
    detail: shorten(detail, MAX_DETAIL),
    pick: label(pick),
    picks: [pick.displayName || pick.name],
    reason,
    combatSelect: { dest: rule.dest, source: rule.source || null, picks: [{ id: pick.id, name: pick.displayName || pick.name }], ranked: ranked(options) },
    plan: null
  };
}

function withKeyword(card, keyword) {
  const kw = asArray(card.keywords);
  return kw.includes(keyword) ? card : { ...card, keywords: [...kw, keyword] };
}

// Карты, которые лучший ход этой руки разыгрывает (по шагам плана; имя шага — имя карты, «×2» и т.п. в хвосте).
function playedThisTurn(combat, state) {
  const base = runTurn(combat, state, asArray(combat.hand));
  const names = asArray(base.plan.steps).map((s) => String(s.card || ""));
  return { base, plays: (card) => names.some((n) => n === label(card) || n.startsWith(`${label(card)} `) || n === card.name) };
}

// Decisions Decisions: выбранный Навык играется Repeat раз даром (AutoPlay) — ход с этими розыгрышами.
function adviseRepeat(combat, select, state, rule) {
  const hand = asArray(combat.hand);
  const times = rule.times || 3;
  const options = uniqueOptions(asArray(select.cards).filter((c) => !isJunk(c))).map((o) => {
    const rest = removeOnce(hand, [o.card]);
    const copies = Array.from({ length: times }, () => ({ ...asHandCard(o.card, true), keywords: [...asArray(o.card.keywords), "Exhaust"] }));
    return { ...o, value: runTurn(combat, state, [...rest, ...copies]).score };
  }).sort((a, b) => b.value - a.value);
  if (!options.length) return null;
  const pick = options[0].card;
  return pickResult(rule, pick, options, tr("select.play", { times, label: label(pick) }),
    tr("select.playsTimesForFreeBest", { label: label(pick), times, extra: options[1] ? tr("select.then", { label: label(options[1].card) }) : "" }), tr("select.bestTurn"));
}

// Hand Trick: Sly на этот ход — ход с Sly у выбранного Навыка (сброс разыграет его даром).
function adviseSly(combat, select, state, rule) {
  const hand = asArray(combat.hand);
  const options = uniqueOptions(asArray(select.cards).filter((c) => !isJunk(c))).map((o) => {
    const newHand = hand.map((c) => (sameCard(c, o.card) ? withKeyword(c, "Sly") : c));
    return { ...o, value: runTurn(combat, state, newHand).score };
  }).sort((a, b) => b.value - a.value || num(b.card.cost) - num(a.card.cost));
  if (!options.length) return null;
  const pick = options[0].card;
  return pickResult(rule, pick, options, `Sly: ${label(pick)}`,
    tr("select.discardedThisTurnItPlays", { extra: options[1] ? tr("select.then", { label: label(options[1].card) }) : "" }), tr("select.bestTurn"));
}

// Nightmare: 3 копии выбранной карты в руку на следующий ход — ход следующего хода с ними.
function adviseNightmare(combat, select, state, rule) {
  const copies = rule.copies || 3;
  const options = uniqueOptions(asArray(select.cards)).map((o) => ({ ...o, value: nextTurnValue(combat, state, o.card, copies) }))
    .sort((a, b) => b.value - a.value);
  if (!options.length) return null;
  const pick = options[0].card;
  return pickResult(rule, pick, options, tr("select.nightmare3Copies", { label: label(pick) }),
    tr("select.copiesInHandNextTurn", { copies, extra: options[1] ? tr("select.then", { label: label(options[1].card) }) : "" }), tr("select.bestForNextTurn"));
}

// Sculpting Strike: Ethereal — проклятие/статус (сгорит в конце хода = чистка руки), иначе карта, которую
// ход и так разыгрывает (потерь нет), иначе наименее нужная на следующий ход.
function adviseEthereal(combat, select, state, rule) {
  const offered = uniqueOptions(asArray(select.cards));
  if (!offered.length) return null;
  const junk = offered.filter((o) => isJunk(o.card));
  if (junk.length) {
    const pick = junk[0].card;
    return pickResult(rule, pick, junk.map((o) => ({ ...o, value: 0 })), `Ethereal: ${label(pick)}`,
      tr("select.exhaustsAtEndOfTurn", { label: label(pick) }), tr("select.exhausts"));
  }
  const { plays } = playedThisTurn(combat, state);
  const played = offered.filter((o) => plays(o.card));
  if (played.length) {
    const options = played.map((o) => ({ ...o, value: num(o.card.cost) })).sort((a, b) => b.value - a.value);
    const pick = options[0].card;
    return pickResult(rule, pick, options, `Ethereal: ${label(pick)}`,
      tr("select.getsPlayedThisTurnAnyway", { label: label(pick) }), tr("select.playedAnyway"));
  }
  const options = offered.map((o) => ({ ...o, value: -nextTurnValue(combat, state, o.card) })).sort((a, b) => b.value - a.value);
  const pick = options[0].card;
  return pickResult(rule, pick, options, `Ethereal: ${label(pick)}`,
    tr("select.exhaustsAtEndOfTurn2", { label: label(pick) }), tr("select.leastNeeded"));
}

// Snap: Retain навсегда — карта, которую этот ход не разыграет и которая лучше всех в следующий ход.
function adviseRetain(combat, select, state, rule) {
  const offered = uniqueOptions(asArray(select.cards).filter((c) => !isJunk(c) && !asArray(c.keywords).includes("Retain")));
  if (!offered.length) return null;
  const { plays } = playedThisTurn(combat, state);
  const unplayed = offered.filter((o) => !plays(o.card));
  const pool = unplayed.length ? unplayed : offered;
  const options = pool.map((o) => ({ ...o, value: nextTurnValue(combat, state, o.card) })).sort((a, b) => b.value - a.value);
  const pick = options[0].card;
  const why = unplayed.length ? tr("select.notPlayedThisTurnStays") : tr("select.allCardsGetPlayedNow");
  return pickResult(rule, pick, options, `Retain: ${label(pick)}`, `${label(pick)}: ${why}.`, tr("select.bestForNextTurn"));
}

// Transfigure: +1 к цене до конца боя и розыгрыш дважды — этот ход + половина пользы следующего.
function adviseTransfigure(combat, select, state, rule) {
  const hand = asArray(combat.hand);
  const options = uniqueOptions(asArray(select.cards).filter((c) => !isJunk(c))).map((o) => {
    const fixed = !o.card.costsX && num(o.card.cost, -1) >= 0;
    const changed = { ...o.card, cost: fixed ? num(o.card.cost) + 1 : o.card.cost, replays: num(o.card.replays) + 1 };
    const now = runTurn(combat, state, hand.map((c) => (sameCard(c, o.card) ? changed : c))).score;
    const later = nextTurnValue(combat, state, changed) - nextTurnValue(combat, state, o.card);
    return { ...o, value: now + 0.5 * later };
  }).sort((a, b) => b.value - a.value);
  if (!options.length) return null;
  const pick = options[0].card;
  return pickResult(rule, pick, options, tr("select.transfigureTwice", { label: label(pick) }),
    tr("select.n1CostForTheFight", { extra: options[1] ? tr("select.then", { label: label(options[1].card) }) : "" }), tr("select.bestTurn"));
}

const HAND_EFFECTS = { repeat: adviseRepeat, sly: adviseSly, nightmare: adviseNightmare, ethereal: adviseEthereal, retain: adviseRetain, transfigure: adviseTransfigure };

function adviseCombatSelect(combat, select, state = {}) {
  if (!combat || !select || !asArray(select.cards).length) return null;
  const rule = sourceRule(select);
  if (!rule) return null;
  if (HAND_EFFECTS[rule.dest]) return HAND_EFFECTS[rule.dest](combat, select, state, rule);
  if (rule.dest === "hand") return adviseTake(combat, select, state, rule);
  if (rule.dest === "top") return select.kind === "hand" ? adviseTopFromHand(combat, select, state, rule) : adviseTop(combat, select, state, rule);
  if (rule.dest === "copy" || rule.dest === "free") return select.kind === "hand" ? adviseBoost(combat, select, state, rule) : null;
  if (rule.dest === "upgrade") return select.kind === "hand" ? adviseUpgrade(combat, select, state, rule) : null;
  return adviseDrop(combat, select, state, rule);
}

module.exports = { adviseCombatSelect, sourceRule, SOURCES };
