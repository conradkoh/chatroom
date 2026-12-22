import type { HarnessCapabilities } from './types';

export const deepseekSdkCapabilities: HarnessCapabilities = {
  lifecycle: {
    turnCompleted: true,
    outputActivity: true,
    processExited: true,
  },
  wireEvents: ['sdk.deepseek.event'],
};
