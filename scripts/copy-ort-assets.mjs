import { cp, mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const source=resolve('node_modules/onnxruntime-web/dist');
const target=resolve('public/ort');
await mkdir(target,{recursive:true});
for(const name of await readdir(source)) if(name.endsWith('.wasm')) await cp(resolve(source,name),resolve(target,name));
console.log('Copied ONNX Runtime WebAssembly assets.');
