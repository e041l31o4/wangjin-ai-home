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
  ort.env.wasm.numThreads = 1;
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

async function detectModel(
  image: HTMLImageElement,
  modelName: ModelName,
  onProgress?: (message: string) => void,
) {
  configureRuntime();
  onProgress?.(`下載並載入 D-FINE ${modelName.toUpperCase()} 模型（首次使用需下載）…`);
  const session = await ort.InferenceSession.create(modelUrl(modelName), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  const tiles = createDfineTiles(image.naturalWidth, image.naturalHeight);
  const tileDetections: DfineTileDetection[] = [];
  try {
    for (let index = 0; index < tiles.length; index++) {
      const tile = tiles[index];
      onProgress?.(`D-FINE ${modelName.toUpperCase()} 辨識中：${index + 1}/${tiles.length} 區`);
      const images = makeTileTensor(image, tile.x, tile.y, tile.width, tile.height);
      // D-FINE's postprocessor expects original size as [width, height].
      const origSizes = new ort.Tensor('float32', new Float32Array([tile.width, tile.height]), [1, 2]);
      const output = await session.run({
        images,
        orig_target_sizes: origSizes,
      });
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
  // Prefer wall-enclosed polygons for 3D floor zones. Use semantic SPA boxes
  // only when the wall graph is too open or incomplete to prove a contour.
  const roomCandidates = polygonRooms.length ? polygonRooms : parsed.spaces.map(space => ({
    label: space.label,
    x: space.x,
    y: space.y,
    width: space.width,
    height: space.height,
    score: space.score,
  }));

  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    lines,
    wallSegments,
    roomCandidates,
    openingCandidates: parsed.openingCandidates,
    confidence: 'low',
    engine: 'semantic-ai',
    note: `D-FINE 三模型完成：牆線 ${wallSegments.length} 段、封閉房間輪廓 ${polygonRooms.length} 個、語意空間框 ${parsed.spaces.length} 個、門窗候選 ${parsed.openingCandidates.length} 個、設備 ${parsed.fixtures.length} 個。房間輪廓由牆體拓樸推算；無法封閉的區域才退回空間偵測框。台灣建案家配圖仍需實圖驗證。`,
  };
}
