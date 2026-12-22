// Generic explainable rule engine (RFAC-03 / D-05).
//
// evaluateRules(rules, ctx) -> { score, breakdown }
//   rules: ordered array of { label, when(ctx)->bool, score?:number, value?:any }
//   A rule fires when it has no `when` predicate or `when(ctx)` is truthy.
//   Fired rules accumulate Number(rule.score || 0) into `score` and append an
//   ordered { label, delta, value } record to `breakdown` (explainable — core value).
//   Final score is rounded with Math.round(score * 10) / 10, mirroring
//   scoreCard's rounding (analyzer.js:816) for cross-module consistency.

function evaluateRules(rules, ctx) {
  let score = 0;
  const breakdown = [];

  for (const rule of rules || []) {
    if (!rule.when || rule.when(ctx)) {
      const delta = Number(rule.score || 0);
      score += delta;
      breakdown.push({ label: rule.label, delta, value: rule.value });
    }
  }

  return { score: Math.round(score * 10) / 10, breakdown };
}

module.exports = { evaluateRules };
