import * as ort from 'onnxruntime-web/wasm';

type SmokeRequest = {
  model: 'str' | 'spa' | 'obj';
  modelUrl: string;
  runtimeBase: string;
};

self.onmessage = async (event: MessageEvent<SmokeRequest>) => {
  const { model, modelUrl, runtimeBase } = event.data;
  try {
    // This worker owns inference directly. Do not create ONNX Runtime's nested
    // Blob proxy worker from inside a worker context.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      mjs: new URL('ort-wasm-simd-threaded.jsep.mjs', runtimeBase).href,
      wasm: new URL('ort-wasm-simd-threaded.jsep.wasm', runtimeBase).href,
    };
    const response = await fetch(modelUrl);
    if (!response.ok) throw new Error(`Model ${model} download failed: HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    try {
      const input = new ort.Tensor('float32', new Float32Array(3 * 1920 * 1920), [1, 3, 1920, 1920]);
      const sizes = new ort.Tensor('float32', new Float32Array([1920, 1920]), [1, 2]);
      try {
        const output = await session.run({ images: input, orig_target_sizes: sizes });
        const result = {
          model,
          labels: output.labels?.data.length ?? 0,
          boxes: output.boxes?.data.length ?? 0,
          scores: output.scores?.data.length ?? 0,
        };
        Object.values(output).forEach(tensor => tensor.dispose());
        self.postMessage({ ok: true, result });
      } finally {
        input.dispose();
        sizes.dispose();
      }
    } finally {
      await session.release();
    }
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) });
  }
};
