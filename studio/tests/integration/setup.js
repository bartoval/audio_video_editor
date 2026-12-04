/**
 * Integration tests setup
 * Runs in real browser via Playwright
 */

// Add any global setup for integration tests here
// Unlike unit tests, we have a real DOM environment

// VITE_ENGINE=mixer: the app's engine (services/audioEngine) is the WASM mixer, as with the
// developer switch (ADR 016); set before any test file loads the services
if (import.meta.env.VITE_ENGINE === 'mixer') localStorage.setItem('studio.engine', 'mixer');
else localStorage.removeItem('studio.engine');

// Helper to wait for element
globalThis.waitForElement = (selector, timeout = 5000) => {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();

    const check = () => {
      const element = document.querySelector(selector);

      if (element) {
        resolve(element);

        return;
      }

      if (Date.now() - startTime > timeout) {
        reject(new Error(`Element ${selector} not found after ${timeout}ms`));

        return;
      }

      requestAnimationFrame(check);
    };

    check();
  });
};

// Helper to simulate a pointer drag (startDrag listens on window for the same pointerId)
globalThis.simulateDrag = (element, startX, startY, endX, endY) => {
  const rect = element.getBoundingClientRect();
  const pointer = { pointerId: 1, isPrimary: true, button: 0, bubbles: true };

  element.dispatchEvent(
    new PointerEvent('pointerdown', {
      ...pointer,
      clientX: rect.left + startX,
      clientY: rect.top + startY
    })
  );

  window.dispatchEvent(
    new PointerEvent('pointermove', {
      ...pointer,
      clientX: rect.left + endX,
      clientY: rect.top + endY
    })
  );

  window.dispatchEvent(new PointerEvent('pointerup', pointer));
};

// Helper to create track container with proper dimensions
globalThis.createTrackContainer = (width = 500, height = 100) => {
  const container = document.createElement('div');
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
  container.style.position = 'relative';
  document.body.appendChild(container);

  return container;
};
