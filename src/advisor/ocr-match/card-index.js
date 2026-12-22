// In-memory n-gram candidate-FILTER index over the card database (FND-01).
//
// Назначение: заменить O(n)-скан всех карт сужённым множеством кандидатов, по
// которому затем работает РОВНО тот же scoring-код (см. reward-ocr.js). Индекс
// НЕ принимает решение о матче — он только фильтрует кандидатов.
//
// Recall-инвариант (100%): для любой карты, которую полный скан оценил бы >=
// порога, эта карта обязана попасть в candidate-set. Гарантируется тремя слоями:
//   1) char-trigram-пересечение ловит fuzzy-кандидатов (общие триграммы);
//   2) exact-путь (containsNormalizedPhrase) всегда добавляет фразовые хиты;
//   3) empty-set fallback — при пустом пересечении возвращаем ВСЕ карты.
//
// Dependency injection (anti-cycle, Pitfall 5): этот модуль НЕ require-ит
// card-db. `cards` и `normalize` приходят аргументами, поэтому card-db может
// строить индекс без циклического импорта.

// Размер символьного n-gram. 3 (trigram) — баланс между селективностью фильтра
// и устойчивостью к OCR-искажениям; меньше => шумные кандидаты, больше => хрупко
// для коротких имён. Менять только вместе с пересмотром recall-теста.
const NGRAM_SIZE = 3;

function ngrams(value, n = NGRAM_SIZE) {
  // Padding ловит границы слов (начало/конец нормализованной строки).
  const padded = `  ${value} `;
  const out = [];
  for (let i = 0; i + n <= padded.length; i += 1) {
    out.push(padded.slice(i, i + n));
  }
  return out;
}

function buildCardIndex(cards, { normalize }) {
  const list = Array.isArray(cards) ? cards : [];
  const gramToCards = new Map(); // trigram → Set<index>
  const normalizedNames = new Array(list.length);

  list.forEach((card, idx) => {
    const normalizedName = normalize(card && card.name);
    normalizedNames[idx] = normalizedName;
    for (const gram of new Set(ngrams(normalizedName))) {
      let bucket = gramToCards.get(gram);
      if (!bucket) {
        bucket = new Set();
        gramToCards.set(gram, bucket);
      }
      bucket.add(idx);
    }
  });

  return {
    // Возвращает кандидатов с >=1 общим триграммом с любым OCR-фрагментом,
    // плюс exact-фразовые хиты. Пустой результат => fallback на полный набор.
    candidates(fragments) {
      const fragmentList = Array.isArray(fragments) ? fragments : [fragments];
      const hits = new Set();

      for (const fragment of fragmentList) {
        const normalizedFragment = normalize(fragment);
        if (!normalizedFragment) continue;

        // (1) n-gram пересечение — fuzzy-кандидаты.
        for (const gram of new Set(ngrams(normalizedFragment))) {
          const bucket = gramToCards.get(gram);
          if (bucket) {
            for (const i of bucket) hits.add(i);
          }
        }

        // (2) exact-путь: имя карты как whole-word фраза внутри фрагмента
        // (recall-инвариант — даже если триграммы не пересеклись).
        for (let i = 0; i < list.length; i += 1) {
          if (hits.has(i)) continue;
          const wrapped = ` ${normalizedFragment} `;
          const phrase = normalizedNames[i];
          if (phrase && wrapped.includes(` ${phrase} `)) hits.add(i);
        }
      }

      // (3) empty-set fallback — гарантирует recall=100% (silent-safe).
      if (!hits.size) return list.slice();

      return [...hits].map((i) => list[i]);
    }
  };
}

module.exports = {
  buildCardIndex
};
