"use strict";

// Оценка мини-игры Crystal Sphere по правилам игры: случайные сетки (как
// CrystalSphereMinigame), ходы советника src/advisor/advice/crystal-sphere.js только по
// видимому. Печатает среднюю ценность (золотой эквивалент) для 3 и 6 предсказаний —
// эти числа вписываются в SIMULATED_EV. Для сравнения — наивная игра: большие
// предсказания в случайные непересекающиеся места.
//
//   node scripts/simulate-crystal-sphere.js [games=300]

const { simulateGame, rngFrom, CATALOG, VALUES } = require("../src/advisor/advice/crystal-sphere");

const games = Number(process.argv[2]) || 300;

function naiveGame(divinations, rnd) {
  return simulateGame(divinations, rnd, 0, { naive: true });
}

for (const divinations of [3, 6]) {
  const rnd = rngFrom(`sim-${divinations}`);
  let total = 0;
  let naive = 0;
  for (let i = 0; i < games; i += 1) {
    total += simulateGame(divinations, rnd);
    naive += naiveGame(divinations, rnd);
  }
  console.log(`${divinations} предсказаний: советник ≈${(total / games).toFixed(1)}, наивно ≈${(naive / games).toFixed(1)} (зол.-экв., ${games} сеток)`);
}
console.log(`предметов: ${CATALOG.reduce((n, c) => n + c.count, 0)}, ценности: ${JSON.stringify(VALUES)}`);
