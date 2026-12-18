import { parseDfineDetections } from './dfine-adapter';
import { reconstructDfineRoomCandidates } from './dfine-topology';
import type { DfinePageDetection } from './dfine-tiling';
import type { PlanAnalysis, PlanLine } from './plan-analyzer';

type WorkerMessage =
  | { type: 'progress'; message: string }
  | { type: 'result'; detections: DfinePageDetection[] }
  | { type: 'error'; message: string };

async function runDfineWorker(
  image: HTMLImageElement,
  onProgress?: (message: string) => void,
): Promise<DfinePageDetection[]> {
  if (typeof Worker === 'undefined' || typeof createImageBitmap !== 'function') {
    throw new Error('目前瀏覽器不支援背景 AI 推論，請使用最新版 Chrome 或 Edge');
  }
  onProgress?.('準備背景 AI 推論工作執行緒…');
  const bitmap = await createImageBitmap(image);
  const worker = new Worker(new URL('./dfine-inference.worker.ts', import.meta.url), { type: 'module' });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, detections?: DfinePageDetection[]) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (error) reject(error);
      else resolve(detections ?? []);
    };

    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === 'progress') {
        onProgress?.(message.message);
      } else if (message.type === 'result') {
        finish(undefined, message.detections);
      } else {
        finish(new Error(message.message));
      }
    };
    worker.onerror = event => finish(new Error(event.message || 'D-FINE 背景推論工作執行緒啟動失敗'));
    worker.onmessageerror = () => finish(new Error('D-FINE 背景推論結果傳輸失敗'));

    const runtimeBase = new URL('ort/', document.baseURI).href;
    const modelBase = new URL('models/dfine/', document.baseURI).href;
    try {
      worker.postMessage({ bitmap, runtimeBase, modelBase }, [bitmap]);
    } catch (error) {
      bitmap.close();
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export async function analyzePlanImageDfine(
  image: HTMLImageElement,
  onProgress?: (message: string) => void,
): Promise<PlanAnalysis> {
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('家配圖尚未完成載入');
  const allDetections = await runDfineWorker(image, onProgress);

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

  return {
    width: image.naturalWidth,
    height: image.naturalHeight,
    lines,
    wallSegments,
    roomCandidates: polygonRooms,
    openingCandidates: parsed.openingCandidates,
    confidence: 'low',
    engine: 'semantic-ai',
    note: (() => {\n      const doors = parsed.openingCandidates.filter(item => item.kind === 'door');\n      const windows = parsed.openingCandidates.filter(item => item.kind === 'window');\n      const hostedDoors = doors.filter(item => item.hosted).length;\n      const hostedWindows = windows.filter(item => item.hosted).length;\n      return `D-FINE 三模型背景推論完成：牆線 ${wallSegments.length} 段、封閉房間輪廓 ${polygonRooms.length} 個、語意空間框 ${parsed.spaces.length} 個；門 ${doors.length} 個（成功對應牆段 ${hostedDoors} 個）、窗 ${windows.length} 個（成功對應牆段 ${hostedWindows} 個）、設備 ${parsed.fixtures.length} 個。未能對應牆段的門窗不會被假裝成正確開口；3D 房間地板只採用牆體拓樸封閉輪廓。台灣家配圖仍須以實際圖面逐案驗證。`;\n    })(),
  };
}
