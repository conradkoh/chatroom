import type { HarnessCapabilities } from './types';

export const antigravitySdkCapabilities: HarnessCapabilities = {
  lifecycle: {
    turnCompleted: true,
    outputActivity: true,
    processExited: true,
  },
  wireEvents: ['sdk.antigravity.event'],
};
