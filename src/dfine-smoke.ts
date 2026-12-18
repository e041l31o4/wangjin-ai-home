declare global {
  interface Window {
    runDfineSmoke: () => Promise<{ worker: string; models: number; detections: number }>;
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
  const canvas = document.createElement('canvas');
  canvas.width = 1920;
  canvas.height = 1920;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to create smoke-test canvas');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const bitmap = await createImageBitmap(canvas);
  const worker = new Worker(new URL('./lib/dfine-inference.worker.ts', import.meta.url), { type: 'module' });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, result?: { worker: string; models: number; detections: number }) => {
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
        finish(undefined, { worker: 'dedicated-module-worker', models: 3, detections: message.detections.length });
        writeStatus(`Dedicated worker completed all three models; ${message.detections.length} detections.`);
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
