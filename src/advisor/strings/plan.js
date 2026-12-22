module.exports = {
  turn: {
    ru: "{n}-м ходу",
    en: "turn {n}"
  },
  fleesOnKillItBefore: {
    ru: "{t} сбежит на {turnWord} — убей раньше",
    en: "{t} flees on {turnWord} — kill it before that"
  },
  summonsTurnKillItFirst: {
    ru: "{t} призывает (ход {turn}) — убей первым",
    en: "{t} summons (turn {turn}) — kill it first"
  },
  givesAlliesStrengthKillIt: {
    ru: "{t} даёт союзникам +{allyStrength} Силы — убей первым",
    en: "{t} gives allies +{allyStrength} Strength — kill it first"
  },
  raceStrengthOverTurns: {
    ru: "Гонка: {t} +{selfStrength} Силы за {CYCLETURNS} ходов",
    en: "Race: {t} +{selfStrength} Strength over {CYCLETURNS} turns"
  },
  statusesOverTurnsEndIt: {
    ru: "{t}: ~{statuses} статусов за {CYCLETURNS} ходов — бой короче",
    en: "{t}: ~{statuses} Statuses over {CYCLETURNS} turns — end it fast"
  },
  peaksOnBlockAndWeak: {
    ru: "Пик {t}: {hit} на {turnWord} — блок и Слабость к нему",
    en: "{t} peaks: {hit} on {turnWord} — Block and Weak for it"
  },
  doesntAttackOnTurnsPlay: {
    ru: "{t} не бьёт на ходах {windows} — таланты тогда",
    en: "{t} doesn't attack on turns {windows} — play Powers then"
  },
  steadyCycleDamagePerTurn: {
    ru: "ровный цикл{extra}: ~{mean} урона за ход, без пиков/призыва/роста — ход считает расчёт",
    en: "steady cycle{extra}: ~{mean} damage per turn, no spikes/summons/scaling — the turn solver handles it"
  },
  withRandomness: {
    ru: " (со случайностью)",
    en: " (with randomness)"
  },
  sandpitEatsYouInFrantic: {
    ru: "Песок: съест через {turnsText} — Frantic Escape (+1) или убей",
    en: "Sandpit: eats you in {turnsText} — Frantic Escape (+1) or kill"
  },
  crabsKillBothInOne: {
    ru: "Крабы: добивай обоих в один ход — иначе +6 силы, 99 блока",
    en: "Crabs: kill both in one turn — or +6 Strength, 99 Block"
  },
  backAttack15Your: {
    ru: "Удар со спины ×1,5: последняя цель тебя разворачивает",
    en: "Back attack ×1.5: your last target turns you around"
  },
  getItToHpStuns: {
    ru: "Доведи до ≤{n} HP — оглушишь и снимешь силу",
    en: "Get it to ≤{n} HP — stuns it and strips Strength"
  },
  hpStunThenTerrorKill: {
    ru: "≤{n} HP — оглушишь, потом Ужас: добивай в окне",
    en: "≤{n} HP — stun, then Terror: kill in the window"
  },
  maxDamagePerTurnDont: {
    ru: "Не больше {n} урона за ход — не трать усиления",
    en: "Max {n} damage per turn — don't waste buffs"
  },
  asleepForSetUpPowers: {
    ru: "Спит {turnsText}: копи таланты, урон по HP разбудит",
    en: "Asleep for {turnsText}: set up Powers, HP damage wakes it"
  },
  segmentsReviveKillAllLiving: {
    ru: "Сегменты встают: убивай все живые в один ход",
    en: "Segments revive: kill all living ones in one turn"
  },
  intangible1HpPerHit: {
    ru: "Intangible: по 1 HP за удар — блок и таланты",
    en: "Intangible: 1 HP per hit — Block and Powers"
  },
  intangibleEveryOtherTurnHit: {
    ru: "Intangible через ход — бей в открытые ходы",
    en: "Intangible every other turn — hit on the open turns"
  },
  firstHitsDeal1Hp: {
    ru: "Первые {n} ударов — по 1 HP: начинай с мелких",
    en: "First {n} hits deal 1 HP: start with small ones"
  },
  eachHitStatusInYour: {
    ru: "Каждый удар — +{n} статус в колоду: бей реже, крупнее",
    en: "Each hit: +{n} Status in your deck — fewer, bigger hits"
  },
  eachSkillToItsHits: {
    ru: "Каждый Skill: +{n} к его ударам в этот ход",
    en: "Each Skill: +{n} to its hits this turn"
  },
  eachUnblockedHitWoundIn: {
    ru: "Пропущенный удар — +{n} Wound в колоду: держи блок",
    en: "Each unblocked hit: +{n} Wound in your deck — keep Block"
  },
  eachSkillYouPlayStrength: {
    ru: "Каждый твой Skill: +{n} силы ему",
    en: "Each Skill you play: +{n} Strength to it"
  },
  afterTheFirstHitEach: {
    ru: "После первого удара за ход +{n} блока — бей крупно",
    en: "After the first hit each turn +{n} Block — hit big"
  },
  eachCard10DamageTo: {
    ru: "Каждая карта: +10% урона по нему — атаки в конце хода",
    en: "Each card: +10% damage to it — attack last"
  },
  raceStrengthPerTurnDamage: {
    ru: "Гонка: +{n} силы за ход — урон важнее блока",
    en: "Race: +{n} Strength per turn — damage over Block"
  },
  artifactEatsYourFirstDebuffs: {
    ru: "Artifact {n}: первые дебаффы снимет",
    en: "Artifact {n}: eats your first debuffs"
  },
  explodesAfterDeathKeepBlock: {
    ru: "После «смерти» взорвётся — держи блок на ход",
    en: "Explodes after “death” — keep Block for a turn"
  },
  revivesInANewPhase: {
    ru: "Оживёт в новой фазе — не трать всё сразу",
    en: "Revives in a new phase — don't spend everything"
  },
  wrigglersCrawlOutWhenIt: {
    ru: "После смерти вылезут Wriggler",
    en: "Wrigglers crawl out when it dies"
  },
  killTheLeaderMinionsFlee: {
    ru: "Убей лидера — прислужники сбегут",
    en: "Kill the leader — minions flee"
  },
  ringingOneCardPerTurn: {
    ru: "Звон: одна карта за ход — самую сильную",
    en: "Ringing: one card per turn — make it the strongest"
  },
  boundCardsOnlyOneCan: {
    ru: "Скованные карты: за ход сыграется одна",
    en: "Bound cards: only one can be played per turn"
  },
  hexedCardsExhaustAtEnd: {
    ru: "Заколдованные карты сгорят в конце хода — играй их",
    en: "Hexed cards Exhaust at end of turn — play them"
  },
  platingBlockEveryTurnHit: {
    ru: "Броня {n}: блок каждый ход — бей крупно",
    en: "Plating {n}: Block every turn — hit big"
  },
  moveEscape: {
    ru: "сбежит",
    en: "flees"
  },
  moveSummon: {
    ru: "призыв",
    en: "summon"
  },
  moveStatus: {
    ru: "статусы в колоду",
    en: "Statuses to deck"
  },
  moveDebuff: {
    ru: "ослабит",
    en: "debuff"
  },
  moveBuff: {
    ru: "бафф",
    en: "buff"
  },
  moveDefend: {
    ru: "защита",
    en: "Block"
  },
  moveHeal: {
    ru: "лечение",
    en: "heal"
  },
  moveSkip: {
    ru: "пропуск",
    en: "skips"
  },
  moveNone: {
    ru: "без удара",
    en: "no attack"
  }
};
