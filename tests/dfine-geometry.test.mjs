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
