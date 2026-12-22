function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeSize(input = {}) {
  const width = Number(input.width);
  const height = Number(input.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Reward layout needs a positive image width and height.");
  }
  return {
    width: Math.round(width),
    height: Math.round(height)
  };
}

function rectFromCenter(centerX, y, width, height, imageWidth, imageHeight) {
  const roundedWidth = Math.round(clamp(width, 80, imageWidth));
  const roundedHeight = Math.round(clamp(height, 20, imageHeight));
  const x = Math.round(clamp(centerX - roundedWidth / 2, 0, Math.max(0, imageWidth - roundedWidth)));
  const top = Math.round(clamp(y, 0, Math.max(0, imageHeight - roundedHeight)));
  return {
    x,
    y: top,
    width: roundedWidth,
    height: roundedHeight
  };
}

function rewardCenterSpread(width, height) {
  const aspect = width / height;
  return clamp(0.41 - 0.13 * aspect, 0.18, 0.22);
}

function computeRewardCardSlots(size, slotCount = 3) {
  const { width, height } = normalizeSize(size);
  const spread = rewardCenterSpread(width, height);
  let ratios;
  if (slotCount === 1) {
    ratios = [0.5];
  } else if (slotCount === 2) {
    ratios = [0.5 - spread * 0.5, 0.5 + spread * 0.5];
  } else {
    ratios = [0.5 - spread, 0.5, 0.5 + spread];
  }
  const centers = ratios.map((ratio) => Math.round(width * ratio));
  const cardWidth = clamp(width * (width / height >= 1.72 ? 0.16 : 0.18), 210, 360);
  const titleWidth = cardWidth * 1.08;
  const bodyWidth = cardWidth * 0.9;

  return centers.map((centerX, slotIndex) => {
    const titleCrop = rectFromCenter(centerX, height * 0.425, titleWidth, height * 0.075, width, height);
    const typeCrop = rectFromCenter(centerX, height * 0.555, bodyWidth * 0.62, height * 0.07, width, height);
    const bodyCrop = rectFromCenter(centerX, height * 0.61, bodyWidth, height * 0.17, width, height);
    const cardCrop = rectFromCenter(centerX, height * 0.41, cardWidth, height * 0.36, width, height);

    return {
      slotIndex,
      centerX,
      centerY: Math.round(height * 0.58),
      cardCrop,
      titleCrop,
      typeCrop,
      bodyCrop
    };
  });
}

module.exports = {
  computeRewardCardSlots
};
