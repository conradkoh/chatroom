import '@testing-library/jest-dom';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom does not provide ResizeObserver (used by scroll coordinators / Radix).
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Node 26 defines lazy `localStorage`/`sessionStorage` getters on globalThis that
// return undefined without `--localstorage-file`. Vitest's jsdom environment skips
// window keys that already exist on globalThis, so re-expose the jsdom storages.
const jsdomWindow = (globalThis as { jsdom?: { window?: unknown } }).jsdom?.window;

if (typeof Window !== 'undefined' && jsdomWindow instanceof Window) {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, key, {
      value: jsdomWindow[key],
      configurable: true,
      writable: true,
    });
  }
}

// Cleanup after each test case (e.g. clearing jsdom)
afterEach(() => {
  cleanup();
});
