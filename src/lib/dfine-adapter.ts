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
            gap: width, boxWidth: width, boxHeight: height, score: detection.score, side: null, kind: label,
          }
        : {
            axis: 'vertical', position: centerX, start: top, end: bottom,
            gap: height, boxWidth: width, boxHeight: height, score: detection.score, side: null, kind: label,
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

    if (['toilet', 'washbasin', 'bathtub', 'sink', 'stove', 'outdoor_unit'].includes(label)) {
      result.fixtures.push({ label, score: detection.score, x: centerX, y: centerY, width, height });
      continue;
    }

    result.rejected++;
  }

  // D-FINE may split one physical wall into several adjacent detections.
  // Join only near-collinear fragments with a small gap; never bridge room-sized
  // distances or merge parallel walls that are visibly separate.
  result.wallSegments = mergeDfineWallFragments(result.wallSegments);
  result.openingCandidates = attachDfineOpeningsToWalls(result.openingCandidates, result.wallSegments);
  return result;
}

/**
 * Align detected doors/windows to a parallel wall run. Unhosted openings remain
 * reviewable but are explicitly marked so downstream 3D code cannot silently
 * treat an arbitrary detector box as a valid wall cut-out.
 */
export function attachDfineOpeningsToWalls(
  openings: PlanOpeningCandidate[],
  walls: PlanWallSegment[],
): PlanOpeningCandidate[] {
  return openings.map(opening => {
    // A detector box describes the door leaf / window symbol, not necessarily
    // the orientation of the wall it belongs to. Reconstruct its full rectangle
    // and test it against both horizontal and vertical wall runs.
    const boxWidth = opening.boxWidth ?? (opening.axis === 'horizontal' ? opening.gap : Math.min(opening.gap, 0.025));
    const boxHeight = opening.boxHeight ?? (opening.axis === 'vertical' ? opening.gap : Math.min(opening.gap, 0.025));
    const box = {
      left: opening.position - (opening.axis === 'vertical' ? boxWidth : (opening.end - opening.start)) / 2,
      right: opening.position + (opening.axis === 'vertical' ? boxWidth : (opening.end - opening.start)) / 2,
      top: opening.position - (opening.axis === 'horizontal' ? boxHeight : (opening.end - opening.start)) / 2,
      bottom: opening.position + (opening.axis === 'horizontal' ? boxHeight : (opening.end - opening.start)) / 2,
    };
    if (opening.axis === 'horizontal') {
      box.left = opening.start;
      box.right = opening.end;
    } else {
      box.top = opening.start;
      box.bottom = opening.end;
    }

    let best: { index: number; axis: 'horizontal' | 'vertical'; position: number; start: number; end: number; distance: number; overlap: number } | undefined;
    let runnerUpDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < walls.length; index++) {
      const wall = walls[index];
      const horizontal = Math.abs(wall.y2 - wall.y1) <= Math.abs(wall.x2 - wall.x1);
      const position = horizontal ? (wall.y1 + wall.y2) / 2 : (wall.x1 + wall.x2) / 2;
      const wallStart = horizontal ? Math.min(wall.x1, wall.x2) : Math.min(wall.y1, wall.y2);
      const wallEnd = horizontal ? Math.max(wall.x1, wall.x2) : Math.max(wall.y1, wall.y2);
      const boxStart = horizontal ? box.left : box.top;
      const boxEnd = horizontal ? box.right : box.bottom;
      const perpendicularMin = horizontal ? box.top : box.left;
      const perpendicularMax = horizontal ? box.bottom : box.right;
      const perpendicularDistance = position < perpendicularMin
        ? perpendicularMin - position
        : position > perpendicularMax ? position - perpendicularMax : 0;
      const start = Math.max(wallStart, boxStart);
      const end = Math.min(wallEnd, boxEnd);
      const overlap = Math.max(0, end - start);
      const projectedSpan = Math.max(0.001, Math.min(boxEnd - boxStart, wallEnd - wallStart));
      const overlapRatio = overlap / projectedSpan;
      const tolerance = Math.max(0.004, Math.min(0.012, wall.thickness * 0.75 + 0.002));
      if (perpendicularDistance > tolerance || overlapRatio < 0.2 || end - start < 0.012) continue;
      // Prefer a wall centreline near the centre of the detected symbol.
      // Merely touching the symbol's bounding box is not enough: a large door
      // box can overlap two parallel walls, and choosing the first one would
      // cut the wrong wall in 3D.
      const boxCenterPerpendicular = horizontal
        ? (box.top + box.bottom) / 2
        : (box.left + box.right) / 2;
      const centerOffset = Math.abs(position - boxCenterPerpendicular);
      const distance = centerOffset + (1 - overlapRatio) * 0.01;
      if (!best || distance < best.distance) {
        if (best) runnerUpDistance = Math.min(runnerUpDistance, best.distance);
        best = {
          index, axis: horizontal ? 'horizontal' : 'vertical',
          position, start, end, distance, overlap: overlapRatio,
        };
      } else {
        runnerUpDistance = Math.min(runnerUpDistance, distance);
      }
    }

    // If two wall runs are effectively equally plausible, preserve the
    // candidate as unhosted instead of silently cutting an arbitrary wall.
    const ambiguous = !!best && runnerUpDistance - best.distance < 0.0015;
    return best && !ambiguous
      ? {
          ...opening,
          axis: best.axis,
          position: best.position,
          start: best.start,
          end: best.end,
          gap: best.end - best.start,
          hosted: true,
          hostWallIndex: best.index,
        }
      : { ...opening, hosted: false };
  });
}

