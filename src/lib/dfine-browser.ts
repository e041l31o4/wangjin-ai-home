import * as ort from 'onnxruntime-web';
import { createDfineTiles, mergeDfineTileDetections, type DfineTileDetection } from './dfine-tiling';
import { parseDfineDetections } from './dfine-adapter';
import { reconstructDfineRoomCandidates } from './dfine-topology';
import type { PlanAnalysis, PlanLine } from './plan-analyzer';

const MODEL_INPUT = 1920;
const MODEL_NAMES = ['str', 'spa', 'obj'] as const;
type ModelName = typeof MODEL_NAMES[number];

const LABELS: Record<number, string> = {
  1: 'wall', 2: 'door', 3: 'window', 4: 'railing',
  5: 'living', 6: 'bedroom', 7: 'kitchen', 8: 'bathroom',
  9: 'balcony', 10: 'entry', 11: 'closet', 12: 'corridor',
  13: 'dining', 14: 'utility', 15: 'storage', 16: 'multipurpose',
  17: 'outdoor_unit', 18: 'stairs', 19: 'elevator', 20: 'elevator_hall',
  21: 'outdoor', 22: 'room_generic',
  23: 'toilet', 24: 'washbasin', 25: 'bathtub', 26: 'sink', 27: 'stove',
};

let runtimeConfigured = false;

function configureRuntime() {
  if (runtimeConfigured) return;
  const base = new URL('ort/', document.baseURI);
  ort.env.wasm.wasmPaths = {
    mjs: new URL('ort-wasm-simd-threaded.jsep.mjs', base).href,
    wasm: new URL('ort-wasm-simd-threaded.jsep.wasm', base).href,
  };
  // Keep WASM in the page context for reliable GitHub Pages execution.
  // The proxy worker currently fails to initialize in some browsers with
  // "no available backend found" / Worker ErrorEvent even when the WASM files
  // are present. A direct WASM session is slower, but avoids that worker
  // bootstrap failure and is covered by the browser smoke test.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  runtimeConfigured = true;
}

function modelUrl(name: ModelName) {
  return new URL(`models/dfine/${name}.onnx`, document.baseURI).href;
}

