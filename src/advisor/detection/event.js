// Event entity detection (RFAC-01 / D-01). Moved verbatim from analyzer.js:699-716.
// Returns a recognized-event entity { ...event, confidence, matchedAlias } or null.
// Pure detection — no scoring/advice (RFAC-02).

const { getAllEvents: getEvents } = require("../event-db");
const { normalizeText } = require("../text-utils");

function detectEvent(ocrText) {
  const normalized = normalizeText(ocrText);
  let best = null;

  for (const event of getEvents()) {
    for (const alias of event.aliases || [event.title]) {
      const aliasNorm = normalizeText(alias);
      if (normalized.includes(aliasNorm)) {
        const score = aliasNorm === normalizeText(event.title) ? 100 : 90;
        if (!best || score > best.confidence) {
          best = { ...event, confidence: score, matchedAlias: alias };
        }
      }
    }
  }

  return best;
}

module.exports = { detectEvent };