/**
 * Merge detector fragments that lie on the same horizontal/vertical wall run.
 * Coordinates and thickness are normalized to the source page (0..1).
 */
export function mergeDfineWallFragments(segments: PlanWallSegment[]): PlanWallSegment[] {
  const mergeAxis = (axis: 'horizontal' | 'vertical'): PlanWallSegment[] => {
    const selected = segments
      .filter(segment => axis === 'horizontal'
        ? Math.abs(segment.y2 - segment.y1) <= Math.abs(segment.x2 - segment.x1)
        : Math.abs(segment.x2 - segment.x1) < Math.abs(segment.y2 - segment.y1))
      .map(segment => {
        const horizontal = axis === 'horizontal';
        return {
          start: horizontal ? Math.min(segment.x1, segment.x2) : Math.min(segment.y1, segment.y2),
          end: horizontal ? Math.max(segment.x1, segment.x2) : Math.max(segment.y1, segment.y2),
          center: horizontal ? (segment.y1 + segment.y2) / 2 : (segment.x1 + segment.x2) / 2,
          thickness: Math.max(0.001, segment.thickness),
          strength: segment.strength,
        };
      })
      .sort((a, b) => a.center - b.center || a.start - b.start);

    type Track = { items: typeof selected; end: number; center: number; thickness: number };
    const tracks: Track[] = [];
    for (const item of selected) {
      let bestTrack: Track | undefined;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const track of tracks) {
        const tolerance = Math.max(0.0015, Math.min(track.thickness, item.thickness) * 0.7);
        const gap = Math.max(0, item.start - track.end);
        // Only close detector seams. A real door/window opening is much wider
        // than wall thickness and must remain a gap in the reconstructed plan.
        const maxSeam = Math.max(0.001, Math.min(track.thickness, item.thickness) * 0.6);
        const centerDistance = Math.abs(track.center - item.center);
        if (centerDistance <= tolerance && gap <= maxSeam && centerDistance < bestDistance) {
          bestTrack = track;
          bestDistance = centerDistance;
        }
      }
      if (!bestTrack) {
        tracks.push({ items: [item], end: item.end, center: item.center, thickness: item.thickness });
        continue;
      }
      bestTrack.items.push(item);
      bestTrack.end = Math.max(bestTrack.end, item.end);
      const weight = bestTrack.items.reduce((sum, part) => sum + Math.max(0.01, part.strength), 0);
      bestTrack.center = bestTrack.items.reduce((sum, part) => sum + part.center * Math.max(0.01, part.strength), 0) / weight;
      bestTrack.thickness = Math.max(bestTrack.thickness, item.thickness);
    }

    return tracks.map(track => {
      const first = track.items.reduce((best, item) => item.start < best.start ? item : best, track.items[0]);
      const last = track.items.reduce((best, item) => item.end > best.end ? item : best, track.items[0]);
      const totalLength = track.items.reduce((sum, item) => sum + Math.max(0.001, item.end - item.start), 0);
      const strength = track.items.reduce((sum, item) => sum + item.strength * Math.max(0.001, item.end - item.start), 0) / totalLength;
      return axis === 'horizontal'
        ? { x1: first.start, y1: track.center, x2: last.end, y2: track.center, thickness: track.thickness, strength }
        : { x1: track.center, y1: first.start, x2: track.center, y2: last.end, thickness: track.thickness, strength };
    });
  };

  return [...mergeAxis('horizontal'), ...mergeAxis('vertical')]
    .filter(segment => Math.hypot(segment.x2 - segment.x1, segment.y2 - segment.y1) >= 0.008)
    .sort((a, b) => b.strength - a.strength);
}
