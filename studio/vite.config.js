import { defineConfig } from 'vite';

// The Go server: on the same PORT it reads (setup-env.sh), or a full VITE_API_URL
const API_TARGET = process.env.VITE_API_URL || `http://localhost:${process.env.PORT || 8080}`;

export default defineConfig({
  server: {
    port: 8081,
    host: true, // reachable from other devices on the LAN
    // Cross-origin isolation enables SharedArrayBuffer for the WASM workers (also used by preview)
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    },
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true }
    }
  },
  // The browser opens SSE straight to the server in development (see routes.js)
  define: {
    'import.meta.env.VITE_API_URL': JSON.stringify(API_TARGET)
  },
  // The service worker precaches the files listed in .vite/manifest.json
  build: { manifest: true }
});
