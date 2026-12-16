import { cp, mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const source = resolve('node_modules/onnxruntime-web/dist');
const target = resolve('public/ort');
await mkdir(target, { recursive: true });

// ONNX Runtime loads its WASM binary AND a JavaScript module glue file at
// runtime. Copying only .wasm leaves the browser unable to import
// ort-wasm-simd-threaded.jsep.mjs on GitHub Pages.
const runtimeAssets = (await readdir(source)).filter((name) =>
  name.endsWith('.wasm') || name.endsWith('.mjs'),
);

if (!runtimeAssets.some((name) => name === 'ort-wasm-simd-threaded.jsep.mjs')) {
  throw new Error('Missing ONNX Runtime module: ort-wasm-simd-threaded.jsep.mjs');
}

for (const name of runtimeAssets) {
  await cp(resolve(source, name), resolve(target, name));
}

console.log(`Copied ${runtimeAssets.length} ONNX Runtime assets (.mjs and .wasm).`);
