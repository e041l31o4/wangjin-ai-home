import { parseDfineDetections } from './lib/dfine-adapter';
import { reconstructDfineRoomCandidates } from './lib/dfine-topology';
declare global {
  interface Window {
    runDfineSmoke: () => Promise<{ worker: string; models: number; detections: number; wallDetections: number; roomDetections: number; wallSegments: number; openingCandidates: number; closedRoomPolygons: number; rawDetections: Array<{ category_id: number; label: string; score: number; bbox: [number, number, number, number] }> }>; 
  }
}

const status = document.querySelector<HTMLPreElement>('#status');
const writeStatus = (message: string) => {
  if (status) status.textContent = message;
  console.log('[D-FINE smoke]', message);
};

window.runDfineSmoke = async () => {
  const appBase = new URL('./', document.baseURI);
  const runtimeBase = new URL('ort/', appBase);
  const wasmUrl = new URL('ort-wasm-simd-threaded.jsep.wasm', runtimeBase).href;
  const wasmProbe = await fetch(wasmUrl);
  if (!wasmProbe.ok) throw new Error('WASM binary missing: HTTP ' + wasmProbe.status + ' ' + wasmUrl);
  const wasmBytes = new Uint8Array(await wasmProbe.arrayBuffer());
  if (wasmBytes.length < 8 || wasmBytes[0] !== 0 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6d) {
    throw new Error('WASM URL returned a non-WASM response');
  }
  const sampleUrl = new URL('dfine-validation-example.png', appBase);
  const sampleResponse = await fetch(sampleUrl);
  if (!sampleResponse.ok) throw new Error('Validation floorplan image missing: HTTP ' + sampleResponse.status);
  const bitmap = await createImageBitmap(await sampleResponse.blob());
  const imageWidth = bitmap.width;
  const imageHeight = bitmap.height;
  writeStatus(`Loaded real floorplan validation image: ${bitmap.width}×${bitmap.height}`);
  const worker = new Worker(new URL('./lib/dfine-inference.worker.ts', import.meta.url), { type: 'module' });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, result?: { worker: string; models: number; detections: number; wallDetections: number; roomDetections: number; wallSegments: number; openingCandidates: number; closedRoomPolygons: number; rawDetections: Array<{ category_id: number; label: string; score: number; bbox: [number, number, number, number] }> }) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (error) reject(error);
      else resolve(result!);
    };
    worker.onmessage = event => {
      const message = event.data;
      if (message.type === 'progress') {
        writeStatus(message.message);
      } else if (message.type === 'result') {
        const wallDetections = message.detections.filter((detection: { category_id?: number }) => [1, 2, 3, 4].includes(detection.category_id ?? -1)).length;
        const roomDetections = message.detections.filter((detection: { category_id?: number }) => (detection.category_id ?? 0) >= 5 && (detection.category_id ?? 0) <= 22).length;
        const parsed = parseDfineDetections(message.detections, imageWidth, imageHeight);
        const closedRooms = reconstructDfineRoomCandidates(
          parsed.wallSegments,
          parsed.openingCandidates,
          imageWidth,
          imageHeight,
          parsed.spaces,
        );
        finish(undefined, {
          worker: 'dedicated-module-worker',
          models: 3,
          detections: message.detections.length,
          wallDetections,
          roomDetections,
          wallSegments: parsed.wallSegments.length,
          openingCandidates: parsed.openingCandidates.length,
          closedRoomPolygons: closedRooms.length,
          rawDetections: message.detections,
        });
        writeStatus(`Real floorplan: ${message.detections.length} detections; walls ${parsed.wallSegments.length}; openings ${parsed.openingCandidates.length}; closed room polygons ${closedRooms.length}.`);
      } else {
        finish(new Error(message.message || 'Dedicated inference worker failed'));
      }
    };
    worker.onerror = event => finish(new Error(event.message || 'Dedicated inference worker crashed'));
    worker.onmessageerror = () => finish(new Error('Dedicated inference worker message could not be decoded'));
    worker.postMessage({
      bitmap,
      runtimeBase: runtimeBase.href,
      modelBase: new URL('models/dfine/', appBase).href,
    }, [bitmap]);
  });
};

writeStatus('Production inference-worker test module ready.');
