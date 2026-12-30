/** The setup-gate decision the dashboard publishes on its root element for E2E callers. */
export type SetupDecision = 'pending' | 'open' | 'closed';

/**
 * Report 'pending' until the auto-open effect applies its decision. After that,
 * 'open' means the setup checklist is open and 'closed' means it is not.
 */
export function getSetupDecision(input: {
  autoOpenApplied: boolean;
  isSetupMode: boolean;
  setupModalOpen: boolean;
}): SetupDecision {
  if (!input.autoOpenApplied) return 'pending';
  return input.isSetupMode && input.setupModalOpen ? 'open' : 'closed';
}
