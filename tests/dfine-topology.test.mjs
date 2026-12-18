import test from 'node:test';
import assert from 'node:assert/strict';
import { reconstructDfineRoomCandidates } from '../src/lib/dfine-topology.ts';

const outerWalls = [
  { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.1, thickness: 0.02, strength: 0.95 },
  { x1: 0.1, y1: 0.9, x2: 0.9, y2: 0.9, thickness: 0.02, strength: 0.95 },
  { x1: 0.1, y1: 0.1, x2: 0.1, y2: 0.9, thickness: 0.02, strength: 0.95 },
  { x1: 0.9, y1: 0.1, x2: 0.9, y2: 0.9, thickness: 0.02, strength: 0.95 },
  { x1: 0.5, y1: 0.1, x2: 0.5, y2: 0.44, thickness: 0.02, strength: 0.9 },
  { x1: 0.5, y1: 0.56, x2: 0.5, y2: 0.9, thickness: 0.02, strength: 0.9 },
];

test('hosted doorway is closed only for room contour extraction, yielding two real room polygons', () => {
  const rooms = reconstructDfineRoomCandidates(
    outerWalls,
    [{ axis: 'vertical', position: 0.5, start: 0.44, end: 0.56, gap: 0.12, score: 0.92, side: null, kind: 'door', hosted: true, hostWallIndex: 4 }],
    400,
    300,
    [
      { label: 'living', score: 0.95, x: 0.3, y: 0.5, width: 0.38, height: 0.72 },
      { label: 'bedroom', score: 0.94, x: 0.7, y: 0.5, width: 0.38, height: 0.72 },
    ],
  );
  assert.equal(rooms.length, 2);
  assert.ok(rooms.every(room => (room.polygon?.length ?? 0) >= 4));
  assert.deepEqual(rooms.map(room => room.label).sort(), ['bedroom', 'living']);
});

test('unhosted opening is not fabricated into a room-separating wall', () => {
  const rooms = reconstructDfineRoomCandidates(
    outerWalls,
    [{ axis: 'vertical', position: 0.5, start: 0.44, end: 0.56, gap: 0.12, score: 0.92, side: null, kind: 'door', hosted: false }],
    400,
    300,
  );
  assert.equal(rooms.length, 1);
  assert.ok((rooms[0].polygon?.length ?? 0) >= 4);
});

test('open or incomplete wall graphs return no invented room polygons', () => {
  const rooms = reconstructDfineRoomCandidates(
    [{ x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.1, thickness: 0.02, strength: 0.9 }],
    [],
    400,
    300,
  );
  assert.equal(rooms.length, 0);
});

test('semantic balcony remains a separate outdoor floor zone beside the enclosed plan', () => {
  const rooms = reconstructDfineRoomCandidates(
    outerWalls.slice(0, 4),
    [],
    400,
    300,
    [
      { label: 'balcony', score: 0.91, x: 0.055, y: 0.5, width: 0.13, height: 0.28 },
    ],
  );
  assert.ok(rooms.some(room => room.label === 'balcony'));
  assert.ok(rooms.some(room => room.label === 'room_generic'));
  const balcony = rooms.find(room => room.label === 'balcony');
  assert.ok(balcony);
  assert.equal(balcony.polygon?.length, 4);
  assert.ok(balcony.x < 0.2);
});

test('utility room remains an enclosed interior room, not an outdoor zone', () => {
  const rooms = reconstructDfineRoomCandidates(
    outerWalls.slice(0, 4),
    [],
    400,
    300,
    [
      { label: 'utility', score: 0.93, x: 0.5, y: 0.5, width: 0.8, height: 0.8 },
    ],
  );
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].label, 'utility');
  assert.ok((rooms[0].polygon?.length ?? 0) >= 4);
});
