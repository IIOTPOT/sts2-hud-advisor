// Map-SCREEN detection (RFAC-01 / D-09, filled in Phase 6 — MAP-01). Returns an
// entity-or-null signal, mirroring detectEvent: a recognized map screen yields
// { isMap, anchors, confidence, size, region? }, otherwise null. Pure detection —
// it NEVER returns a screenType string and NEVER mutates state. The screen-router
// stays the single owner of "which screen is this" (D-03 / Pitfall 3).
//
// Anchors are CONSERVATIVE, bounded-quantifier text signals (act/boss/map banners
// read reliably as TEXT by Apple Vision). No per-node icon reading — there is no
// safe offline-no-ML path (RESEARCH §Summary), so icon classification is scoped OUT.
//
// ReDoS-safe (Security V5 / T-06-01-01): every regex uses bounded quantifiers
// (\bact\s*[123]\b, \bmap\b) over OCR-derived (untrusted-length) text — no unbounded
// `.*`, mirroring battle.js MULTIHIT_RE discipline.

const { normalizeText } = require("../text-utils");

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// rectFromCenter — resolution-relative banner rect, clamped so x+width<=imageWidth
// and y+height<=imageHeight at any size (mirrors reward-layout.js idiom, Pitfall 5).
function rectFromCenter(centerX, y, width, height, imageWidth, imageHeight) {
  const roundedWidth = Math.round(clamp(width, 1, imageWidth));
  const roundedHeight = Math.round(clamp(height, 1, imageHeight));
  const x = Math.round(clamp(centerX - roundedWidth / 2, 0, Math.max(0, imageWidth - roundedWidth)));
  const top = Math.round(clamp(y, 0, Math.max(0, imageHeight - roundedHeight)));
  return { x, y: top, width: roundedWidth, height: roundedHeight };
}

// Conservative bounded anchor regexes — see ReDoS note above.
const MAP_RE = /\bmap\b/;
const ACT_RE = /\bact\s*[123]\b/;

// detectMap — entity-or-null. Anchored map text → enriched entity; garbage → null.
// size (optional) carries the capture resolution back so the consumer geometry stays
// resolution-relative; when supplied we also attach a corroborating banner `region`.
function detectMap(ocrText, state = {}, size = null) {
  const normalized = normalizeText(ocrText);
  const anchors = [];
  if (MAP_RE.test(normalized)) anchors.push("map");
  if (normalized.includes("proceed")) anchors.push("proceed");
  if (ACT_RE.test(normalized)) anchors.push("act-label");
  if (!anchors.length) return null;

  const width = Number(size && size.width);
  const height = Number(size && size.height);
  const hasSize = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;

  const entity = {
    isMap: true,
    anchors,
    confidence: Math.min(95, 50 + anchors.length * 15),
    size: hasSize ? { width, height } : null
  };

  if (hasSize) {
    // Region — КОРРОБОРИРУЮЩАЯ геометрия (ratio-of-size top banner), а НЕ потребляемый
    // кроп. Реальная калибровка геометрии под живой capture — это human-verify follow-up
    // (в этой сессии нет живого захвата). Region clamped: x+width<=imageWidth всегда.
    entity.region = rectFromCenter(width * 0.5, height * 0.06, width * 0.5, height * 0.08, width, height);
  }

  return entity;
}

// looksLikeMap — тонкая boolean-обёртка для читабельности/переиспользования.
function looksLikeMap(ocrText, state = {}) {
  return Boolean(detectMap(ocrText, state)?.isMap);
}

module.exports = { detectMap, looksLikeMap };
