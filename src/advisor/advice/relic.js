// Relic-choice advice (260605-md3 / P0). Thin wrapper over relic-scorer.scoreRelicChoice,
// mirroring advice/reward.js: the scorer already returns the full contract
// {recommendation, detail, pick, ranked:[{relic,name,score,tier,reasons}], skipReasons,
// confidence}, so this wrapper does NOT re-rank or reshape — it routes verbatim.

const { scoreRelicChoice } = require("../relic-scorer");

function adviseRelicChoice(offeredRelicNames, state) {
  return scoreRelicChoice(offeredRelicNames, state);
}

module.exports = { adviseRelicChoice };
