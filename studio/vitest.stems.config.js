import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Stems engine (ADR 010): WebGPU in a real browser, checked against the reference tensors in
// .stems/ (tools/stems/). Headless Chrome on Linux exposes the GPU only with these switches.
// CHROMIUM_PATH: optional, e.g. /usr/bin/google-chrome
const executablePath = process.env.CHROMIUM_PATH;
const args = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-angle=vulkan',
  '--ignore-gpu-blocklist',
  // GPU timestamps at full resolution (Chrome rounds them to 100 µs otherwise)
  '--enable-webgpu-developer-features'
];

export default defineConfig({
  // The app's stems test downloads the models from the dev server, not from Hugging Face
  define: {
    'import.meta.env.VITE_STEMS_MODEL_URL': JSON.stringify('/.stems/publish/weights.bin'),
    'import.meta.env.VITE_STEMS_CPU_MODEL_URL': JSON.stringify('/.stems/htdemucs/htdemucs.onnx')
  },
  // As in vite.config.js: found only in the CPU worker, it would reload the test
  optimizeDeps: { include: ['onnxruntime-web/wasm'] },
  test: {
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: { args, ...(executablePath ? { executablePath } : {}) }
      }),
      instances: [{ browser: 'chromium' }]
    },
    include: ['tests/stems/**/*.test.js'],
    // STEMS_QUALITY: chunking settings for tests/stems/quality.test.js, as JSON, e.g.
    // [{"segmentSeconds":11,"overlap":0.25,"alignLast":true}]; default: separate()'s own
    // STEMS_SET: the folder quality.py prepared (default .stems: the excerpts)
    // STEMS_WEIGHTS: the weights folder (tools/stems/weights.py), default .stems/scnet-large
    provide: {
      stemsQuality: process.env.STEMS_QUALITY ?? '',
      stemsSet: process.env.STEMS_SET ?? '.stems',
      stemsWeights: process.env.STEMS_WEIGHTS ?? '.stems/scnet-large'
    },
    // The files share one GPU: in parallel, the benchmark's allocations starve the others
    fileParallelism: false,
    testTimeout: 300000
  }
});
