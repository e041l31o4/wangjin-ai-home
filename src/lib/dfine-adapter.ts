import type { PlanOpeningCandidate, PlanWallSegment } from './plan-analyzer';

export type DfineDetection = {
  label?: string;
  category_id?: number;
  bbox: [number, number, number, number];
  score: number;
};

export type DfineSpaceCandidate = {
  label: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DfineFixtureCandidate = {
  label: string;
  score: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DfinePageParse = {
  wallSegments: PlanWallSegment[];
  openingCandidates: PlanOpeningCandidate[];
  spaces: DfineSpaceCandidate[];
  fixtures: DfineFixtureCandidate[];
  rejected: number;
};

// Shared taxonomy used by digitalpresso/floorplan-global.
// Keep the mapping here rather than scattering numeric class IDs through UI code.
const LABEL_BY_ID: Record<number, string> = {
  1: 'wall',
  2: 'door',
  3: 'window',
  4: 'railing',
  5: 'living',
  6: 'bedroom',
  7: 'kitchen',
  8: 'bathroom',
  9: 'balcony',
  10: 'entry',
  11: 'closet',
  12: 'corridor',
  13: 'dining',
  14: 'utility',
  15: 'storage',
  16: 'multipurpose',
  17: 'outdoor_unit',
  18: 'stairs',
  19: 'elevator',
  20: 'elevator_hall',
  21: 'outdoor',
  22: 'room_generic',
  23: 'toilet',
  24: 'washbasin',
  25: 'bathtub',
  26: 'sink',
  27: 'stove',
};

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * Convert page-pixel detections from the D-FINE tiled inference JSON into
 * normalized, reviewable geometry candidates.
 *
 * Important: D-FINE returns bounding boxes, not wall centre-lines or room
 * polygons. A wall box is reduced to its long-axis centre-line only as an
 * approximate anchor. This function must not be treated as final CAD geometry.
 */
export function parseDfineDetections(
  detections: DfineDetection[],
  pageWidth: number,
  pageHeight: number,
  minScore = 0.3,
): DfinePageParse {
  if (!(pageWidth > 0) || !(pageHeight > 0)) {
    throw new Error('D-FINE 圖面尺寸無效');
  }

  const result: DfinePageParse = {
    wallSegments: [],
    openingCandidates: [],
    spaces: [],
    fixtures: [],
    rejected: 0,
  };

  for (const detection of detections) {
    const label = detection.label?.toLowerCase() || LABEL_BY_ID[detection.category_id ?? -1];
    const [rawX, rawY, rawW, rawH] = detection.bbox;
    if (
      !label ||
      !Number.isFinite(detection.score) ||
      detection.score < minScore ||
      ![rawX, rawY, rawW, rawH].every(Number.isFinite) ||
      rawW <= 0 ||
      rawH <= 0
    ) {
      result.rejected++;
      continue;
    }

    const left = clamp01(rawX / pageWidth);
    const top = clamp01(rawY / pageHeight);
    const right = clamp01((rawX + rawW) / pageWidth);
    const bottom = clamp01((rawY + rawH) / pageHeight);
    if (right - left < 0.001 || bottom - top < 0.001) {
      result.rejected++;
      continue;
    }

    const width = right - left;
    const height = bottom - top;
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;

    if (label === 'wall') {
      // D-FINE wall detections are axis-aligned boxes. Preserve their actual
      // orientation and dimensions; do not fabricate a room outline.
      const horizontal = rawW >= rawH;
      result.wallSegments.push(horizontal
        ? {
            x1: left, y1: centerY, x2: right, y2: centerY,
            thickness: height, strength: detection.score,
          }
        : {
            x1: centerX, y1: top, x2: centerX, y2: bottom,
            thickness: width, strength: detection.score,
          });
      continue;
    }

    if (label === 'door' || label === 'window') {
      const horizontal = rawW >= rawH;
      const opening: PlanOpeningCandidate = horizontal
        ? {
            axis: 'horizontal', position: centerY, start: left, end: right,
            gap: width, score: detection.score, side: null,
          }
        : {
            axis: 'vertical', position: centerX, start: top, end: bottom,
            gap: height, score: detection.score, side: null,
          };
      result.openingCandidates.push(opening);
      continue;
    }

    if ([
      'living', 'bedroom', 'kitchen', 'bathroom', 'balcony', 'entry',
      'closet', 'corridor', 'dining', 'utility', 'storage', 'multipurpose',
      'outdoor_unit', 'stairs', 'elevator', 'elevator_hall', 'outdoor', 'room_generic',
    ].includes(label)) {
      result.spaces.push({ label, score: detection.score, x: centerX, y: centerY, width, height });
      continue;
    }

    if (['toilet', 'washbasin', 'bathtub', 'sink', 'stove'].includes(label)) {
      result.fixtures.push({ label, score: detection.score, x: centerX, y: centerY, width, height });
      continue;
    }

    result.rejected++;
  }

  return result;
}
