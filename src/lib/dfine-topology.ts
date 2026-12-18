import { components, vectorize } from './floorplan-vectorize.ts';
import { ROOM, WALL } from './floorplan-types.ts';
import type { PlanOpeningCandidate, PlanRoomCandidate, PlanWallSegment } from './plan-analyzer';
import type { DfineSpaceCandidate } from './dfine-adapter';

const MAX_RASTER_SIDE = 900;

function drawThickLine(
  mask: Uint8Array,
  width: number,
  height: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thickness: number,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
  const radius = Math.max(1, Math.round(thickness / 2));
  const radiusSquared = radius * radius;
  for (let step = 0; step <= steps; step++) {
    const x = Math.round(x1 + dx * step / steps);
    const y = Math.round(y1 + dy * step / steps);
    for (let oy = -radius; oy <= radius; oy++) {
      const py = y + oy;
      if (py < 0 || py >= height) continue;
      for (let ox = -radius; ox <= radius; ox++) {
        if (ox * ox + oy * oy > radiusSquared) continue;
        const px = x + ox;
        if (px < 0 || px >= width) continue;
        mask[py * width + px] = 1;
      }
    }
  }
}

function lineThicknessPixels(wall: PlanWallSegment, width: number, height: number) {
  const horizontal = Math.abs(wall.x2 - wall.x1) >= Math.abs(wall.y2 - wall.y1);
  return Math.max(2, wall.thickness * (horizontal ? height : width));
}

function boxOverlapRatio(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  const intersectionWidth = Math.max(0,
    Math.min(a.x + a.width / 2, b.x + b.width / 2) -
    Math.max(a.x - a.width / 2, b.x - b.width / 2));
  const intersectionHeight = Math.max(0,
    Math.min(a.y + a.height / 2, b.y + b.height / 2) -
    Math.max(a.y - a.height / 2, b.y - b.height / 2));
  const intersection = intersectionWidth * intersectionHeight;
  const union = a.width * a.height + b.width * b.height - intersection;
  // IoU prevents a tiny wall-gap fragment inside a large semantic room box
  // from inheriting that room's label merely because it is fully contained.
  return intersection / Math.max(1e-6, union);
}

/**
 * Reconstruct enclosed room polygons from D-FINE wall boxes.
 *
 * D-FINE's SPA detector returns room bounding boxes, not CAD polygons. This
 * second pass rasterizes the structural wall graph, closes only doors/windows
 * that were confidently attached to a wall, flood-fills enclosed free space,
 * then traces actual room contours. If the wall graph is open or incomplete,
 * callers should fall back to SPA bounding boxes instead of inventing polygons.
 */