function makeTileTensor(image: HTMLImageElement, x: number, y: number, width: number, height: number) {
  const tile = document.createElement('canvas');
  tile.width = width;
  tile.height = height;
  const tileContext = tile.getContext('2d', { willReadFrequently: true });
  if (!tileContext) throw new Error('無法建立 D-FINE 圖面切片');
  tileContext.drawImage(image, x, y, width, height, 0, 0, width, height);

  const resized = document.createElement('canvas');
  resized.width = MODEL_INPUT;
  resized.height = MODEL_INPUT;
  const resizedContext = resized.getContext('2d', { willReadFrequently: true });
  if (!resizedContext) throw new Error('無法建立 D-FINE 模型輸入');
  resizedContext.imageSmoothingEnabled = true;
  resizedContext.imageSmoothingQuality = 'high';
  // Match the released model's training/inference pipeline: stretch to the model's 1920² input,
  // convert RGB to float32 [0,1], and do not apply ImageNet normalization.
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

async function downloadModelBytes(name: ModelName, onProgress?: (message: string) => void) {
  const url = modelUrl(name);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`D-FINE ${name.toUpperCase()} 模型下載失敗（HTTP ${response.status}）：${url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body) {
    onProgress?.(`D-FINE ${name.toUpperCase()} 下載完成，正在載入模型…`);
    return new Uint8Array(await response.arrayBuffer());
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const preallocated = total > 0 ? new Uint8Array(total) : undefined;
  let received = 0;
  let overflowBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      // Content-Length can differ from the streamed byte count. Split a chunk
      // at the preallocated boundary so no bytes are skipped or written past it.
      let sourceOffset = 0;
      if (preallocated && received < preallocated.byteLength) {
        const copyLength = Math.min(value.byteLength, preallocated.byteLength - received);
        preallocated.set(value.subarray(0, copyLength), received);
        sourceOffset = copyLength;
      }
      if (sourceOffset < value.byteLength) {
        const overflow = value.subarray(sourceOffset);
        chunks.push(overflow);
        overflowBytes += overflow.byteLength;
      }
      received += value.byteLength;
      const loaded = (received / 1024 / 1024).toFixed(1);
      const progress = total ? `（${Math.min(100, Math.round(received / total * 100))}% · ${loaded}/${(total / 1024 / 1024).toFixed(1)} MB）` : `（已下載 ${loaded} MB）`;
      onProgress?.(`正在下載 D-FINE ${name.toUpperCase()} 模型 ${progress}`);
    }
  }
  const bytes = new Uint8Array(received);
  if (preallocated) {
    const copied = Math.min(received, preallocated.byteLength);
    bytes.set(preallocated.subarray(0, copied), 0);
  }
  let offset = preallocated ? Math.min(received, preallocated.byteLength) : 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (offset !== received || overflowBytes !== chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)) {
    throw new Error(`D-FINE ${name.toUpperCase()} 模型下載資料長度不一致（${offset}/${received} bytes）`);
  }
  onProgress?.(`D-FINE ${name.toUpperCase()} 下載完成，正在載入模型…`);
  return bytes;
}

async function detectModel(
  image: HTMLImageElement,
  modelName: ModelName,
  onProgress?: (message: string) => void,
) {
  configureRuntime();
  onProgress?.(`準備下載 D-FINE ${modelName.toUpperCase()} 模型…`);
  const modelBytes = await downloadModelBytes(modelName, onProgress);
  onProgress?.(`D-FINE ${modelName.toUpperCase()} 模型載入中（大型模型，請保持頁面開啟）…`);
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  // Release the downloaded byte buffer reference once ONNX Runtime has created its session.
  modelBytes.fill(0);
  const tiles = createDfineTiles(image.naturalWidth, image.naturalHeight);
  const tileDetections: DfineTileDetection[] = [];
  try {
    for (let index = 0; index < tiles.length; index++) {
      const tile = tiles[index];
      onProgress?.(`D-FINE ${modelName.toUpperCase()} 辨識中：${index + 1}/${tiles.length} 區`);
      const images = makeTileTensor(image, tile.x, tile.y, tile.width, tile.height);
      const origSizes = new ort.Tensor('float32', new Float32Array([tile.width, tile.height]), [1, 2]);
      let output: Record<string, ort.Tensor> | undefined;
      try {
        output = await session.run({ images, orig_target_sizes: origSizes });
        const labels = output.labels?.data;
        const boxes = output.boxes?.data as Float32Array | undefined;
        const scores = output.scores?.data as Float32Array | undefined;
        if (!labels || !boxes || !scores) throw new Error(`D-FINE ${modelName} 輸出欄位不完整`);
        const count = Math.min(labels.length, scores.length, Math.floor(boxes.length / 4));
        for (let i = 0; i < count; i++) {
          const score = scores[i];
          const categoryId = Number(labels[i]);
          if (!Number.isFinite(score) || score < 0.3 || !LABELS[categoryId]) continue;
          const left = boxes[i * 4];
          const top = boxes[i * 4 + 1];
          const right = boxes[i * 4 + 2];
          const bottom = boxes[i * 4 + 3];
          if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) continue;
          tileDetections.push({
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
  return mergeDfineTileDetections(tiles, tileDetections);
}

export async function analyzePlanImageDfine(
  image: HTMLImageElement,
  onProgress?: (message: string) => void,
): Promise<PlanAnalysis> {
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('家配圖尚未完成載入');
  const allDetections = [];
  for (const modelName of MODEL_NAMES) {
    const detections = await detectModel(image, modelName, onProgress);
    allDetections.push(...detections);
  }

  onProgress?.('整合牆體、門窗、空間與設備辨識結果…');
  const parsed = parseDfineDetections(allDetections, image.naturalWidth, image.naturalHeight);
  const wallSegments = parsed.wallSegments;
  const lines: PlanLine[] = wallSegments.flatMap<PlanLine>(wall => {
    const dx = Math.abs(wall.x2 - wall.x1);
    const dy = Math.abs(wall.y2 - wall.y1);
    if (dx >= dy && dx > 0.008) {
      return [{
        axis: 'horizontal' as const,
        position: (wall.y1 + wall.y2) / 2,
        start: Math.min(wall.x1, wall.x2),
        end: Math.max(wall.x1, wall.x2),
        strength: wall.strength,
      }];
    }
    if (dy > 0.008) {
      return [{
        axis: 'vertical' as const,
        position: (wall.x1 + wall.x2) / 2,
        start: Math.min(wall.y1, wall.y2),
        end: Math.max(wall.y1, wall.y2),
        strength: wall.strength,
      }];
    }
    return [];
  });

  const polygonRooms = reconstructDfineRoomCandidates(
    wallSegments,
    parsed.openingCandidates,
    image.naturalWidth,
    image.naturalHeight,
    parsed.spaces,
  );
  // Only wall-enclosed polygons are valid 3D floor geometry.
  // SPA detections are axis-aligned semantic boxes, not room boundaries;
  // turning them into rectangular floors silently invents geometry that may
  // contradict the source plan. Keep those detections as diagnostics only.
  const roomCandidates = polygonRooms;

  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    lines,
    wallSegments,
    roomCandidates,
    openingCandidates: parsed.openingCandidates,
    confidence: 'low',
    engine: 'semantic-ai',
    note: `D-FINE 三模型完成：牆線 ${wallSegments.length} 段、封閉房間輪廓 ${polygonRooms.length} 個、語意空間框 ${parsed.spaces.length} 個、門窗候選 ${parsed.openingCandidates.length} 個、設備 ${parsed.fixtures.length} 個。3D 房間地板只採用牆體拓樸封閉輪廓；未能封閉的空間不再以矩形框假造地板（語意空間框僅作辨識參考）。台灣建案家配圖仍需實圖驗證。`,
  };
}
