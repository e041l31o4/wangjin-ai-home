export type DfineTile = {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DfineTileDetection = {
  label?: string;
  category_id?: number;
  bbox: [number, number, number, number];
  score: number;
  tile_id: number;
};

export type DfinePageDetection = Omit<DfineTileDetection, 'tile_id'> & {
  bbox: [number, number, number, number];
};

export const DFINE_TILE_SIZE = 1920;
export const DFINE_TILE_OVERLAP = 0.25;
export const DFINE_NMS_IOU = 0.6;

/** Generate the same overlapping page tiles used by the released floorplan D-FINE inference pipeline. */
export function createDfineTiles(
  pageWidth: number,
  pageHeight: number,
  tileSize = DFINE_TILE_SIZE,
  overlap = DFINE_TILE_OVERLAP,
): DfineTile[] {
  if (!Number.isInteger(pageWidth) || !Number.isInteger(pageHeight) || pageWidth < 1 || pageHeight < 1) {
    throw new Error('家配圖尺寸必須是正整數');
  }
  if (!Number.isInteger(tileSize) || tileSize < 64 || overlap < 0 || overlap >= 1) {
    throw new Error('D-FINE 分塊參數無效');
  }

  const step = Math.max(1, Math.floor(tileSize * (1 - overlap)));
  const starts = (length: number) => {
    if (length <= tileSize) return [0];
    // Match the released floorplan-global inference script exactly:
    // regular stride positions first, then append the final edge-aligned crop.
    // Do not redistribute tiles evenly; that changes the model's trained
    // crop locations on wide/tall drawings.
    const positions: number[] = [];
    for (let start = 0; start <= length - tileSize; start += step) {
      positions.push(start);
    }
    const finalStart = length - tileSize;
    if (positions[positions.length - 1] !== finalStart) positions.push(finalStart);
    return positions;
  };

  const tiles: DfineTile[] = [];
  for (const y of starts(pageHeight)) {
    for (const x of starts(pageWidth)) {
      tiles.push({
        id: tiles.length,
        x,
        y,
        width: Math.min(tileSize, pageWidth - x),
        height: Math.min(tileSize, pageHeight - y),
      });
    }
  }
  return tiles;
}

function intersectionOverUnion(a: [number, number, number, number], b: [number, number, number, number]) {
  const ax2 = a[0] + a[2], ay2 = a[1] + a[3];
  const bx2 = b[0] + b[2], by2 = b[1] + b[3];
  const width = Math.max(0, Math.min(ax2, bx2) - Math.max(a[0], b[0]));
  const height = Math.max(0, Math.min(ay2, by2) - Math.max(a[1], b[1]));
  const intersection = width * height;
  const union = a[2] * a[3] + b[2] * b[3] - intersection;
  return union > 0 ? intersection / union : 0;
}

/** Translate tile-local boxes into page coordinates, then merge duplicate boxes across overlaps. */
export function mergeDfineTileDetections(
  tiles: DfineTile[],
  detections: DfineTileDetection[],
  iouThreshold = DFINE_NMS_IOU,
): DfinePageDetection[] {
  if (!(iouThreshold > 0 && iouThreshold < 1)) throw new Error('NMS IoU 門檻必須介於 0 與 1');
  const tileById = new Map(tiles.map(tile => [tile.id, tile]));
  const pageDetections: DfinePageDetection[] = [];

  for (const detection of detections) {
    const tile = tileById.get(detection.tile_id);
    const [x, y, width, height] = detection.bbox;
    if (!tile || !Number.isFinite(detection.score) || ![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const left = Math.max(0, Math.min(tile.x + tile.width, tile.x + x));
    const top = Math.max(0, Math.min(tile.y + tile.height, tile.y + y));
    const right = Math.max(left, Math.min(tile.x + tile.width, tile.x + x + width));
    const bottom = Math.max(top, Math.min(tile.y + tile.height, tile.y + y + height));
    if (right <= left || bottom <= top) continue;
    pageDetections.push({
      label: detection.label,
      category_id: detection.category_id,
      score: detection.score,
      bbox: [left, top, right - left, bottom - top],
    });
  }

  // Class-wise NMS: never suppress a door with a wall or a sink with a stove.
  const groups = new Map<string, DfinePageDetection[]>();
  for (const detection of pageDetections) {
    const classKey = detection.category_id !== undefined
      ? String(detection.category_id)
      : (detection.label ?? 'unknown').toLowerCase();
    const group = groups.get(classKey) ?? [];
    group.push(detection);
    groups.set(classKey, group);
  }

  const kept: DfinePageDetection[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => b.score - a.score);
    const selected: DfinePageDetection[] = [];
    for (const candidate of group) {
      if (selected.every(existing => intersectionOverUnion(existing.bbox, candidate.bbox) <= iouThreshold)) {
        selected.push(candidate);
      }
    }
    kept.push(...selected);
  }
  return kept.sort((a, b) => b.score - a.score);
}
