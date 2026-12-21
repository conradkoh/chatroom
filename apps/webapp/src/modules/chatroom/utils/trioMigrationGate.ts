/**
 * First-open ordering gate for the Trio to Trio v2 migration prompt.
 *
 * The migration prompt is the only auto-opened dialog on the first open of an
 * eligible room. The setup checklist waits until the offer settles as ineligible.
 */
export type TrioMigrationOfferStatus = 'pending' | 'eligible' | 'ineligible';

/** The setup checklist opens automatically only after the offer settles as ineligible. */
export function shouldAutoOpenSetupChecklist(input: {
  offerStatus: TrioMigrationOfferStatus;
  isSetupMode: boolean;
}): boolean {
  return input.offerStatus === 'ineligible' && input.isSetupMode;
}

/** The header Setup button shows only after eligibility settles and setup is closed. */
export function shouldShowSetupHeaderButton(input: {
  offerStatus: TrioMigrationOfferStatus;
  isSetupMode: boolean;
  setupModalOpen: boolean;
}): boolean {
  return input.offerStatus !== 'pending' && input.isSetupMode && !input.setupModalOpen;
}
