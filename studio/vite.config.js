import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 8081,
    host: true, // reachable from other devices on the LAN
    // Cross-origin isolation enables SharedArrayBuffer for the WASM workers (also used by preview)
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  },
  // Only the stems CPU worker imports it: found there, Vite would reload the page mid-separation
  optimizeDeps: { include: ['onnxruntime-web/wasm'] },
  // The service worker precaches the files listed in .vite/manifest.json
  build: { manifest: true }
});
