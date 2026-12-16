import type { PlanAnalysis, PlanRoomCandidate } from './plan-analyzer';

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

type RoomExtraction = { rooms: PlanRoomCandidate[]; rejectedIrregular: number };

function roomRegions(
  mask: Uint8Array,
  width: number,
  height: number,
  confidence: Float32Array,
): RoomExtraction {
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  const regions: PlanRoomCandidate[] = [];
  let rejectedIrregular = 0;
  const minArea = Math.max(36, Math.round(mask.length * 0.00045));

  // The model's coarse taxonomy is background=0, wall=1, room=2, door=3, window=4.
  // Four-connectivity keeps rooms separated by wall pixels as distinct components.
  for (let seed = 0; seed < mask.length; seed++) {
    if (mask[seed] !== 2 || visited[seed]) continue;

    let head = 0;
    let tail = 0;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    let confidenceSum = 0;

    visited[seed] = 1;
    queue[tail++] = seed;

    while (head < tail) {
      const pixel = queue[head++];
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      confidenceSum += confidence[pixel];

      const neighbors = [
        x > 0 ? pixel - 1 : -1,
        x < width - 1 ? pixel + 1 : -1,
        y > 0 ? pixel - width : -1,
        y < height - 1 ? pixel + width : -1,
      ];
      for (const next of neighbors) {
        if (next >= 0 && !visited[next] && mask[next] === 2) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }

    if (tail < minArea) continue;
    const regionWidth = maxX - minX + 1;
    const regionHeight = maxY - minY + 1;
    const aspect = regionWidth / regionHeight;
    if (aspect < 0.22 || aspect > 4.2) continue;

    // RoomZone is currently a rectangle. Do not turn an L-shaped or fragmented
    // semantic region into a large, misleading rectangular room in the 3D scene.
    const rectangularity = tail / (regionWidth * regionHeight);
    if (rectangularity < 0.64) {
      rejectedIrregular++;
      continue;
    }

    regions.push({
      x: (minX + maxX + 1) / (2 * width),
      y: (minY + maxY + 1) / (2 * height),
      width: regionWidth / width,
      height: regionHeight / height,
      score: confidenceSum / tail,
    });
  }

  return {
    rooms: regions.sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 12),
    rejectedIrregular,
  };
}

export async function analyzePlanImageAI(
  image: HTMLImageElement,
  onProgress?: (message: string) => void,
): Promise<PlanAnalysis> {
  onProgress?.('載入格局辨識模型（首次約 4.2 MB）…');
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

  onProgress?.('AI 正在辨識牆體、房間、門與窗…');
  const input = new ort.Tensor('float32', tensorData, [1, 3, paddedHeight, paddedWidth]);
  const outputs = await session.run({ [session.inputNames[0]]: input });
  const logits = outputs[session.outputNames[0]].data as Float32Array;
  const classCount = logits.length / plane;
  if (classCount < 5) throw new Error('格局模型輸出類別不足，無法辨識牆體與房間');

  const labels = new Uint8Array(width * height);
  const confidence = new Float32Array(width * height);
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
      const pixelConfidence = 1 / softmaxTotal;
      labels[targetIndex] = bestClass;
      confidence[targetIndex] = pixelConfidence;
      confidenceSum += pixelConfidence;
    }
  }

  const extracted = roomRegions(labels, width, height, confidence);
  const fallback = await import('./plan-analyzer').then(module => module.analyzePlanImage(image));
  const meanConfidence = confidenceSum / (width * height);
  const roomCount = extracted.rooms.length;
  const irregularNote = extracted.rejectedIrregular
    ? '另有 ' + extracted.rejectedIrregular + ' 個非矩形／不規則區域未直接轉成矩形房間，避免 3D 格局失真。'
    : '';

  return {
    ...fallback,
    roomCandidates: extracted.rooms,
    confidence: meanConfidence > 0.82 ? 'high' : meanConfidence > 0.62 ? 'medium' : 'low',
    engine: 'semantic-ai',
    note: roomCount
      ? 'AI 語意分割完成：辨識到 ' + roomCount + ' 個可安全近似為矩形的房間區域。' + irregularNote + ' 模型以合成平面圖訓練，真實家配圖仍需核對。'
      : 'AI 已完成像素分割，但沒有足夠可信的矩形房間區域；不會用外框猜測房間。' + irregularNote,
  };
}
