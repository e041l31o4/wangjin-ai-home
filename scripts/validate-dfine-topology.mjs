import { readFile, writeFile } from 'node:fs/promises';
import { parseDfineDetections } from '../src/lib/dfine-adapter.ts';
import { reconstructDfineRoomCandidates } from '../src/lib/dfine-topology.ts';

const imagePath = process.argv[2] ?? 'dfine-validation/example_01.png';
const outputPath = process.argv[3] ?? 'dfine-validation/topology.json';
const image = await readFile(imagePath);
if (image.toString('ascii', 1, 4) !== 'PNG') throw new Error('Validation image is not a PNG');
const pageWidth = image.readUInt32BE(16);
const pageHeight = image.readUInt32BE(20);

const names = ['str', 'spa', 'obj'];
const detections = [];
for (const name of names) {
  const rows = JSON.parse(await readFile(`dfine-validation/${name}.json`, 'utf8'));
  if (!Array.isArray(rows)) throw new Error(`${name} detection output is not an array`);
  detections.push(...rows);
}

const parsed = parseDfineDetections(detections, pageWidth, pageHeight);
const polygonRooms = reconstructDfineRoomCandidates(
  parsed.wallSegments,
  parsed.openingCandidates,
  pageWidth,
  pageHeight,
  parsed.spaces,
);
const result = {
  image: { width: pageWidth, height: pageHeight },
  detections: detections.length,
  walls: parsed.wallSegments.length,
  openings: parsed.openingCandidates.length,
  hostedOpenings: parsed.openingCandidates.filter(item => item.hosted).length,
  semanticSpaceBoxes: parsed.spaces.length,
  polygonRooms: polygonRooms.length,
  polygonRoomDetails: polygonRooms.map(room => ({
    label: room.label,
    score: room.score,
    x: room.x,
    y: room.y,
    width: room.width,
    height: room.height,
    vertices: room.polygon?.length ?? 0,
    polygon: room.polygon ?? [],
  })),
};
await writeFile(outputPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
