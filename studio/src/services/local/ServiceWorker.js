/**
 * ServiceWorker - registers the worker that keeps the app shell available offline (public/sw.js).
 * Build only: in dev it would serve Vite's modules from its cache, old code after every edit.
 * Test it with `npm run build && npm run preview`, then go offline in the browser's dev tools.
 */

/** @returns {Promise<ServiceWorkerRegistration | null>} */
export async function register() {
  if (!('serviceWorker' in navigator)) {
    return null;
  }

  if (!import.meta.env.PROD) {
    await removeLeftovers();

    return null;
  }

  try {
    const existing = await navigator.serviceWorker.getRegistration('/');

    return existing || (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  } catch (err) {
    console.error('[ServiceWorker] Registration failed:', err);

    return null;
  }
}

/** Dev: drop a worker and its cache left by an earlier build on the same address */
async function removeLeftovers() {
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map(registration => registration.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('static-')).map(key => caches.delete(key)));
  } catch (err) {
    console.warn('[ServiceWorker] Could not remove an old worker:', err);
  }
}
