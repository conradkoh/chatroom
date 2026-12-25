/**
 * Node runtime adapter for machine-action use cases.
 *
 * Injects real timers, microtasks, clock, and console logging without letting
 * the domain use cases depend on Node globals or built-in modules.
 */

import type { MachineActionRuntimePort } from '../../domain/entities/machine-action-stream-ports.js';

/** Creates the production runtime services for stream/dispatcher use cases. */
export function createNodeMachineActionRuntime(): MachineActionRuntimePort {
  return {
    now: () => Date.now(),
    scheduleMicrotask: (callback) => queueMicrotask(callback),
    scheduleTimeout: (delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
    logWarn: (message, error) => {
      if (error === undefined) console.warn(message);
      else console.warn(message, error);
    },
    logError: (message, error) => {
      if (error === undefined) console.error(message);
      else console.error(message, error);
    },
  };
}
