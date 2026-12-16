export type PlanLine = {
  axis: 'horizontal' | 'vertical';
  position: number;
  start: number;
  end: number;
  strength: number;
};

export type PlanAnalysis = {
  width: number;
  height: number;
  lines: PlanLine[];
  confidence: 'low' | 'medium' | 'high';
  note: string;
};

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/**
 * Lightweight, fully local floor-plan line proposal.
 * It detects long, dark, near-horizontal/vertical runs from a canvas image.
 * It is intentionally a proposal generator, not a CAD-grade wall detector.
 */
export function analyzePlanImage(image: HTMLImageElement): PlanAnalysis {
  const maxSide = 900;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('無法啟動圖片分析畫布');
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  let sum = 0;
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    const value = Math.round((pixels[p] * 299 + pixels[p + 1] * 587 + pixels[p + 2] * 114) / 1000);
    gray[i] = value;
    sum += value;
  }
  const threshold = clamp((sum / gray.length) * 0.62, 70, 185);
  const rowScore = new Float32Array(height);
  const colScore = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    let dark = 0;
    for (let x = 0; x < width; x++) if (gray[y * width + x] < threshold) dark++;
    rowScore[y] = dark / width;
  }
  for (let x = 0; x < width; x++) {
    let dark = 0;
    for (let y = 0; y < height; y++) if (gray[y * width + x] < threshold) dark++;
    colScore[x] = dark / height;
  }

  const collect = (scores: Float32Array, axis: PlanLine['axis'], length: number): PlanLine[] => {
    const minimum = Math.max(3, Math.round(length * 0.018));
    const active = scores.map((v, i) => v > 0.055 ? i : -1).filter(v => v >= 0);
    const groups: number[][] = [];
    for (const idx of active) {
      const last = groups[groups.length - 1];
      if (last && idx - last[last.length - 1] <= 2) last.push(idx);
      else groups.push([idx]);
    }
    return groups
      .filter(g => g.length >= minimum)
      .map(g => {
        const position = g.reduce((a, b) => a + b, 0) / g.length / length;
        const strength = g.reduce((a, b) => a + scores[b], 0) / g.length;
        return { axis, position, start: 0, end: 1, strength };
      })
      .sort((a, b) => b.strength - a.strength)
      .slice(0, 24);
  };

  const lines = [
    ...collect(rowScore, 'horizontal', height),
    ...collect(colScore, 'vertical', width),
  ];
  const strong = lines.filter(line => line.strength > 0.16).length;
  const confidence: PlanAnalysis['confidence'] = strong >= 8 ? 'high' : strong >= 4 ? 'medium' : 'low';
  return {
    width,
    height,
    lines,
    confidence,
    note: lines.length
      ? '已找出深色水平／垂直線條候選；尺寸標註、家具線及文字仍可能被誤判，請人工確認。'
      : '尚未找到明顯牆線。請改用高對比、正向拍攝且文字較少的平面圖。',
  };
}
