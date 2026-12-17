import { vectorize } from './floorplan-vectorize';
import type { PlanAnalysis, PlanLine, PlanOpeningCandidate, PlanRoomCandidate, PlanWallSegment } from './plan-analyzer';

const MODEL_URL = 'https://raw.githubusercontent.com/thatguywhodoestecheverysatnight/FloorPlanNet/main/web/public/models/floorplannet_lite.onnx';
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
let sessionPromise: Promise<import('onnxruntime-web').InferenceSession> | null = null;

async function getSession() {
  const ort = await import('onnxruntime-web');
  const ortBase = new URL('ort/', document.baseURI);
  // Explicitly pin both runtime module and binary. A prefix alone can resolve
  // relative to a hashed Vite chunk on static hosting and produce a silent 404.
  ort.env.wasm.wasmPaths = {
    mjs: new URL('ort-wasm-simd-threaded.jsep.mjs', ortBase).href,
    wasm: new URL('ort-wasm-simd-threaded.jsep.wasm', ortBase).href,
  };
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


/**
 * Remove empty page margins before inference. Real estate plan images are often
 * screenshots or brochure exports where the actual drawing occupies only a
 * small part of the bitmap. Resizing the whole page to 512px destroys wall detail.
 * Keep a small margin so perimeter walls are never cropped away.
 */
function cropPlanContent(image: HTMLImageElement) {
  const maxSource = 1400;
  const sourceScale = Math.min(1, maxSource / Math.max(image.naturalWidth, image.naturalHeight));
  const sourceWidth = Math.max(1, Math.round(image.naturalWidth * sourceScale));
  const sourceHeight = Math.max(1, Math.round(image.naturalHeight * sourceScale));
  const source = document.createElement('canvas');
  source.width = sourceWidth;
  source.height = sourceHeight;
  const sourceContext = source.getContext('2d', { willReadFrequently: true });
  if (!sourceContext) throw new Error('無法建立家配圖裁切畫布');
  sourceContext.fillStyle = '#fff';
  sourceContext.fillRect(0, 0, sourceWidth, sourceHeight);
  sourceContext.drawImage(image, 0, 0, sourceWidth, sourceHeight);
  const pixels = sourceContext.getImageData(0, 0, sourceWidth, sourceHeight).data;

  let minX = sourceWidth, minY = sourceHeight, maxX = -1, maxY = -1;
  const rowCounts = new Uint16Array(sourceHeight);
  const colCounts = new Uint16Array(sourceWidth);
  for (let y = 0; y < sourceHeight; y++) {
    for (let x = 0; x < sourceWidth; x++) {
      const p = (y * sourceWidth + x) * 4;
      const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
      const gray = (r * 299 + g * 587 + b * 114) / 1000;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      // Exclude near-white paper, but retain pale colored CAD fills and gray strokes.
      if (gray < 246 || chroma > 22) {
        rowCounts[y]++;
        colCounts[x]++;
      }
    }
  }
  const rowMin = Math.max(2, Math.round(sourceWidth * 0.001));
  const colMin = Math.max(2, Math.round(sourceHeight * 0.001));
  for (let y = 0; y < sourceHeight; y++) if (rowCounts[y] >= rowMin) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  for (let x = 0; x < sourceWidth; x++) if (colCounts[x] >= colMin) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }

  if (maxX < minX || maxY < minY) return { canvas: source, width: sourceWidth, height: sourceHeight, cropped: false, left: 0, top: 0, normWidth: 1, normHeight: 1 };
  const boxWidth = maxX - minX + 1, boxHeight = maxY - minY + 1;
  // Do not crop when content already fills the page; avoid trimming edge walls.
  if (boxWidth > sourceWidth * 0.97 && boxHeight > sourceHeight * 0.97) {
    return { canvas: source, width: sourceWidth, height: sourceHeight, cropped: false, left: 0, top: 0, normWidth: 1, normHeight: 1 };
  }
  const margin = Math.max(8, Math.round(Math.max(boxWidth, boxHeight) * 0.035));
  minX = Math.max(0, minX - margin); minY = Math.max(0, minY - margin);
  maxX = Math.min(sourceWidth - 1, maxX + margin); maxY = Math.min(sourceHeight - 1, maxY + margin);
  const cropWidth = maxX - minX + 1, cropHeight = maxY - minY + 1;
  const cropped = document.createElement('canvas');
  cropped.width = cropWidth;
  cropped.height = cropHeight;
  const cropContext = cropped.getContext('2d');
  if (!cropContext) throw new Error('無法建立家配圖裁切結果');
  cropContext.drawImage(source, minX, minY, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
  return { canvas: cropped, width: cropWidth, height: cropHeight, cropped: true, left: minX / sourceWidth, top: minY / sourceHeight, normWidth: cropWidth / sourceWidth, normHeight: cropHeight / sourceHeight };
}

export async function analyzePlanImageAI(
  image: HTMLImageElement,
  onProgress?: (message: string) => void,
): Promise<PlanAnalysis> {
  onProgress?.('裁切家配圖空白邊界並載入 AI 模型…');
  const ort = await import('onnxruntime-web');
  const session = await getSession();

  const source = cropPlanContent(image);
  // The shipped lite checkpoint was trained/evaluated at a 512px long side.
  // Running it at 768px is an unsupported scale shift and can make its pixel
  // classes less reliable. Keep inference at the model's documented scale.
  const maxSide = 512;
  const scale = maxSide / Math.max(source.width, source.height);
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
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
  context.drawImage(source.canvas, 0, 0, source.width, source.height, 0, 0, width, height);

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
    // Real estate plan drawings are not guaranteed to be orthogonal.
    // Preserve the model's detected geometry instead of snapping or merging
    // walls into invented Manhattan rectangles.
    manhattan: false,
  });

  // Preserve every detected wall centerline in original image coordinates, including diagonal segments.
  // The 3D renderer consumes these vectors directly instead of dropping non-Manhattan geometry.
  const wallSegments: PlanWallSegment[] = geometry.walls.flatMap((wall): PlanWallSegment[] => {
    const dx=wall.p2[0]-wall.p1[0], dy=wall.p2[1]-wall.p1[1];
    const length=Math.hypot(dx,dy);
    if(length<6)return [];
    return [{
      x1:source.left+(wall.p1[0]/width)*source.normWidth,
      y1:source.top+(wall.p1[1]/height)*source.normHeight,
      x2:source.left+(wall.p2[0]/width)*source.normWidth,
      y2:source.top+(wall.p2[1]/height)*source.normHeight,
      thickness:(wall.thickness/Math.max(width,height))*Math.max(source.normWidth,source.normHeight),
      strength:length/Math.max(width,height),
    }];
  });

  // The 3D renderer currently supports axis-aligned wall segments. Keep the
  // source image coordinate system intact; never invent a rectangular outline.
  const localLines: PlanLine[] = geometry.walls.flatMap<PlanLine>((wall): PlanLine[] => {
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
  const lines: PlanLine[] = localLines.map(line => line.axis === 'horizontal'
    ? { ...line, position: source.top + line.position * source.normHeight, start: source.left + line.start * source.normWidth, end: source.left + line.end * source.normWidth }
    : { ...line, position: source.left + line.position * source.normWidth, start: source.top + line.start * source.normHeight, end: source.top + line.end * source.normHeight });

  const roomCandidates: PlanRoomCandidate[] = geometry.rooms.map(room => {
    const xs = room.polygon.map(point => point[0]);
    const ys = room.polygon.map(point => point[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    return {
      x: source.left + ((minX + maxX) / (2 * width)) * source.normWidth,
      y: source.top + ((minY + maxY) / (2 * height)) * source.normHeight,
      width: ((maxX - minX) / width) * source.normWidth,
      height: ((maxY - minY) / height) * source.normHeight,
      score: Math.min(1, room.area_px / (width * height)),
      polygon: room.polygon.map(([x,y])=>[
        source.left+(x/width)*source.normWidth,
        source.top+(y/height)*source.normHeight,
      ] as [number,number]),
    };
  });


  // Preserve model-detected door/window components as reviewable opening candidates.
  // The editor currently consumes axis-aligned candidates; rotated openings are
  // skipped rather than being forced onto an incorrect wall.
  const localOpenings: PlanOpeningCandidate[] = geometry.openings.flatMap((opening): PlanOpeningCandidate[] => {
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

  const openingCandidates: PlanOpeningCandidate[] = localOpenings.map(opening => opening.axis === 'horizontal'
    ? { ...opening, position: source.top + opening.position * source.normHeight, start: source.left + opening.start * source.normWidth, end: source.left + opening.end * source.normWidth }
    : { ...opening, position: source.left + opening.position * source.normWidth, start: source.top + opening.start * source.normHeight, end: source.top + opening.end * source.normHeight });

  const meanConfidence = confidenceSum / (width * height);
  // Softmax confidence measures certainty within this model's synthetic domain;
  // it is not a calibrated probability that a Taiwanese marketing floorplan is
  // correctly understood. Never surface it as high-confidence recognition.
  const calibratedConfidence: PlanAnalysis['confidence'] = 'low';
  return {
    width: Math.max(1, Math.round(image.naturalWidth * Math.min(1, 1400 / Math.max(image.naturalWidth, image.naturalHeight)))),
    height: Math.max(1, Math.round(image.naturalHeight * Math.min(1, 1400 / Math.max(image.naturalWidth, image.naturalHeight)))),
    lines,
    wallSegments,
    roomCandidates,
    openingCandidates,
    confidence: calibratedConfidence,
    engine: 'semantic-ai',
    note: '已先裁切圖面留白，再以模型原生 512px 尺度分割並向量化：牆線 ' + wallSegments.length + ' 段（含斜向牆）、封閉房間 ' + roomCandidates.length + ' 個、門窗候選 ' + openingCandidates.length + ' 個。注意：這是合成平面圖模型，softmax 信心不代表真實家配圖辨識正確；目前結果只屬候選幾何，尚未通過台灣建案家配圖驗證。',
  };
}
