import * as ort from 'onnxruntime-web/wasm';
import { createDfineTiles, mergeDfineTileDetections, type DfineTileDetection } from './lib/dfine-tiling';

const MODEL_INPUT = 1920;
const MODEL_NAMES = ['str', 'spa', 'obj'] as const;
const LABELS: Record<number, string> = {
  1: 'wall', 2: 'door', 3: 'window', 4: 'railing',
  5: 'living', 6: 'bedroom', 7: 'kitchen', 8: 'bathroom',
  9: 'balcony', 10: 'entry', 11: 'closet', 12: 'corridor',
  13: 'dining', 14: 'utility', 15: 'storage', 16: 'multipurpose',
  17: 'outdoor_unit', 18: 'stairs', 19: 'elevator', 20: 'elevator_hall',
  21: 'outdoor', 22: 'room_generic',
  23: 'toilet', 24: 'washbasin', 25: 'bathtub', 26: 'sink', 27: 'stove',
};

type AnalyzeRequest = { bitmap: ImageBitmap; runtimeBase: string; modelBase: string };
type WorkerResponse =
  | { type: 'progress'; message: string }
  | { type: 'result'; detections: ReturnType<typeof mergeDfineTileDetections> }
  | { type: 'error'; message: string };

function report(message: string) {
  self.postMessage({ type: 'progress', message } satisfies WorkerResponse);
}

function makeTileTensor(bitmap: ImageBitmap, x: number, y: number, width: number, height: number) {
  const tile = new OffscreenCanvas(width, height);
  const tileContext = tile.getContext('2d', { willReadFrequently: true });
  if (!tileContext) throw new Error('無法在推論工作執行緒建立圖面切片');
  tileContext.drawImage(bitmap, x, y, width, height, 0, 0, width, height);

  const resized = new OffscreenCanvas(MODEL_INPUT, MODEL_INPUT);
  const resizedContext = resized.getContext('2d', { willReadFrequently: true });
  if (!resizedContext) throw new Error('無法在推論工作執行緒建立模型輸入');
  resizedContext.imageSmoothingEnabled = true;
  resizedContext.imageSmoothingQuality = 'high';
  resizedContext.drawImage(tile, 0, 0, MODEL_INPUT, MODEL_INPUT);
  const rgba = resizedContext.getImageData(0, 0, MODEL_INPUT, MODEL_INPUT).data;
  const plane = MODEL_INPUT * MODEL_INPUT;
  const data = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i++) {
    data[i] = rgba[i * 4] / 255;
    data[plane + i] = rgba[i * 4 + 1] / 255;
    data[plane * 2 + i] = rgba[i * 4 + 2] / 255;
  }
  return new ort.Tensor('float32', data, [1, 3, MODEL_INPUT, MODEL_INPUT]);
}

async function runModel(
  bitmap: ImageBitmap,
  name: typeof MODEL_NAMES[number],
  modelBase: string,
  tiles: ReturnType<typeof createDfineTiles>,
  allDetections: DfineTileDetection[],
) {
  report(`正在下載 D-FINE ${name.toUpperCase()} 模型…`);
  const response = await fetch(new URL(`${name}.onnx`, modelBase));
  if (!response.ok) throw new Error(`D-FINE ${name.toUpperCase()} 模型下載失敗（HTTP ${response.status}）`);
  const modelBytes = await response.arrayBuffer();
  report(`D-FINE ${name.toUpperCase()} 模型載入中…`);
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  try {
    for (let index = 0; index < tiles.length; index++) {
      const tile = tiles[index];
      report(`D-FINE ${name.toUpperCase()} 辨識中：${index + 1}/${tiles.length} 區`);
      const images = makeTileTensor(bitmap, tile.x, tile.y, tile.width, tile.height);
      const origSizes = new ort.Tensor('float32', new Float32Array([tile.width, tile.height]), [1, 2]);
      let output: Record<string, ort.Tensor> | undefined;
      try {
        output = await session.run({ images, orig_target_sizes: origSizes });
        const labels = output.labels?.data;
        const boxes = output.boxes?.data as Float32Array | undefined;
        const scores = output.scores?.data as Float32Array | undefined;
        if (!labels || !boxes || !scores) throw new Error(`D-FINE ${name.toUpperCase()} 輸出欄位不完整`);
        const count = Math.min(labels.length, scores.length, Math.floor(boxes.length / 4));
        for (let i = 0; i < count; i++) {
          const score = scores[i];
          const categoryId = Number(labels[i]);
          if (!Number.isFinite(score) || score < 0.3 || !LABELS[categoryId]) continue;
          const left = boxes[i * 4], top = boxes[i * 4 + 1];
          const right = boxes[i * 4 + 2], bottom = boxes[i * 4 + 3];
          if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) continue;
          allDetections.push({
            tile_id: tile.id,
            category_id: categoryId,
            label: LABELS[categoryId],
            score,
            bbox: [left, top, right - left, bottom - top],
          });
        }
      } finally {
        images.dispose();
        origSizes.dispose();
        if (output) Object.values(output).forEach(tensor => tensor.dispose());
      }
    }
  } finally {
    await session.release();
  }
}

self.onmessage = async (event: MessageEvent<AnalyzeRequest>) => {
  const { bitmap, runtimeBase, modelBase } = event.data;
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('目前瀏覽器不支援 OffscreenCanvas，無法安全啟動背景辨識');
    ort.env.wasm.numThreads = 1;
    // This worker is already off the UI thread; disable ORT's nested Blob proxy.
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      mjs: new URL('ort-wasm-simd-threaded.jsep.mjs', runtimeBase).href,
      wasm: new URL('ort-wasm-simd-threaded.jsep.wasm', runtimeBase).href,
    };
    const tiles = createDfineTiles(bitmap.width, bitmap.height);
    const allDetections: DfineTileDetection[] = [];
    for (const name of MODEL_NAMES) {
      await runModel(bitmap, name, modelBase, tiles, allDetections);
    }
    report('整合三模型辨識結果…');
    const detections = mergeDfineTileDetections(tiles, allDetections);
    bitmap.close();
    self.postMessage({ type: 'result', detections } satisfies WorkerResponse);
  } catch (error) {
    bitmap.close();
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    } satisfies WorkerResponse);
  }
};
