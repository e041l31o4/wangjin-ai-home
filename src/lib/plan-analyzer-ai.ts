import { vectorize } from './floorplan-vectorize';
import type { PlanAnalysis, PlanLine, PlanOpeningCandidate, PlanRoomCandidate } from './plan-analyzer';

const MODEL_URL = 'https://raw.githubusercontent.com/thatguywhodoestecheverysatnight/FloorPlanNet/main/web/public/models/floorplannet_lite.onnx';
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
let sessionPromise: Promise<import('onnxruntime-web').InferenceSession> | null = null;

async function getSession() {
  const ort = await import('onnxruntime-web');
  ort.env.wasm.wasmPaths = new URL('ort/', document.baseURI).href;
  ort.env.wasm.numThreads = 1;
  if (!sessionPromise) {
    sessionPromise = ort.InferenceSession.create(MODEL_URL, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
  }
  try {
    return await sessionPromise;
  } catch (error) {
    sessionPromise = null;
    throw error;
  }
}

export async function analyzePlanImageAI(
  image: HTMLImageElement,
  onProgress?: (message: string) => void,
): Promise<PlanAnalysis> {
  onProgress?.('載入平面圖 AI 模型（首次約 4.2 MB）…');
  const ort = await import('onnxruntime-web');
  const session = await getSession();

  const maxSide = 512;
  const scale = maxSide / Math.max(image.naturalWidth, image.naturalHeight);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const paddedWidth = Math.ceil(width / 32) * 32;
  const paddedHeight = Math.ceil(height / 32) * 32;
  const canvas = document.createElement('canvas');
  canvas.width = paddedWidth;
  canvas.height = paddedHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('無法建立 AI 影像分析畫布');

  context.fillStyle = '#fff';
  context.fillRect(0, 0, paddedWidth, paddedHeight);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);

  const pixels = context.getImageData(0, 0, paddedWidth, paddedHeight).data;
  const plane = paddedWidth * paddedHeight;
  const tensorData = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    tensorData[i] = (pixels[i * 4] / 255 - MEAN[0]) / STD[0];
    tensorData[plane + i] = (pixels[i * 4 + 1] / 255 - MEAN[1]) / STD[1];
    tensorData[2 * plane + i] = (pixels[i * 4 + 2] / 255 - MEAN[2]) / STD[2];
  }

  onProgress?.('AI 正在分割牆體、房間、門與窗…');
  const input = new ort.Tensor('float32', tensorData, [1, 3, paddedHeight, paddedWidth]);
  const outputs = await session.run({ [session.inputNames[0]]: input });
  const logits = outputs[session.outputNames[0]].data as Float32Array;
  const classCount = logits.length / plane;
  if (!Number.isInteger(classCount) || classCount !== 5) {
    throw new Error('平面圖模型輸出格式不符，停止生成避免錯誤格局');
  }

  const labels = new Uint8Array(width * height);
  let confidenceSum = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sourceIndex = y * paddedWidth + x;
      const targetIndex = y * width + x;
      let bestClass = 0;
      let bestLogit = -Infinity;
      for (let classIndex = 0; classIndex < classCount; classIndex++) {
        const value = logits[classIndex * plane + sourceIndex];
        if (value > bestLogit) {
          bestLogit = value;
          bestClass = classIndex;
        }
      }
      let softmaxTotal = 0;
      for (let classIndex = 0; classIndex < classCount; classIndex++) {
        softmaxTotal += Math.exp(logits[classIndex * plane + sourceIndex] - bestLogit);
      }
      labels[targetIndex] = bestClass;
      confidenceSum += 1 / softmaxTotal;
    }
  }

  onProgress?.('正在把 AI 像素遮罩轉成牆線與房間多邊形…');
  const geometry = vectorize(labels, width, height, {
    minRoomArea: 120,
    minSpeckle: 3,
    minWallLen: 1.0,
    rdpRoom: 0.25,
    rdpWall: 0.25,
  });

  // The 3D renderer currently supports axis-aligned wall segments. Keep the
  // source image coordinate system intact; never invent a rectangular outline.
  const lines: PlanLine[] = geometry.walls.flatMap<PlanLine>((wall): PlanLine[] => {
    const dx = wall.p2[0] - wall.p1[0];
    const dy = wall.p2[1] - wall.p1[1];
    const length = Math.hypot(dx, dy);
    if (length < 8) return [];
    if (Math.abs(dy) <= Math.max(2, length * 0.035)) {
      return [{
        axis: 'horizontal' as const,
        position: ((wall.p1[1] + wall.p2[1]) / 2) / height,
        start: Math.min(wall.p1[0], wall.p2[0]) / width,
        end: Math.max(wall.p1[0], wall.p2[0]) / width,
        strength: length / Math.max(width, height),
      }];
    }
    if (Math.abs(dx) <= Math.max(2, length * 0.035)) {
      return [{
        axis: 'vertical' as const,
        position: ((wall.p1[0] + wall.p2[0]) / 2) / width,
        start: Math.min(wall.p1[1], wall.p2[1]) / height,
        end: Math.max(wall.p1[1], wall.p2[1]) / height,
        strength: length / Math.max(width, height),
      }];
    }
    return [];
  }).filter(line => line.end - line.start >= 0.025);

  const roomCandidates: PlanRoomCandidate[] = geometry.rooms.map(room => {
    const xs = room.polygon.map(point => point[0]);
    const ys = room.polygon.map(point => point[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    return {
      x: (minX + maxX) / (2 * width),
      y: (minY + maxY) / (2 * height),
      width: (maxX - minX) / width,
      height: (maxY - minY) / height,
      score: Math.min(1, room.area_px / (width * height)),
    };
  });


  // Preserve model-detected door/window components as reviewable opening candidates.
  // The editor currently consumes axis-aligned candidates; rotated openings are
  // skipped rather than being forced onto an incorrect wall.
  const openingCandidates: PlanOpeningCandidate[] = geometry.openings.flatMap((opening): PlanOpeningCandidate[] => {
    const angle = ((opening.angle % 180) + 180) % 180;
    const isHorizontal = Math.min(angle, 180 - angle) <= 12;
    const isVertical = Math.abs(angle - 90) <= 12;
    if (!isHorizontal && !isVertical) return [];
    const span = opening.width / Math.max(width, height);
    if (span < 0.012 || span > 0.28) return [];
    const score = Math.max(0.05, Math.min(0.99, span * 2.5)) * (opening.wall_id === null ? 0.65 : 1);
    if (isHorizontal) {
      const half = opening.width / (2 * width);
      const center = opening.center[0] / width;
      return [{
        axis: 'horizontal',
        position: opening.center[1] / height,
        start: Math.max(0, center - half),
        end: Math.min(1, center + half),
        gap: Math.min(1, span),
        score,
        side: null,
      }];
    }
    const half = opening.width / (2 * height);
    const center = opening.center[1] / height;
    return [{
      axis: 'vertical',
      position: opening.center[0] / width,
      start: Math.max(0, center - half),
      end: Math.min(1, center + half),
      gap: Math.min(1, span),
      score,
      side: null,
    }];
  });

  const meanConfidence = confidenceSum / (width * height);
  return {
    width,
    height,
    lines,
    roomCandidates,
    openingCandidates,
    confidence: meanConfidence > 0.82 ? 'high' : meanConfidence > 0.62 ? 'medium' : 'low',
    engine: 'semantic-ai',
    note: '已使用 AI 分割遮罩進行輪廓向量化：牆線 ' + lines.length + ' 段、封閉房間 ' + roomCandidates.length + ' 個、門窗候選 ' + openingCandidates.length + ' 個。3D 只投影實際擷取到的牆線，不再用預設矩形外牆或房間方框補格局。門窗目前只列為候選，不保證自動切穿牆體。模型以合成平面圖訓練，真實家配圖仍可能需要校正。',
  };
}