export function reconstructDfineRoomCandidates(
  walls: PlanWallSegment[],
  openings: PlanOpeningCandidate[],
  pageWidth: number,
  pageHeight: number,
  spaces: DfineSpaceCandidate[] = [],
): PlanRoomCandidate[] {
  if (!(pageWidth > 0) || !(pageHeight > 0) || !walls.length) return [];
  const scale = Math.min(1, MAX_RASTER_SIDE / Math.max(pageWidth, pageHeight));
  const width = Math.max(64, Math.round(pageWidth * scale));
  const height = Math.max(64, Math.round(pageHeight * scale));
  const total = width * height;
  const wallMask = new Uint8Array(total);

  for (const wall of walls) {
    const x1 = Math.max(0, Math.min(width - 1, wall.x1 * (width - 1)));
    const y1 = Math.max(0, Math.min(height - 1, wall.y1 * (height - 1)));
    const x2 = Math.max(0, Math.min(width - 1, wall.x2 * (width - 1)));
    const y2 = Math.max(0, Math.min(height - 1, wall.y2 * (height - 1)));
    drawThickLine(wallMask, width, height, x1, y1, x2, y2, lineThicknessPixels(wall, width, height));
  }

  // A confidently hosted opening is a doorway/window in a wall, not a leak
  // between two room regions. Close it for room-contour extraction while the
  // original opening remains intact for the 3D wall-cut renderer.
  for (const opening of openings) {
    if (!opening.hosted || opening.hostWallIndex === undefined) continue;
    const host = walls[opening.hostWallIndex];
    if (!host) continue;
    const thickness = lineThicknessPixels(host, width, height);
    if (opening.axis === 'horizontal') {
      drawThickLine(
        wallMask, width, height,
        opening.start * (width - 1), opening.position * (height - 1),
        opening.end * (width - 1), opening.position * (height - 1),
        thickness,
      );
    } else {
      drawThickLine(
        wallMask, width, height,
        opening.position * (width - 1), opening.start * (height - 1),
        opening.position * (width - 1), opening.end * (height - 1),
        thickness,
      );
    }
  }

  const free = new Uint8Array(total);
  for (let i = 0; i < total; i++) free[i] = wallMask[i] ? 0 : 1;
  const regions = components(free, width, height, 4);
  const touchesBorder = new Uint8Array(regions.count + 1);
  for (let x = 0; x < width; x++) {
    const top = regions.labels[x];
    const bottom = regions.labels[(height - 1) * width + x];
    if (top) touchesBorder[top] = 1;
    if (bottom) touchesBorder[bottom] = 1;
  }
  for (let y = 0; y < height; y++) {
    const left = regions.labels[y * width];
    const right = regions.labels[y * width + width - 1];
    if (left) touchesBorder[left] = 1;
    if (right) touchesBorder[right] = 1;
  }

  const labels = new Uint8Array(total);
  const minimumRegionArea = Math.max(80, Math.round(total * 0.0015));
  for (let i = 0; i < total; i++) {
    const regionId = regions.labels[i];
    if (wallMask[i]) labels[i] = WALL;
    else if (regionId && !touchesBorder[regionId] && regions.areas[regionId] >= minimumRegionArea) labels[i] = ROOM;
  }

  const geometry = vectorize(labels, width, height, {
    minRoomArea: minimumRegionArea,
    minOpeningArea: 4,
    minSpeckle: 0,
    rdpRoom: 0.8,
    rdpWall: 0.5,
    snapAngleDeg: 10,
    mergeOffset: 0.8,
    mergeGap: 1,
    junctionTol: 1,
    spurLen: 1,
    minWallLen: 1,
    splitRadius: 0,
    manhattan: false,
    pxPerMeter: null,
  });

  const enclosedRooms = geometry.rooms.flatMap(room => {
    if (room.polygon.length < 3) return [];
    const xs = room.polygon.map(point => point[0] / width);
    const ys = room.polygon.map(point => point[1] / height);
    const minX = Math.max(0, Math.min(...xs));
    const maxX = Math.min(1, Math.max(...xs));
    const minY = Math.max(0, Math.min(...ys));
    const maxY = Math.min(1, Math.max(...ys));
    const box = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      width: maxX - minX,
      height: maxY - minY,
    };
    const semanticMatch = spaces
      .map(space => ({ space, overlap: boxOverlapRatio(box, space) }))
      .filter(item => item.overlap > 0.18)
      .sort((a, b) => b.overlap * b.space.score - a.overlap * a.space.score)[0]?.space;
    return [{
      ...box,
      score: Math.max(0.55, Math.min(0.9, semanticMatch?.score ?? 0.7)),
      label: semanticMatch?.label ?? 'room_generic',
      polygon: room.polygon.map(([x, y]) => [x / width, y / height] as [number, number]),
    }];
  });

  // Balconies and landscaped terraces are intentionally open to the exterior.
  // Flood-fill marks those regions as border-connected, so they cannot appear
  // in enclosedRooms. Preserve D-FINE's semantic balcony detections as explicit
  // outdoor floor zones instead of silently dropping them from the 3D plan.
  const outdoorSpaces = spaces
    .filter(space =>
      ['balcony', 'utility', 'outdoor_unit', 'outdoor'].includes(space.label) &&
      space.score >= 0.35 &&
      space.width >= 0.025 &&
      space.height >= 0.025
    )
    .filter(space => !enclosedRooms.some(room => boxOverlapRatio(room, space) > 0.42))
    .map(space => ({
      x: space.x,
      y: space.y,
      width: space.width,
      height: space.height,
      score: Math.max(0.35, Math.min(0.82, space.score)),
      label: space.label,
      // D-FINE supplies a semantic bounding box, not an exact balcony CAD
      // polygon. Keep this explicitly approximate footprint rather than omit
      // an important open-air area or pretend it is a wall-enclosed room.
      polygon: [
        [space.x - space.width / 2, space.y - space.height / 2],
        [space.x + space.width / 2, space.y - space.height / 2],
        [space.x + space.width / 2, space.y + space.height / 2],
        [space.x - space.width / 2, space.y + space.height / 2],
      ] as [number, number][],
    }));

  return [...enclosedRooms, ...outdoorSpaces]
    .sort((a, b) => b.width * b.height - a.width * a.height);
}
