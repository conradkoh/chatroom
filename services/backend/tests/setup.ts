// Set test environment variable
import { vi } from 'vitest';

import type * as FeatureFlagsModule from '../config/featureFlags';

process.env.NODE_ENV = 'test';

// Sandbox the production signup flag for the unit test suite.
// The real runtime default is invite-only (`['invite']` in config/featureFlags.ts).
// Most specs bootstrap sessions via `auth.loginAnon`, so they run with self-signup
// sandboxed here; signup-gating behavior is covered explicitly by
// config/signupMethods.spec.ts and convex/auth.signup-gating.spec.ts, which
// override this mock locally.
vi.mock('../config/featureFlags', async (importOriginal) => {
  const actual = await importOriginal<typeof FeatureFlagsModule>();
  return {
    // Re-export the pure parser so unit tests can call it through the module.
    parsePromptRecordCaptureFromMs: actual.parsePromptRecordCaptureFromMs,
    featureFlags: {
      disableLogin: false,
      allowedSignupMethods: ['self'],
      // The real getter reads process.env on every access, so a spec enables prompt
      // capture with vi.stubEnv('PROMPT_RECORD_CAPTURE_FROM_MS', '<epoch>').
      get promptRecordCaptureFromMs() {
        return actual.featureFlags.promptRecordCaptureFromMs;
      },
    },
  };
});

// Suppress console logs during testing to reduce noise
if (process.env.NODE_ENV === 'test') {
  const originalConsoleLog = console.log;
  const originalConsoleWarn = console.warn;
  const originalConsoleError = console.error;

  // Filter out FSM transition logs
  const shouldSuppressLog = (message: string) => {
    return (
      typeof message === 'string' &&
      message.includes('[FSM] Task') &&
      message.includes('transitioned:')
    );
  };

  console.log = (...args: any[]) => {
    if (args.length > 0 && shouldSuppressLog(args[0])) {
      return; // Suppress FSM transition logs
    }
    originalConsoleLog.apply(console, args);
  };

  console.warn = (...args: any[]) => {
    if (args.length > 0 && shouldSuppressLog(args[0])) {
      return; // Suppress FSM transition logs
    }
    originalConsoleWarn.apply(console, args);
  };

  console.error = (...args: any[]) => {
    if (args.length > 0 && shouldSuppressLog(args[0])) {
      return; // Suppress FSM transition logs
    }
    originalConsoleError.apply(console, args);
  };
}
