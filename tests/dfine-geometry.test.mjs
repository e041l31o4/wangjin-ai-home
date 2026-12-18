import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDfineDetections, mergeDfineWallFragments } from '../src/lib/dfine-adapter.ts';

test('D-FINE door is attached to a matching horizontal wall', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [100, 500, 800, 20], score: 0.95 },
    { label: 'door', bbox: [420, 490, 100, 40], score: 0.91 },
  ], 1000, 1000);
  assert.equal(parsed.wallSegments.length, 1);
  assert.equal(parsed.openingCandidates.length, 1);
  assert.equal(parsed.openingCandidates[0].hosted, true);
  assert.equal(parsed.openingCandidates[0].hostWallIndex, 0);
  assert.equal(parsed.openingCandidates[0].kind, 'door');
});

test('D-FINE window is attached to a matching vertical wall', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [300, 100, 20, 800], score: 0.95 },
    { label: 'window', bbox: [290, 420, 40, 120], score: 0.9 },
  ], 1000, 1000);
  assert.equal(parsed.openingCandidates[0].hosted, true);
  assert.equal(parsed.openingCandidates[0].kind, 'window');
});

test('an opening far from a detected wall is never silently hosted', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [100, 500, 800, 20], score: 0.95 },
    { label: 'door', bbox: [420, 550, 100, 40], score: 0.91 },
  ], 1000, 1000);
  assert.equal(parsed.openingCandidates[0].hosted, false);
});

test('wall fragments merge across tiny detector seams but preserve real gaps', () => {
  const merged = mergeDfineWallFragments([
    { x1: 0.1, y1: 0.5, x2: 0.45, y2: 0.5, thickness: 0.02, strength: 0.9 },
    { x1: 0.451, y1: 0.5, x2: 0.8, y2: 0.5, thickness: 0.02, strength: 0.8 },
    { x1: 0.1, y1: 0.7, x2: 0.4, y2: 0.7, thickness: 0.02, strength: 0.9 },
    { x1: 0.5, y1: 0.7, x2: 0.8, y2: 0.7, thickness: 0.02, strength: 0.8 },
  ]);
  assert.equal(merged.length, 3);
  assert.ok(merged.some(w => Math.abs(w.y1 - 0.5) < 1e-6 && Math.abs(w.x1 - 0.1) < 1e-6 && Math.abs(w.x2 - 0.8) < 1e-6));
});

test('D-FINE numeric taxonomy maps rooms and fixtures without treating them as walls', () => {
  const parsed = parseDfineDetections([
    { category_id: 6, bbox: [100, 100, 300, 200], score: 0.88 },
    { category_id: 8, bbox: [450, 100, 180, 160], score: 0.91 },
    { category_id: 23, bbox: [500, 300, 40, 50], score: 0.93 },
    { category_id: 24, bbox: [560, 300, 50, 40], score: 0.89 },
    { category_id: 17, bbox: [650, 300, 55, 55], score: 0.87 },
  ], 1000, 800);
  assert.equal(parsed.wallSegments.length, 0);
  assert.equal(parsed.spaces.length, 2);
  assert.equal(parsed.spaces[0].label, 'bedroom');
  assert.equal(parsed.spaces[1].label, 'bathroom');
  assert.equal(parsed.fixtures.length, 3);
  assert.deepEqual(parsed.fixtures.map(item => item.label).sort(), ['outdoor_unit', 'toilet', 'washbasin']);
});

test('D-FINE rejects low-confidence and invalid detections and clips boxes to the page', () => {
  const parsed = parseDfineDetections([
    { category_id: 1, bbox: [-20, 100, 120, 12], score: 0.95 },
    { category_id: 1, bbox: [100, 100, 80, 12], score: 0.1 },
    { category_id: 1, bbox: [100, 100, -20, 12], score: 0.99 },
  ], 1000, 800);
  assert.equal(parsed.wallSegments.length, 1);
  assert.ok(parsed.wallSegments[0].x1 >= 0);
  assert.ok(parsed.wallSegments[0].x2 <= 1);
  assert.equal(parsed.rejected, 2);
});

test('a vertical door symbol can be hosted on a horizontal wall by box intersection', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [100, 500, 800, 20], score: 0.95 },
    // Tall door-leaf box crosses the horizontal wall; its own orientation
    // must not force the resulting opening to be vertical.
    { label: 'door', bbox: [430, 460, 28, 100], score: 0.91 },
  ], 1000, 1000);
  assert.equal(parsed.openingCandidates[0].hosted, true);
  assert.equal(parsed.openingCandidates[0].axis, 'horizontal');
  assert.equal(parsed.openingCandidates[0].hostWallIndex, 0);
  assert.ok(parsed.openingCandidates[0].end > parsed.openingCandidates[0].start);
});

test('a horizontal window symbol can be hosted on a vertical wall by box intersection', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [300, 100, 20, 800], score: 0.95 },
    { label: 'window', bbox: [260, 430, 100, 28], score: 0.9 },
  ], 1000, 1000);
  assert.equal(parsed.openingCandidates[0].hosted, true);
  assert.equal(parsed.openingCandidates[0].axis, 'vertical');
  assert.equal(parsed.openingCandidates[0].kind, 'window');
});

test('an opening overlapping two equally plausible parallel walls stays unhosted', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [100, 480, 800, 10], score: 0.95 },
    { label: 'wall', bbox: [100, 510, 800, 10], score: 0.94 },
    // The symbol spans both walls symmetrically; the detector cannot tell
    // which wall owns the opening, so 3D must not cut either one.
    { label: 'door', bbox: [420, 450, 100, 100], score: 0.91 },
  ], 1000, 1000);
  assert.equal(parsed.wallSegments.length, 2);
  assert.equal(parsed.openingCandidates.length, 1);
  assert.equal(parsed.openingCandidates[0].hosted, false);
  assert.equal(parsed.openingCandidates[0].hostWallIndex, undefined);
});

test('an opening spanning two parallel walls attaches to the nearer centreline', () => {
  const parsed = parseDfineDetections([
    { label: 'wall', bbox: [100, 470, 800, 10], score: 0.95 },
    { label: 'wall', bbox: [100, 520, 800, 10], score: 0.94 },
    { label: 'door', bbox: [420, 465, 100, 75], score: 0.91 },
  ], 1000, 1000);
  assert.equal(parsed.openingCandidates[0].hosted, true);
  assert.equal(parsed.openingCandidates[0].hostWallIndex, 1);
});
