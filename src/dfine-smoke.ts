import * as ort from 'onnxruntime-web/wasm';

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
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = {
    mjs: new URL('ort-wasm-simd-threaded.jsep.mjs', runtimeBase).href,
    wasm: wasmUrl,
  };
  // Diagnostic only: run in the smoke page thread to isolate the built-in proxy worker failure.
  ort.env.wasm.proxy = false;
  const results = [];
  for (const name of ['str', 'spa', 'obj']) {
    writeStatus(`Loading ${name.toUpperCase()} model…`);
    const modelUrl = new URL(`models/dfine/${name}.onnx`, appBase).href;
    const response = await fetch(modelUrl);
    if (!response.ok) throw new Error(`Model ${name} missing: HTTP ${response.status} ${modelUrl}`);
    const session = await ort.InferenceSession.create(await response.arrayBuffer(), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    try {
      const input = new ort.Tensor('float32', new Float32Array(3 * 1920 * 1920), [1, 3, 1920, 1920]);
      const sizes = new ort.Tensor('float32', new Float32Array([1920, 1920]), [1, 2]);
      const output = await session.run({ images: input, orig_target_sizes: sizes });
      for (const key of ['labels', 'boxes', 'scores']) {
        if (!output[key] || output[key].data.length === 0) throw new Error(name + ': missing ' + key);
      }
      results.push({
        model: name,
        labels: output.labels.data.length,
        boxes: output.boxes.data.length,
        scores: output.scores.data.length,
      });
      writeStatus(`${name.toUpperCase()} inference complete`);
      input.dispose();
      sizes.dispose();
      Object.values(output).forEach(tensor => tensor.dispose());
    } finally {
      await session.release();
    }
  }
  writeStatus('All three D-FINE models passed browser WASM inference.');
  return results;
};

writeStatus('Bundled test module ready.');
