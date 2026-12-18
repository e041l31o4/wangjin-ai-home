import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  // ONNX Runtime's WASM proxy creates a module worker. Vite's default IIFE
  // worker output can inject a document-based chunk loader into that worker,
  // where document is unavailable. ES worker output keeps the worker runtime
  // compatible with the browser WorkerGlobalScope.
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      input: [
        new URL('./index.html', import.meta.url).pathname,
        new URL('./dfine-smoke.html', import.meta.url).pathname,
      ],
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'three-vendor': ['three'],
        },
      },
    },
  },
});
