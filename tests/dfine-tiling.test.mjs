import test from 'node:test';
import assert from 'node:assert/strict';
import { createDfineTiles, mergeDfineTileDetections } from '../src/lib/dfine-tiling.ts';

test('1920px D-FINE tiles cover the complete source image with overlap', () => {
  const tiles = createDfineTiles(3000, 2400);
  assert.equal(tiles.length, 4);
  assert.deepEqual(tiles.map(t => [t.x, t.y]), [[0, 0], [1080, 0], [0, 480], [1080, 480]]);
  for (const tile of tiles) {
    assert.ok(tile.x >= 0 && tile.y >= 0);
    assert.ok(tile.x + tile.width <= 3000);
    assert.ok(tile.y + tile.height <= 2400);
  }
});


test('tile starts exactly match the released D-FINE inference stride and final-edge rule', () => {
  const tiles = createDfineTiles(4000, 1920);
  assert.deepEqual(tiles.map(t => t.x), [0, 1440, 2080]);
  assert.deepEqual(tiles.map(t => t.y), [0, 0, 0]);
  assert.equal(tiles[2].x + tiles[2].width, 4000);
});

test('tile detections are translated back to page pixels and duplicate overlap boxes are suppressed', () => {
  const tiles = createDfineTiles(3000, 1000);
  const left = tiles[0];
  const right = tiles[1];
  const merged = mergeDfineTileDetections(tiles, [
    { tile_id: left.id, category_id: 1, label: 'wall', bbox: [1100, 200, 300, 20], score: 0.9 },
    { tile_id: right.id, category_id: 1, label: 'wall', bbox: [20, 200, 300, 20], score: 0.8 },
    { tile_id: right.id, category_id: 2, label: 'door', bbox: [20, 200, 300, 20], score: 0.85 },
  ]);
  assert.equal(merged.length, 2);
  assert.ok(merged.some(d => d.category_id === 1 && Math.abs(d.bbox[0] - 1100) < 1));
  assert.ok(merged.some(d => d.category_id === 2));
});
