declare global {
  interface Window {
    runDfineSmoke: () => Promise<Array<{ model: string; labels: number; boxes: number; scores: number }>>;
  }
}

const status = document.querySelector<HTMLPreElement>('#status');
const writeStatus = (message: string) => {
  if (status) status.textContent = message;
  console.log('[D-FINE smoke]', message);
};

function runInDedicatedWorker(
  model: 'str' | 'spa' | 'obj',
  modelUrl: string,
  runtimeBase: string,
): Promise<{ model: string; labels: number; boxes: number; scores: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./dfine-worker-smoke.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = event => {
      worker.terminate();
      if (event.data?.ok) resolve(event.data.result);
      else reject(new Error(event.data?.error ?? 'Dedicated inference worker failed'));
    };
    worker.onerror = event => {
      worker.terminate();
      reject(new Error(event.message || 'Dedicated inference worker crashed'));
    };
    worker.postMessage({ model, modelUrl, runtimeBase });
  });
}

window.runDfineSmoke = async () => {
  const appBase = new URL('./', document.baseURI);
  const runtimeBase = new URL('ort/', appBase).href;
  const wasmUrl = new URL('ort-wasm-simd-threaded.jsep.wasm', runtimeBase).href;
  const wasmProbe = await fetch(wasmUrl);
  if (!wasmProbe.ok) throw new Error('WASM binary missing: HTTP ' + wasmProbe.status + ' ' + wasmUrl);
  const wasmBytes = new Uint8Array(await wasmProbe.arrayBuffer());
  if (wasmBytes.length < 8 || wasmBytes[0] !== 0 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6d) {
    throw new Error('WASM URL returned a non-WASM response');
  }
  const results = [];
  for (const name of ['str', 'spa', 'obj'] as const) {
    writeStatus(`Loading ${name.toUpperCase()} model in dedicated worker…`);
    const modelUrl = new URL(`models/dfine/${name}.onnx`, appBase).href;
    const result = await runInDedicatedWorker(name, modelUrl, runtimeBase);
    if (!result.labels || !result.boxes || !result.scores) throw new Error(name + ': missing inference outputs');
    results.push(result);
    writeStatus(`${name.toUpperCase()} dedicated-worker inference complete`);
  }
  writeStatus('All three D-FINE models passed dedicated-worker WASM inference.');
  return results;
};

writeStatus('Dedicated-worker test module ready.');
