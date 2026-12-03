/** Routes - single source of truth for all endpoints and paths */

const BASE = '';
const API = '/api/v1';

// In production the agent's stream is same-origin, in dev directly to the server (bypass Vite proxy buffering)
const SSE_BASE = import.meta.env.DEV ? (import.meta.env.VITE_API_URL ?? '') : '';

/** The local server's stem separation (ADR 013): health says whether it offers it */
export const STEMS_ROUTES = {
  health: `${API}/health`,
  separate: `${API}/stems`
};

/** Agent bridge (ADR 009): the server relays an agent's calls to this tab */
export const AGENT_ROUTES = {
  events: `${SSE_BASE}${API}/agent/events`,
  sessions: `${API}/agent/sessions`,
  results: `${API}/agent/results`
};

export const ASSETS = {
  stretchWorker: `${BASE}/rubberband-worker.js`,
  // SCNet weights for the stems engine (lib/stems/model.js checks their SHA-256), pinned to a
  // commit of the Hugging Face repository so the file never changes under the same URL
  stemsModel:
    import.meta.env.VITE_STEMS_MODEL_URL ??
    'https://huggingface.co/vabar/studio-scnet-large/resolve/7879feff2d9f6ee41cf00dd969db86ef383b2839/weights.bin'
};

export const NAV = {
  home: BASE || '/',
  workspace: uuid => `${BASE}/${uuid}`
};
