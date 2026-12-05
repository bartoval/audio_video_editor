/** Routes - single source of truth for all endpoints and paths */

const BASE = '';

export const ASSETS = {
  stretchWorker: `${BASE}/rubberband-worker.js`,
  // SCNet weights for the stems engine (lib/stems/model.js checks their SHA-256), pinned to a
  // commit of the Hugging Face repository so the file never changes under the same URL
  stemsModel:
    import.meta.env.VITE_STEMS_MODEL_URL ??
    'https://huggingface.co/vabar/studio-scnet-large/resolve/7879feff2d9f6ee41cf00dd969db86ef383b2839/weights.bin',
  // HT Demucs for stems on the CPU (ADR 026), pinned to a commit the same way
  stemsCpuModel:
    import.meta.env.VITE_STEMS_CPU_MODEL_URL ??
    'https://huggingface.co/smank/htdemucs-onnx/resolve/469b019bf7ac20e03dc68a8fa791323434862390/htdemucs.onnx'
};

export const NAV = {
  home: BASE || '/',
  workspace: uuid => `${BASE}/${uuid}`
};
